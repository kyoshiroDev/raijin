import { BOT_FIXTURE_MINTS, makeBotAnalysis, makeBotQuota } from '@raijin/bot-util';
import type { BotAccount } from '@raijin/shared-contracts';
import { SecretValue } from '../config/secret-value';
import { HttpRaijinApiClient } from './http-raijin-api.client';
import { RaijinApiError } from './raijin-api';

const SERVICE_TOKEN = 'service-token-for-tests-'.padEnd(64, 'x');
const BASE = 'http://raijin-api:3000/api/v1';
const ACCOUNT: BotAccount = { telegramUserId: '424242', lang: 'fr', linked: false, plan: null, trialActive: false, alertsEnabled: false };

interface Recorded {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly redirect: RequestRedirect | undefined;
}

type Route = (request: Recorded) => Response | Promise<Response>;

/** Faux serveur de l'API : un `fetch` en mémoire qui enregistre les requêtes (aucun réseau). */
function fakeServer(route: Route) {
  const requests: Recorded[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const recorded: Recorded = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      redirect: init?.redirect,
    };
    requests.push(recorded);
    return route(recorded);
  }) as typeof fetch;
  const client = new HttpRaijinApiClient({ baseUrl: BASE, serviceToken: new SecretValue(SERVICE_TOKEN), timeoutMs: 1_000, fetch: fetchImpl });
  return { client, requests };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

async function rejection(promise: Promise<unknown>): Promise<RaijinApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RaijinApiError) return error;
    throw error;
  }
  throw new Error('Aucune erreur levée.');
}

