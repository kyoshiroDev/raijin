import { AUTH_EMAIL_LINK_PATHS, alertListResponseSchema, maskBotEmail, telegramLinkCodeResponseSchema, telegramLinkStatusSchema, watchListResponseSchema } from '@raijin/shared-contracts';
import axios from 'axios';
import Redis from 'ioredis';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Client as PgClient } from 'pg';
import { E2E_BOT_SERVICE_TOKEN, stopApi } from '../support/api-server';
import { ApiClient, tokenFrom, uniqueFreeEmail, waitForMail } from '../support/client';

/**
 * Bot Telegram de bout en bout en mode `fake` (docs/BOT.md §11, §13, §14.4) : `dist/apps/bot/main.js` (bot:build) en
 * polling contre le faux Bot API local (`apps/bot/tools/fake-telegram.mjs`, aucun appel à api.telegram.org) et l'API
 * réelle des e2e (base `raijin_bot`). Parcours : /start, liaison depuis la page Compte (code → `/start link_<code>`),
 * /scan, /watch, groupe (ajout, mention, /autoscan on), alertes Gratuit différées (+600 s simulées en base) puis Pro
 * immédiates par le travailleur, 403 de Telegram → alertes coupées (« bloqué »).
 * Partage le scénario `watch-mint-reactivated` avec watches.e2e et bot.e2e : lancer ce fichier seul.
 */
const ROOT = join(__dirname, '..', '..', '..', '..');
const SCENARIO = 'watch-mint-reactivated';
const MINT = '6kA3B4uMv3vuePwmUcH5ca3xWtV3KnfHzBfzTtWziG83';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const PASSWORD = 'une phrase de passe e2e solide';
const DATABASE_URL = process.env['DATABASE_URL'] ?? 'postgresql://raijin:changeme-factice@localhost:5433/raijin?schema=public';
const FAKE_PORT = Number(process.env['FAKE_TELEGRAM_PORT'] ?? 8091);
const BOT_PORT = Number(process.env['BOT_E2E_PORT'] ?? 3391);
const FAKE = `http://127.0.0.1:${FAKE_PORT}`;
/** Utilisateur et groupe factices du faux serveur. */
const TG_USER = '424242';
const TG_GROUP = '-1001234567890';
/** Redis du bot pour ce banc (base 4, jamais celle de l'API) : anti-spam remis à zéro avant le parcours. */
const BOT_REDIS_URL = process.env['BOT_REDIS_URL'] ?? 'redis://localhost:6380/4';

/**
 * Le nettoyage efface des clés par motif : refusé hors d'un Redis local (hôte `localhost` ou `127.0.0.1`) et hors de
 * la base 4 dédiée au banc, pour qu'une `BOT_REDIS_URL` mal renseignée ne vide jamais un Redis partagé ou distant.
 */
function assertLocalBenchRedis(raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('BOT_REDIS_URL invalide : nettoyage du banc refusé');
  }
  const local = url.protocol === 'redis:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (!local || url.pathname !== '/4') {
    throw new Error(`BOT_REDIS_URL doit viser un Redis local, base 4 (reçu : ${url.protocol}//${url.hostname}${url.pathname}) : nettoyage du banc refusé`);
  }
}

/** Efface les clés correspondant aux motifs, par `SCAN` (jamais `KEYS`, bloquant), sur le Redis local du banc. */
async function deleteBenchKeys(patterns: readonly string[]): Promise<void> {
  assertLocalBenchRedis(BOT_REDIS_URL);
  const redis = new Redis(BOT_REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
  await redis.connect();
  try {
    for (const pattern of patterns) {
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
        cursor = next;
        if (keys.length > 0) await redis.del(...keys);
      } while (cursor !== '0');
    }
  } finally {
    await redis.quit();
  }
}
const DISCLAIMER = 'Analyse de risque, pas un conseil en investissement.';
/** Groupe : langue du groupe (`en` tant qu'un admin n'a pas fait `/lang fr`). */
const DISCLAIMER_ANY = /Analyse de risque, pas un conseil en investissement\.|Risk analysis, not investment advice\./;

interface SentEntry {
  method: string;
  chat_id?: string | number;
  text?: string;
  photo?: string;
  failed?: number;
  reply_markup?: { inline_keyboard?: { text: string; url?: string; callback_data?: string }[][] };
}

const children: ChildProcess[] = [];

