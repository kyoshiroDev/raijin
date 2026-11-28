import {
  AUTH_EMAIL_LINK_PATHS,
  BOT_START_LINK_PREFIX,
  alertListResponseSchema,
  botAccountSchema,
  botAlertClaimResponseSchema,
  botScanResponseSchema,
  telegramLinkCodeResponseSchema,
  telegramLinkStatusSchema,
  watchListResponseSchema,
  watchSchema,
} from '@raijin/shared-contracts';
import axios, { type AxiosResponse } from 'axios';
import { randomBytes } from 'node:crypto';
import { Client as PgClient } from 'pg';
import { E2E_BOT_SERVICE_TOKEN } from '../support/api-server';
import { ApiClient, tokenFrom, uniqueFreeEmail, waitForMail } from '../support/client';

/**
 * Routes internes du bot Telegram (docs/BOT.md §4, §6, §7, §13) contre l'API réelle (Postgres, Redis), sources simulées.
 * Base séparée `raijin_bot` (DATABASE_URL passé à la commande, jamais la base de dev ni `migrate reset`). Le bot parle à
 * l'API sans en-tête de proxy (réseau interne) : ces requêtes n'ont pas de `X-Forwarded-For`, contrairement aux sessions.
 * Parcours : jeton de service (404/401/403) → liaison par code (Compte → `/start link_<code>`) → scans (quota non lié
 * puis plan) → suivis → alerte : Pro immédiate, Gratuit disponible à +600 s → claim/result (`sent`, `retry`, `blocked`).
 * Le scénario de fixtures `watch-mint-reactivated` est partagé avec watches.e2e.spec.ts : lancer ce fichier seul
 * (`jest bot.e2e`) ou après celui-ci.
 */
const SCENARIO = 'watch-mint-reactivated';
const MINT = '6kA3B4uMv3vuePwmUcH5ca3xWtV3KnfHzBfzTtWziG83';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const PYUSD = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
const FRESH_PUMP = '9rA3rJrcFJeQwWaLaHgJLi4LaF6wvRoae9ybwcYApump';
const HONEYPOT = '3Ss6A75uZG9cSRt4feyhcmJVGT38USeygDfwi1tBGQVa';
const MINT_ACTIVE = 'BL7yQWfMeLesszudGL6TqnfWbieFMDTT1TFXzQWBazTi';
const PASSWORD = 'une phrase de passe e2e solide';
const DATABASE_URL = process.env['DATABASE_URL'] ?? 'postgresql://raijin:changeme-factice@localhost:5433/raijin?schema=public';
const INTERNAL = '/api/v1/internal/bot';

function randomIp(): string {
  const b = randomBytes(3);
  return `10.${b[0]}.${b[1]}.${b[2]}`;
}

/** Identifiant Telegram propre à ce test (10 chiffres, jamais 0 en tête). */
function telegramId(): string {
  return String(1_000_000_000 + (randomBytes(4).readUInt32BE(0) % 8_000_000_000));
}

type BotMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Requête du bot : jeton de service, aucun en-tête de proxy (sauf test explicite). */
function bot<T = Record<string, unknown>>(
  method: BotMethod,
  path: string,
  data?: unknown,
  headers: Record<string, string> = { Authorization: `Bearer ${E2E_BOT_SERVICE_TOKEN}` },
): Promise<AxiosResponse<T>> {
  return axios.request<T>({ method, url: `${INTERNAL}${path}`, data, headers, validateStatus: () => true });
}

async function verifiedUser(prefix: string): Promise<{ client: ApiClient; email: string }> {
  const email = uniqueFreeEmail(prefix);
  const client = new ApiClient();
  client.headers['X-Forwarded-For'] = randomIp();
  await client.init();
  expect((await client.post('/auth/register', { email, password: PASSWORD, acceptTerms: true })).status).toBe(202);
  const text = await waitForMail(email, 'Confirme ton adresse');
  expect((await client.post('/auth/verify-email', { token: tokenFrom(text, AUTH_EMAIL_LINK_PATHS.verifyEmail) })).status).toBe(200);
  return { client, email };
}