describe('HttpRaijinApiClient', () => {
  it('appelle la route interne avec le jeton de service, sans suivre de redirection', async () => {
    const { client, requests } = fakeServer(() => json(200, ACCOUNT));
    await expect(client.upsertAccount('424242', { languageCode: 'fr-FR' })).resolves.toEqual(ACCOUNT);
    expect(requests).toEqual([
      {
        url: `${BASE}/internal/bot/accounts/424242`,
        method: 'PUT',
        headers: { authorization: `Bearer ${SERVICE_TOKEN}`, accept: 'application/json', 'content-type': 'application/json' },
        body: { languageCode: 'fr-FR' },
        redirect: 'error',
      },
    ]);
  });

  it('analyse : requête et réponse validées par le contrat', async () => {
    const response = { analysis: makeBotAnalysis({ verdict: 'danger' }), quota: makeBotQuota(), account: ACCOUNT };
    const { client, requests } = fakeServer(() => json(200, response));
    const result = await client.scan({ mint: BOT_FIXTURE_MINTS.danger, telegramUserId: '424242', chatKind: 'group', trigger: 'command' });
    expect(result.analysis.verdict).toBe('danger');
    expect(requests[0]?.url).toBe(`${BASE}/internal/bot/scans`);
  });

  it('liaison : réponse avec l’e-mail masqué du compte lié (contrat), sinon INVALID_RESPONSE', async () => {
    const linked = { ...ACCOUNT, linked: true, plan: 'FREE', alertsEnabled: true, maskedEmail: 'g•••••y@raijinshield.com' };
    const { client, requests } = fakeServer(() => json(200, linked));
    expect((await client.link({ code: 'A'.repeat(32), telegramUserId: '424242' })).maskedEmail).toBe('g•••••y@raijinshield.com');
    expect(requests[0]?.url).toBe(`${BASE}/internal/bot/links`);
    const missing = fakeServer(() => json(200, { ...linked, maskedEmail: undefined }));
    expect((await rejection(missing.client.link({ code: 'A'.repeat(32), telegramUserId: '424242' }))).code).toBe('INVALID_RESPONSE');
  });

  it('aperçu de liaison (code non consommé) et /forget : routes, contrat, entrée validée', async () => {
    const preview = { maskedEmail: 'g•••••y@raijinshield.com', expiresAt: '2026-11-26T10:10:00.000Z' };
    const { client, requests } = fakeServer(() => json(200, preview));
    expect(await client.previewLink({ code: 'A'.repeat(32), telegramUserId: '424242' })).toEqual(preview);
    expect(requests[0]).toMatchObject({ method: 'POST', url: `${BASE}/internal/bot/links/preview` });
    const bad = fakeServer(() => json(200, { maskedEmail: 'x' }));
    expect((await rejection(bad.client.previewLink({ code: 'A'.repeat(32), telegramUserId: '424242' }))).code).toBe('INVALID_RESPONSE');
    const forget = fakeServer(() => new Response(null, { status: 204 }));
    await forget.client.forgetAccount('424242');
    expect(forget.requests[0]).toMatchObject({ method: 'DELETE', url: `${BASE}/internal/bot/accounts/424242` });
    expect((await rejection(forget.client.forgetAccount('../links'))).code).toBe('INVALID_REQUEST');
    expect(forget.requests).toHaveLength(1);
  });

  it('rejette une réponse non conforme', async () => {
    const { client } = fakeServer(() => json(200, { ...ACCOUNT, plan: 'ULTRA' }));
    expect((await rejection(client.link({ code: 'A'.repeat(32), telegramUserId: '424242' }))).code).toBe('INVALID_RESPONSE');
    const broken = fakeServer(() => new Response('<html>', { status: 200 }));
    expect((await rejection(broken.client.link({ code: 'A'.repeat(32), telegramUserId: '424242' }))).code).toBe('INVALID_RESPONSE');
  });

  it('refuse une entrée invalide sans appeler l’API', async () => {
    const { client, requests } = fakeServer(() => json(200, ACCOUNT));
    expect((await rejection(client.upsertAccount('../admin', {}))).code).toBe('INVALID_REQUEST');
    expect((await rejection(client.removeWatch('424242', '<script>'))).code).toBe('INVALID_REQUEST');
    expect((await rejection(client.link({ code: 'short', telegramUserId: '424242' }))).code).toBe('INVALID_REQUEST');
    expect(requests).toHaveLength(0);
  });

  it('401 (jeton invalide) → UNAUTHORIZED, message sans jeton', async () => {
    const { client } = fakeServer(() => json(401, { code: 'UNAUTHORIZED', message: 'Non autorisé.' }));
    const error = await rejection(client.sendEvent({ type: 'bot_group_added', properties: {} }));
    expect(error).toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(error.message).not.toContain(SERVICE_TOKEN);
  });

  it('erreurs métier : code du corps, sinon déduit du statut', async () => {
    const invalid = fakeServer(() => json(400, { code: 'BOT_LINK_CODE_INVALID', message: 'x' }));
    expect((await rejection(invalid.client.link({ code: 'A'.repeat(32), telegramUserId: '1' }))).code).toBe('BOT_LINK_CODE_INVALID');
    const quota = fakeServer(() => json(429, { code: 'QUOTA_EXCEEDED', message: 'x' }, { 'retry-after': '30' }));
    expect(await rejection(quota.client.scan({ mint: BOT_FIXTURE_MINTS.warn, telegramUserId: '1', chatKind: 'private', trigger: 'paste' }))).toMatchObject({
      code: 'QUOTA_EXCEEDED',
      retryAfterSeconds: 30,
    });
    const notFound = fakeServer(() => new Response('', { status: 404 }));
    expect((await rejection(notFound.client.unlink('1'))).code).toBe('NOT_FOUND');
  });

  it('panne réseau et délai dépassé', async () => {
    const down = fakeServer(() => Promise.reject(new TypeError('fetch failed')));
    expect((await rejection(down.client.unlink('1'))).code).toBe('NETWORK_ERROR');
    const slow = fakeServer(() => Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
    expect((await rejection(slow.client.unlink('1'))).code).toBe('TIMEOUT');
  });

  it('suivi : 201 créé, 200 déjà suivi', async () => {
    const watch = {
      id: '00000000-0000-4000-8000-000000000001',
      mint: BOT_FIXTURE_MINTS.warn,
      token: null,
      status: 'active',
      pausedReason: null,
      lastVerdict: null,
      lastCheckedAt: null,
      unreadAlerts: 0,
      createdAt: '2026-11-26T10:00:00.000Z',
    };
    let status = 201;
    const { client, requests } = fakeServer(() => json(status, watch));
    await expect(client.addWatch('1', BOT_FIXTURE_MINTS.warn)).resolves.toMatchObject({ created: true });
    status = 200;
    await expect(client.addWatch('1', BOT_FIXTURE_MINTS.warn)).resolves.toMatchObject({ created: false });
    expect(requests[0]).toMatchObject({ url: `${BASE}/internal/bot/accounts/1/watches`, body: { mint: BOT_FIXTURE_MINTS.warn } });
  });

  it('livraisons d’alerte : identifiant validé, résultat envoyé', async () => {
    const { client, requests } = fakeServer(() => new Response(null, { status: 204 }));
    await client.reportAlertResult('3f6c1f0e-8a4b-4c1d-9e2f-0a1b2c3d4e5f', { status: 'retry', retryAfterSeconds: 12 });
    expect(requests[0]).toMatchObject({
      url: `${BASE}/internal/bot/alert-deliveries/3f6c1f0e-8a4b-4c1d-9e2f-0a1b2c3d4e5f/result`,
      body: { status: 'retry', retryAfterSeconds: 12 },
    });
    expect((await rejection(client.reportAlertResult('x/../../admin', { status: 'sent' }))).code).toBe('INVALID_REQUEST');
  });

  it('image OG : route publique sans jeton, PNG seulement', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const { client, requests } = fakeServer(() => new Response(png, { status: 200, headers: { 'content-type': 'image/png', etag: '"abc123"' } }));
    await expect(client.fetchOgImage(BOT_FIXTURE_MINTS.safe)).resolves.toEqual({ png, etag: '"abc123"' });
    expect(requests[0]?.url).toBe(`${BASE}/og/${BOT_FIXTURE_MINTS.safe}.png`);
    expect(requests[0]?.headers['authorization']).toBeUndefined();
    const html = fakeServer(() => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    await expect(html.client.fetchOgImage(BOT_FIXTURE_MINTS.safe)).resolves.toBeNull();
    const down = fakeServer(() => Promise.reject(new TypeError('fetch failed')));
    await expect(down.client.fetchOgImage(BOT_FIXTURE_MINTS.safe)).resolves.toBeNull();
  });
});