function startProcess(name: string, args: string[], env: Record<string, string>, ready: string): Promise<ChildProcess> {
  const logDir = join(ROOT, 'dist', 'api-e2e');
  mkdirSync(logDir, { recursive: true });
  const log = createWriteStream(join(logDir, `${name}.log`));
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { PATH: process.env['PATH'] ?? '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} ne démarre pas (dist/api-e2e/${name}.log)`)), 30_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString('utf8').includes(ready)) {
        clearTimeout(timer);
        resolve(child);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`${name} s'est arrêté (code ${code ?? 'signal'}, dist/api-e2e/${name}.log)`));
    });
  });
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

function internal(method: 'DELETE' | 'GET', path: string) {
  return axios.request({ method, url: `/api/v1/internal/bot${path}`, headers: { Authorization: `Bearer ${E2E_BOT_SERVICE_TOKEN}` }, validateStatus: () => true });
}

async function sent(): Promise<SentEntry[]> {
  return (await axios.get<{ sent: SentEntry[] }>(`${FAKE}/_raijin/sent`)).data.sent;
}

/** Envoie un message de l'utilisateur factice (privé ou groupe) et attend la réponse du bot qui satisfait `match`. */
async function say(text: string, match: (entry: SentEntry) => boolean, chat: 'private' | 'group' = 'private', timeoutMs = 20_000): Promise<SentEntry> {
  const before = (await sent()).length;
  await axios.post(`${FAKE}/_raijin/say`, { text, chat });
  return waitSent(match, before, timeoutMs, `réponse à « ${text.slice(0, 40)} »`);
}