async function sql<T extends Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
  const pg = new PgClient({ connectionString: DATABASE_URL });
  await pg.connect();
  try {
    return (await pg.query<T>(query, params)).rows;
  } finally {
    await pg.end();
  }
}

async function startTrial(email: string): Promise<void> {
  await sql(`UPDATE "User" SET "trialStatus" = 'ACTIVE', "trialEndsAt" = now() + interval '7 days' WHERE "email" = $1`, [email]);
}

async function runJob(client: ApiClient, name: string, mints?: string[]) {
  const res = await client.post<{ results: Record<string, number>[] }>(`/internal/jobs/${name}/run`, mints ? { mints } : {});
  expect(res.status).toBe(200);
  return res.data.results;
}

async function step(client: ApiClient, value: number): Promise<void> {
  expect((await client.post(`/internal/fixtures/${SCENARIO}`, { step: value })).status).toBe(200);
}

/** Liaison complète : code émis par l'écran Compte, puis `/start link_<code>` relayé par le bot. */
async function link(client: ApiClient, telegramUserId: string): Promise<void> {
  expect((await bot('PUT', `/accounts/${telegramUserId}`, { languageCode: 'fr' })).status).toBe(200);
  const issued = await client.post('/telegram/link-code');
  expect(issued.status).toBe(200);
  const { deepLink } = telegramLinkCodeResponseSchema.parse(issued.data);
  const code = new URL(deepLink).searchParams.get('start')?.slice(BOT_START_LINK_PREFIX.length) ?? '';
  const linked = await bot('POST', '/links', { code, telegramUserId });
  expect(linked.status).toBe(200);
  expect(botAccountSchema.parse(linked.data)).toMatchObject({ telegramUserId, linked: true, alertsEnabled: true });
}