async function waitSent(match: (entry: SentEntry) => boolean, from: number, timeoutMs: number, what: string): Promise<SentEntry> {
  const deadline = Date.now() + timeoutMs;
  let all: SentEntry[] = [];
  while (Date.now() < deadline) {
    all = await sent();
    const found = all.slice(from).find(match);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Aucun envoi du bot pour ${what} ; reçus : ${JSON.stringify(all.slice(from).map((e) => ({ m: e.method, c: e.chat_id, t: e.text?.slice(0, 80), f: e.failed })))}`);
}

/**
 * E-mail masqué tel qu'affiché dans le bouton « Confirmer » : masquage du contrat (`maskBotEmail`), puis troncature à
 * 32 caractères avec « … » (copie de `LINK_BUTTON_EMAIL_MAX_LENGTH` et de `cleanHostileText`, libs/bot : hors des
 * frontières d'api-e2e). Adresses ASCII de test : un caractère = un graphème.
 */
function linkButtonEmail(masked: string): string {
  const max = 32;
  return masked.length <= max ? masked : `${masked.slice(0, max - 1).trimEnd()}…`;
}

const toUser = (entry: SentEntry) => String(entry.chat_id) === TG_USER;
const toGroup = (entry: SentEntry) => String(entry.chat_id) === TG_GROUP;
const buttons = (entry: SentEntry) => entry.reply_markup?.inline_keyboard?.flat() ?? [];

/**
 * Remet à zéro le compteur anti-spam de l'utilisateur factice (5 demandes par minute, puis 10 min ignoré, docs/BOT.md) :
 * les tests privés (`/start link_<code>`, deux /scan ; « Confirmer » avec un jeton valide n'est pas compté) et le groupe
 * (deux mentions, l'adresse collée) dépassent sinon 5 demandes dans la même minute. L'anti-spam n'est pas l'objet de ce banc (couvert par les tests unitaires).
 */
async function resetUserRateLimit(): Promise<void> {
  await deleteBenchKeys([`*spam:user:${TG_USER}:*`, `*spam:mute:${TG_USER}`]);
}

async function runJob(client: ApiClient, name: string, mints?: string[]) {
  const res = await client.post<{ results: Record<string, number>[] }>(`/internal/jobs/${name}/run`, mints ? { mints } : {});
  expect(res.status).toBe(200);
  return res.data.results;
}

async function step(client: ApiClient, value: number): Promise<void> {
  expect((await client.post(`/internal/fixtures/${SCENARIO}`, { step: value })).status).toBe(200);
}

describe('Bot Telegram en mode fake contre l’API réelle (base raijin_bot)', () => {
  let user: { client: ApiClient; email: string };

  beforeAll(async () => {
    if (!existsSync(join(ROOT, 'dist', 'apps', 'bot', 'main.js'))) throw new Error('dist/apps/bot/main.js absent : lancer « nx run bot:build »');
    // Anti-spam d'un passage précédent (même groupe, mêmes tokens < 10 min) et `update_id` déjà réservés (anti-doublon,
    // 1 h) : effacés, base Redis dédiée au banc. Le faux serveur renumérote ses mises à jour à partir de 1 à chaque
    // démarrage : sans cela, un second passage dans l'heure verrait toutes ses mises à jour ignorées comme doublons.
    await deleteBenchKeys(['*spam:*', '*update:*']);
    // Utilisateur factice du faux serveur : délié d'un passage précédent.
    expect((await internal('DELETE', `/links/${TG_USER}`)).status).toBe(204);
    await startProcess('fake-telegram', ['apps/bot/tools/fake-telegram.mjs'], { FAKE_TELEGRAM_PORT: String(FAKE_PORT), FAKE_TELEGRAM_LANG: 'fr' }, 'Faux Telegram');
    const host = process.env['HOST'] ?? 'localhost';
    const apiPort = process.env['API_PORT'] ?? '3200';
    await startProcess(
      'bot',
      ['dist/apps/bot/main.js'],
      {
        NODE_ENV: 'development',
        BOT_TRANSPORT: 'fake',
        TELEGRAM_API_ROOT: FAKE,
        BOT_PORT: String(BOT_PORT),
        RAIJIN_API_INTERNAL_URL: `http://${host}:${apiPort}/api/v1`,
        BOT_SERVICE_TOKEN: E2E_BOT_SERVICE_TOKEN,
        BOT_REDIS_URL,
        BOT_BULLMQ_PREFIX: 'raijin-botdev',
        BOT_ALERT_POLL_SECONDS: '5',
        APP_URL: 'http://localhost:4310',
        API_URL: `http://${host}:${apiPort}`,
        LANDING_URL: 'http://localhost:4330',
      },
      'Bot Raijin à l',
    );
    const deadline = Date.now() + 20_000;
    let status = '';
    while (Date.now() < deadline && status !== 'ready') {
      status = String((await axios.get(`http://127.0.0.1:${BOT_PORT}/health`, { validateStatus: () => true })).data?.bot ?? '');
      if (status !== 'ready') await new Promise((resolve) => setTimeout(resolve, 300));
    }
    expect(status).toBe('ready');

    const email = uniqueFreeEmail('bot-fake');
    const client = new ApiClient();
    client.headers['X-Forwarded-For'] = `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;
    await client.init();
    expect((await client.post('/auth/register', { email, password: PASSWORD, acceptTerms: true })).status).toBe(202);
    const text = await waitForMail(email, 'Confirme ton adresse');
    expect((await client.post('/auth/verify-email', { token: tokenFrom(text, AUTH_EMAIL_LINK_PATHS.verifyEmail) })).status).toBe(200);
    user = { client, email };
    await step(client, 0);
  }, 90_000);

  afterAll(async () => {
    if (user) {
      const list = watchListResponseSchema.safeParse((await user.client.get('/watches')).data);
      for (const watch of list.success ? list.data.items : []) await user.client.delete(`/watches/${watch.id}`);
      await step(user.client, 0);
    }
    await internal('DELETE', `/links/${TG_USER}`);
    for (const child of children.reverse()) await stopApi(child);
  });

  it('/start : accueil, bouton de liaison, aucun emoji hors liste', async () => {
    const reply = await say('/start', (entry) => toUser(entry) && (entry.text ?? '').includes('Raijin Shield'));
    expect(reply.text).toContain('vérifie le risque');
    expect(reply.text).not.toMatch(/🚀|💰|📈|\bgem\b|\bmoon\b|x10/i);
  });

  it('liaison de bout en bout : code de la page Compte → /start link_<code> → compte lié', async () => {
    expect(telegramLinkStatusSchema.parse((await user.client.get('/telegram/link')).data)).toMatchObject({ available: true, linked: false });
    const { deepLink } = telegramLinkCodeResponseSchema.parse((await user.client.post('/telegram/link-code')).data);
    expect(deepLink).toMatch(/^https:\/\/t\.me\/RaijinShieldBot\?start=link_[A-Za-z0-9_-]{32}$/);
    const payload = new URL(deepLink).searchParams.get('start');
    // Confirmation d'abord : rien n'est relié tant que « Confirmer » n'est pas pressé.
    const ask = await say(`/start ${payload}`, (entry) => toUser(entry) && (entry.text ?? '').includes('Relier ce compte Telegram'));
    expect(telegramLinkStatusSchema.parse((await user.client.get('/telegram/link')).data)).toMatchObject({ linked: false });
    const confirm = buttons(ask).find((button) => button.callback_data?.startsWith('l:'));
    expect(confirm?.text).toBe(`Confirmer la liaison à ${linkButtonEmail(maskBotEmail(user.email))}`);
    const before = (await sent()).length;
    await axios.post(`${FAKE}/_raijin/click`, { data: confirm?.callback_data });
    const reply = await waitSent((entry) => toUser(entry) && (entry.text ?? '').includes('relié'), before, 20_000, 'confirmation de liaison');
    expect(reply.text).toContain('Ton compte Raijin');
    expect(reply.text).toContain('est relié');
    const status = telegramLinkStatusSchema.parse((await user.client.get('/telegram/link')).data);
    expect(status).toMatchObject({ linked: true, alertsEnabled: true });
    // Rejouer le même lien : refus, rien n'est délié.
    const replay = await say(`/start ${payload}`, (entry) => toUser(entry) && /plus valide|déjà relié|est relié/.test(entry.text ?? ''));
    expect(replay.text).not.toContain('Ton compte Raijin est relié. Les alertes');
  }, 40_000);

  it('/scan : photo, légende avec verdict et mention, 3 boutons (analyse complète avec UTM)', async () => {
    const reply = await say(`/scan ${BONK}`, (entry) => toUser(entry) && entry.method === 'sendPhoto');
    expect(reply.text).toContain(DISCLAIMER);
    // Français : SAIN / PRUDENCE / DANGER (docs/BOT.md §5, anglais SAFE / CAUTION / DANGER).
    expect(reply.text).toMatch(/<b>(🛡 SAIN|⚠️ PRUDENCE|⛔ DANGER)<\/b>/);
    const list = buttons(reply);
    expect(list).toHaveLength(3);
    const full = list.find((button) => button.url);
    expect(full?.url).toContain('utm_source=telegram');
    expect(full?.url).toContain(BONK);
    expect(JSON.stringify(list)).not.toMatch(/buy|achat|acheter|swap|wallet/i);
  }, 40_000);

  it('/watch : suivi créé dans l’app, rejoué « déjà suivi »', async () => {
    await say(`/scan ${MINT}`, (entry) => toUser(entry) && entry.method === 'sendPhoto');
    const added = await say(`/watch ${MINT}`, (entry) => toUser(entry) && (entry.text ?? '').includes('suis'));
    expect(added.text).toContain('Tu suis maintenant ce token');
    const watches = watchListResponseSchema.parse((await user.client.get('/watches')).data);
    expect(watches.items.map((watch) => watch.mint)).toContain(MINT);
    const again = await say(`/watch ${MINT}`, (entry) => toUser(entry) && (entry.text ?? '').includes('suis'));
    expect(again.text).toContain('Tu suis déjà ce token');
  }, 60_000);

  it('groupe : ajout (accueil), mention analysée, /autoscan on puis adresse collée analysée', async () => {
    await resetUserRateLimit();
    const before = (await sent()).length;
    await axios.post(`${FAKE}/_raijin/added`, {});
    await waitSent(toGroup, before, 15_000, 'accueil du groupe');
    const mention = await say(`@RaijinShieldBot ${USDC}`, (entry) => toGroup(entry) && entry.method === 'sendPhoto', 'group');
    expect(mention.text).toMatch(DISCLAIMER_ANY);
    // Même token dans ce groupe < 10 min : « Déjà analysé », en réponse au message précédent.
    const dedupe = await say(`@RaijinShieldBot ${USDC}`, (entry) => toGroup(entry) && entry.method === 'sendMessage', 'group');
    expect(dedupe.text).toMatch(/Already analysed|Déjà analysé/);
    const on = await say('/autoscan on', (entry) => toGroup(entry) && entry.method === 'sendMessage', 'group');
    expect(on.text).toBeTruthy();
    const pasted = await say(`regardez ${BONK}`, (entry) => toGroup(entry) && entry.method === 'sendPhoto', 'group');
    expect(pasted.text).toMatch(DISCLAIMER_ANY);
  }, 60_000);

  it('alerte Gratuit : retenue 600 s, puis envoyée avec « Les Pro l’ont reçue 10 min plus tôt » et le bouton Pro', async () => {
    expect(await runJob(user.client, 'watch-fast', [MINT])).toEqual([expect.objectContaining({ events: 0, alerts: 0 })]);
    await runJob(user.client, 'watch-full', [MINT]);
    await step(user.client, 1);
    const before = (await sent()).length;
    const [detected] = await runJob(user.client, 'watch-fast', [MINT]);
    expect(detected?.['alerts']).toBeGreaterThanOrEqual(1);
    const alert = alertListResponseSchema.parse((await user.client.get(`/alerts?mint=${MINT}&types=mint_reactivated`)).data).items[0];
    expect(alert).toBeDefined();

    // Deux relèves du travailleur (5 s) : rien n'est parti.
    await new Promise((resolve) => setTimeout(resolve, 11_000));
    expect((await sent()).slice(before).filter((entry) => toUser(entry) && (entry.text ?? '').includes('Autorité de mint réactivée'))).toHaveLength(0);
    const [row] = await sql<{ status: string; delayed: boolean }>(`SELECT "status", "delayed" FROM "TelegramAlertDelivery" WHERE "alertId" = $1`, [alert?.id]);
    expect(row).toEqual({ status: 'pending', delayed: true });

    // Délai écoulé (simulé en base) : envoi à la relève suivante.
    await sql(`UPDATE "TelegramAlertDelivery" SET "availableAt" = now() WHERE "alertId" = $1`, [alert?.id]);
    const message = await waitSent((entry) => toUser(entry) && (entry.text ?? '').includes('Autorité de mint réactivée'), before, 20_000, 'alerte Gratuit');
    expect(message.text).toContain('Les Pro l’ont reçue 10 min plus tôt');
    expect(buttons(message).some((button) => (button.url ?? '').includes('/go/pro') || button.callback_data !== undefined)).toBe(true);
    const deadline = Date.now() + 10_000;
    let status = '';
    while (Date.now() < deadline && status !== 'sent') {
      status = (await sql<{ status: string }>(`SELECT "status" FROM "TelegramAlertDelivery" WHERE "alertId" = $1`, [alert?.id]))[0]?.status ?? '';
      if (status !== 'sent') await new Promise((resolve) => setTimeout(resolve, 300));
    }
    expect(status).toBe('sent');
  }, 90_000);

  it('alerte Pro (essai) : immédiate, sans mention de délai', async () => {
    await sql(`UPDATE "User" SET "trialStatus" = 'ACTIVE', "trialEndsAt" = now() + interval '7 days' WHERE "email" = $1`, [user.email]);
    await step(user.client, 2);
    const before = (await sent()).length;
    const [detected] = await runJob(user.client, 'watch-fast', [MINT]);
    expect(detected?.['alerts']).toBeGreaterThanOrEqual(1);
    const message = await waitSent((entry) => toUser(entry) && (entry.text ?? '').includes('Autorité de freeze réactivée'), before, 15_000, 'alerte Pro');
    expect(message.text).not.toContain('10 min plus tôt');
    const alert = alertListResponseSchema.parse((await user.client.get(`/alerts?mint=${MINT}&types=freeze_reactivated`)).data).items[0];
    const [row] = await sql<{ delayed: boolean }>(`SELECT "delayed" FROM "TelegramAlertDelivery" WHERE "alertId" = $1`, [alert?.id]);
    expect(row?.delayed).toBe(false);
  }, 60_000);

  it('403 de Telegram (bot bloqué) : livraison « blocked », alertes Telegram coupées dans le Compte', async () => {
    await axios.post(`${FAKE}/_raijin/fail`, { methods: ['sendMessage'], code: 403, times: 3 });
    const before = (await sent()).length;
    const [full] = await runJob(user.client, 'watch-full', [MINT]);
    expect(full).toEqual(expect.objectContaining({ alerts: expect.any(Number) }));
    expect(full?.['alerts']).toBeGreaterThanOrEqual(1);
    await waitSent((entry) => toUser(entry) && entry.failed === 403, before, 15_000, 'envoi refusé (403)');
    const deadline = Date.now() + 10_000;
    let alertsEnabled = true;
    while (Date.now() < deadline && alertsEnabled) {
      alertsEnabled = telegramLinkStatusSchema.parse((await user.client.get('/telegram/link')).data).alertsEnabled;
      if (alertsEnabled) await new Promise((resolve) => setTimeout(resolve, 300));
    }
    expect(alertsEnabled).toBe(false);
    const rows = await sql<{ status: string }>(
      `SELECT d."status" FROM "TelegramAlertDelivery" d JOIN "Alert" a ON a."id" = d."alertId" WHERE d."telegramUserId" = $1 AND a."type" = 'verdict_degraded' ORDER BY d."createdAt" DESC LIMIT 1`,
      [TG_USER],
    );
    expect(rows[0]?.status).toBe('blocked');
  }, 60_000);
});