describe('API Raijin : routes internes du bot Telegram (base raijin_bot)', () => {
  let free: { client: ApiClient; email: string };
  let pro: { client: ApiClient; email: string };
  const freeTg = telegramId();
  const proTg = telegramId();
  const strangerTg = telegramId();

  beforeAll(async () => {
    [free, pro] = await Promise.all([verifiedUser('bot-gratuit'), verifiedUser('bot-pro')]);
    await startTrial(pro.email);
    await step(free.client, 0);
  }, 60_000);

  afterAll(async () => {
    // Retire les suivis du test (côté app : le compte est délié à la fin) et remet le scénario à l'étape 0.
    for (const user of [free, pro]) {
      if (!user) continue;
      const list = watchListResponseSchema.safeParse((await user.client.get('/watches')).data);
      for (const watch of list.success ? list.data.items : []) await user.client.delete(`/watches/${watch.id}`);
    }
    if (free) await step(free.client, 0);
  });

  it('jeton de service : absent ou faux → 401, en-tête de proxy → 403 même avec le bon jeton', async () => {
    const none = await bot('PUT', `/accounts/${strangerTg}`, {}, {});
    expect(none.status).toBe(401);
    expect(none.data['code']).toBe('UNAUTHORIZED');
    expect((await bot('PUT', `/accounts/${strangerTg}`, {}, { Authorization: 'Bearer pas-le-bon-jeton-mais-assez-long-0000' })).status).toBe(401);
    expect((await bot('PUT', `/accounts/${strangerTg}`, {}, { Authorization: E2E_BOT_SERVICE_TOKEN })).status).toBe(401);
    for (const proxy of ['X-Forwarded-For', 'X-Forwarded-Host', 'X-Real-IP', 'Forwarded']) {
      const res = await bot('PUT', `/accounts/${strangerTg}`, {}, { Authorization: `Bearer ${E2E_BOT_SERVICE_TOKEN}`, [proxy]: '203.0.113.7' });
      expect([proxy, res.status]).toEqual([proxy, 403]);
      expect(res.data['code']).toBe('FORBIDDEN');
    }
    // Une session de l'app ne donne aucun accès aux routes internes : 403 via le proxy, 401 sans lui.
    expect((await free.client.request('GET', `/internal/bot/accounts/${strangerTg}/watches`)).status).toBe(403);
    const direct = free.client.clone();
    delete direct.headers['X-Forwarded-For'];
    expect((await direct.request('GET', `/internal/bot/accounts/${strangerTg}/watches`)).status).toBe(401);
  });

  it('entrées invalides : identifiant Telegram, corps strict, code de liaison inconnu', async () => {
    expect((await bot('PUT', '/accounts/0123', {})).status).toBe(400);
    expect((await bot('PUT', `/accounts/${strangerTg}`, { email: 'x@y.fr' })).status).toBe(400);
    const unknown = await bot('POST', '/links', { code: 'A'.repeat(32), telegramUserId: strangerTg });
    expect(unknown.status).toBe(400);
    expect(unknown.data['code']).toBe('BOT_LINK_CODE_INVALID');
    const watches = await bot('GET', `/accounts/${strangerTg}/watches`);
    expect(watches.status).toBe(403);
    expect(watches.data['code']).toBe('BOT_ACCOUNT_NOT_LINKED');
  });

  it('/start : compte créé non lié, langue déduite ; état du Compte « disponible, non lié »', async () => {
    const res = await bot('PUT', `/accounts/${strangerTg}`, { languageCode: 'en-US' });
    expect(res.status).toBe(200);
    expect(botAccountSchema.parse(res.data)).toMatchObject({ telegramUserId: strangerTg, lang: 'en', linked: false, plan: null, alertsEnabled: false });
    const status = telegramLinkStatusSchema.parse((await free.client.get('/telegram/link')).data);
    expect(status).toEqual({ available: true, linked: false, linkedAt: null, alertsEnabled: false });
  });

  it('scans non liés : quota Telegram de 5 tokens distincts par jour, même token non recompté, puis QUOTA_EXCEEDED', async () => {
    const scan = (mint: string) => bot('POST', '/scans', { mint, telegramUserId: strangerTg, chatKind: 'private', trigger: 'paste' });
    const scans: AxiosResponse[] = [];
    for (const mint of [BONK, USDC, PYUSD, FRESH_PUMP, HONEYPOT]) scans.push(await scan(mint));
    for (const res of scans) expect(res.status).toBe(200);
    const first = botScanResponseSchema.parse(scans[0]?.data);
    expect(first.analysis.mint).toBe(BONK);
    expect(first.account.linked).toBe(false);
    expect(first.quota).toMatchObject({ subject: 'telegram', limit: 5 });
    expect(botScanResponseSchema.parse(scans[4]?.data).quota.remaining).toBe(0);
    // Même token rescanné (dédoublonnage du quota) : toujours servi.
    expect((await scan(BONK)).status).toBe(200);
    const over = await scan(MINT_ACTIVE);
    expect(over.status).toBe(429);
    expect(over.data['code']).toBe('QUOTA_EXCEEDED');
  }, 60_000);

  it('liaison de bout en bout : code à usage unique, état lié dans le Compte, second lien refusé', async () => {
    await link(free.client, freeTg);
    const status = telegramLinkStatusSchema.parse((await free.client.get('/telegram/link')).data);
    expect(status).toMatchObject({ available: true, linked: true, alertsEnabled: true });
    expect(status.linkedAt).not.toBeNull();

    // Le code est consommé : le rejouer échoue.
    const issued = telegramLinkCodeResponseSchema.parse((await pro.client.post('/telegram/link-code')).data);
    const code = new URL(issued.deepLink).searchParams.get('start')?.slice(BOT_START_LINK_PREFIX.length) ?? '';
    // Ce Telegram est déjà lié à un autre compte Raijin : refus explicite, le code reste inutilisé.
    const taken = await bot('POST', '/links', { code, telegramUserId: freeTg });
    expect(taken.status).toBe(409);
    expect(taken.data['code']).toBe('BOT_ACCOUNT_ALREADY_LINKED');
    await link(pro.client, proTg);
    const replay = await bot('POST', '/links', { code, telegramUserId: strangerTg });
    expect(replay.status).toBe(400);
    expect(replay.data['code']).toBe('BOT_LINK_CODE_INVALID');
  });

  it('scans liés : quota du plan (Gratuit, essai Pro), compte vu par le bot sans donnée personnelle', async () => {
    const freeScan = await bot('POST', '/scans', { mint: MINT, telegramUserId: freeTg, chatKind: 'private', trigger: 'command' });
    expect(freeScan.status).toBe(200);
    const parsed = botScanResponseSchema.parse(freeScan.data);
    expect(parsed.account).toMatchObject({ linked: true, plan: 'FREE', trialActive: false });
    // Quota du compte Raijin (et non plus celui du Telegram non lié, épuisé par strangerTg) : première analyse du jour.
    expect(parsed.quota).toMatchObject({ subject: 'user', plan: 'FREE', used: 1 });
    expect(parsed.quota.remaining).toBe((parsed.quota.limit ?? 0) - 1);
    expect(JSON.stringify(freeScan.data)).not.toContain(free.email);
    const proScan = botScanResponseSchema.parse((await bot('POST', '/scans', { mint: MINT, telegramUserId: proTg, chatKind: 'group', trigger: 'mention' })).data);
    expect(proScan.account).toMatchObject({ linked: true, plan: 'PRO', trialActive: true });
    expect(proScan.quota.limit ?? Number.POSITIVE_INFINITY).toBeGreaterThan(parsed.quota.limit ?? 0);
  });

  it('/watch : 201 puis 200, visible dans l’app, mint non analysé 404', async () => {
    const created = await bot('POST', `/accounts/${freeTg}/watches`, { mint: MINT });
    expect(created.status).toBe(201);
    expect(watchSchema.parse(created.data)).toMatchObject({ mint: MINT, status: 'active' });
    expect((await bot('POST', `/accounts/${freeTg}/watches`, { mint: MINT })).status).toBe(200);
    expect((await bot('POST', `/accounts/${proTg}/watches`, { mint: MINT })).status).toBe(201);
    const app = watchListResponseSchema.parse((await free.client.get('/watches')).data);
    expect(app.items.map((watch) => watch.mint)).toContain(MINT);
    const list = watchListResponseSchema.parse((await bot('GET', `/accounts/${freeTg}/watches`)).data);
    expect(list.items.map((watch) => watch.mint)).toEqual(app.items.map((watch) => watch.mint));
    const missing = await bot('POST', `/accounts/${freeTg}/watches`, { mint: 'Y3Pg4fGfK1jz4exHgF2duMUhZvjAa1FdBuJYMsyZfWD' });
    expect(missing.status).toBe(404);
  });

  it('alerte : Pro réclamable tout de suite, Gratuit à +600 s ; résultats sent, retry, blocked', async () => {
    const [reference] = await runJob(free.client, 'watch-fast', [MINT]);
    expect(reference).toMatchObject({ events: 0, alerts: 0 });
    await step(free.client, 1);
    const [detected] = await runJob(free.client, 'watch-fast', [MINT]);
    expect(detected?.['alerts']).toBeGreaterThanOrEqual(2);

    const freeAlert = alertListResponseSchema.parse((await free.client.get(`/alerts?mint=${MINT}&types=mint_reactivated`)).data).items[0];
    const proAlert = alertListResponseSchema.parse((await pro.client.get(`/alerts?mint=${MINT}&types=mint_reactivated`)).data).items[0];
    expect(freeAlert && proAlert).toBeTruthy();

    const rows = await sql<{ alertId: string; delayed: boolean; delay: number; status: string }>(
      `SELECT d."alertId", d."delayed", d."status", EXTRACT(EPOCH FROM (d."availableAt" - d."createdAt"))::int AS delay
         FROM "TelegramAlertDelivery" d WHERE d."alertId" = ANY($1::uuid[])`,
      [[freeAlert?.id, proAlert?.id]],
    );
    const freeRow = rows.find((row) => row.alertId === freeAlert?.id);
    const proRow = rows.find((row) => row.alertId === proAlert?.id);
    expect(freeRow).toMatchObject({ delayed: true, status: 'pending' });
    expect(freeRow?.delay).toBeGreaterThanOrEqual(599);
    expect(freeRow?.delay).toBeLessThanOrEqual(601);
    expect(proRow).toMatchObject({ delayed: false, status: 'pending', delay: 0 });

    // Seule la livraison Pro est due ; une seconde réclamation ne la redonne pas (bail).
    const first = botAlertClaimResponseSchema.parse((await bot('POST', '/alert-deliveries/claim', { limit: 25 })).data);
    const mine = first.deliveries.filter((delivery) => [freeTg, proTg].includes(delivery.telegramUserId));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ telegramUserId: proTg, delayed: false, lang: 'fr', alert: { id: proAlert?.id, type: 'mint_reactivated' } });
    const second = botAlertClaimResponseSchema.parse((await bot('POST', '/alert-deliveries/claim', { limit: 25 })).data);
    expect(second.deliveries.some((delivery) => delivery.id === mine[0]?.id)).toBe(false);
    expect((await bot('POST', `/alert-deliveries/${mine[0]?.id}/result`, { status: 'sent' })).status).toBe(204);
    expect((await bot('POST', `/alert-deliveries/${mine[0]?.id}/result`, { status: 'blocked' })).status).toBe(204);
    expect((await sql<{ status: string }>(`SELECT "status" FROM "TelegramAlertDelivery" WHERE "id" = $1`, [mine[0]?.id]))[0]?.status).toBe('sent');

    // Gratuit : délai écoulé (simulé en base), livraison marquée `delayed`, 429 → retry, puis 403 → blocked.
    await sql(`UPDATE "TelegramAlertDelivery" SET "availableAt" = now() WHERE "alertId" = $1`, [freeAlert?.id]);
    const due = botAlertClaimResponseSchema.parse((await bot('POST', '/alert-deliveries/claim', { limit: 25 })).data);
    const delayed = due.deliveries.find((delivery) => delivery.telegramUserId === freeTg);
    expect(delayed).toMatchObject({ delayed: true, alert: { id: freeAlert?.id } });
    expect((await bot('POST', `/alert-deliveries/${delayed?.id}/result`, { status: 'retry', retryAfterSeconds: 1 })).status).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    const again = botAlertClaimResponseSchema.parse((await bot('POST', '/alert-deliveries/claim', { limit: 25 })).data);
    expect(again.deliveries.find((delivery) => delivery.id === delayed?.id)).toBeDefined();
    expect((await bot('POST', `/alert-deliveries/${delayed?.id}/result`, { status: 'blocked' })).status).toBe(204);
    const status = telegramLinkStatusSchema.parse((await free.client.get('/telegram/link')).data);
    expect(status).toMatchObject({ linked: true, alertsEnabled: false });
    expect((await sql<{ status: string }>(`SELECT "status" FROM "TelegramAlertDelivery" WHERE "id" = $1`, [delayed?.id]))[0]?.status).toBe('blocked');

    // Réactivation depuis le Compte : le blocage est effacé.
    const enabled = await free.client.patch('/telegram/link', { alertsEnabled: true });
    expect(enabled.status).toBe(200);
    expect(telegramLinkStatusSchema.parse(enabled.data).alertsEnabled).toBe(true);
    expect((await bot('POST', '/alert-deliveries/00000000-0000-4000-8000-000000000000/result', { status: 'sent' })).status).toBe(204);
  }, 60_000);

  it('délier depuis l’app : le bot voit le compte non lié, /watch refusé', async () => {
    expect((await free.client.delete('/telegram/link')).status).toBe(204);
    expect(telegramLinkStatusSchema.parse((await free.client.get('/telegram/link')).data)).toMatchObject({ linked: false });
    const watches = await bot('GET', `/accounts/${freeTg}/watches`);
    expect(watches.status).toBe(403);
    expect(watches.data['code']).toBe('BOT_ACCOUNT_NOT_LINKED');
    // Déliaison côté bot (/unlink), idempotente.
    expect((await bot('DELETE', `/links/${proTg}`)).status).toBe(204);
    expect((await bot('DELETE', `/links/${proTg}`)).status).toBe(204);
  });
});
