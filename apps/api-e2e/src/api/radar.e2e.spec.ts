import {
  ANALYSIS_CHECK_IDS,
  AUTH_EMAIL_LINK_PATHS,
  RADAR_NOT_EVALUATED_CHECK_IDS,
  findForbiddenRadarWords,
  radarAccessResponseSchema,
  radarListResponseSchema,
  type RadarListResponse,
  type Verdict,
} from '@raijin/shared-contracts';
import { randomBytes } from 'node:crypto';
import { Client as PgClient } from 'pg';
import { ApiClient, tokenFrom, uniqueFreeEmail, waitForMail } from '../support/client';

/**
 * Radar des nouveaux tokens (v1.1, docs/RADAR.md §7, §11) contre l'API réelle (Postgres, Redis). En mode fixtures, le
 * collecteur du radar est indisponible (jamais de réseau) : les lignes sont posées en base (`RadarEntry`), comme le
 * feraient les jobs, puis lues par `GET radar`. La route ne fait que lire : aucune source externe n'est appelée.
 */
const PASSWORD = 'une phrase de passe e2e solide';
const DATABASE_URL = process.env['DATABASE_URL'] ?? 'postgresql://raijin:changeme-factice@localhost:5433/raijin?schema=public';
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/**
 * Champs qu'aucune réponse du radar ne doit porter (docs/RADAR.md §1 : ni prix, ni volume, ni market cap, ni variation ;
 * neutralité stricte : la liquidité en USD reste en base, réservée au moteur et au banc).
 */
const FORBIDDEN_KEYS = /price|volume|market ?cap|marketcap|fdv|change|variation|txns|buys|sells|usd|liquidity/i;

function randomIp(): string {
  const b = randomBytes(3);
  return `10.${b[0]}.${b[1]}.${b[2]}`;
}

/** Adresse base58 de 32 octets valide, propre à ce test (jamais celle d'un autre spec). */
function randomMint(): string {
  let n = BigInt(`0x${randomBytes(32).toString('hex')}`) | (1n << 255n);
  let out = '';
  while (n > 0n) {
    out = BASE58[Number(n % 58n)] + out;
    n /= 58n;
  }
  return out;
}

async function sql<T = Record<string, unknown>>(query: string, params: unknown[]): Promise<T[]> {
  const pg = new PgClient({ connectionString: DATABASE_URL });
  await pg.connect();
  try {
    return (await pg.query(query, params)).rows as T[];
  } finally {
    await pg.end();
  }
}

async function registered(prefix: string): Promise<{ client: ApiClient; email: string }> {
  // Domaine jetable : pas d'essai Pro automatique, le plan voulu est posé ensuite en base.
  const email = uniqueFreeEmail(prefix);
  const client = new ApiClient();
  client.headers['X-Forwarded-For'] = randomIp();
  await client.init();
  expect((await client.post('/auth/register', { email, password: PASSWORD, acceptTerms: true })).status).toBe(202);
  return { client, email };
}

async function verifiedUser(prefix: string, plan: 'free' | 'pro' | 'trial' | 'trial-ended'): Promise<{ client: ApiClient; email: string }> {
  const { client, email } = await registered(prefix);
  const text = await waitForMail(email, 'Confirme ton adresse');
  expect((await client.post('/auth/verify-email', { token: tokenFrom(text, AUTH_EMAIL_LINK_PATHS.verifyEmail) })).status).toBe(200);
  if (plan === 'pro') await sql(`UPDATE "User" SET "plan" = 'PRO' WHERE "email" = $1`, [email]);
  if (plan === 'trial') await sql(`UPDATE "User" SET "trialStatus" = 'ACTIVE', "trialStartedAt" = now(), "trialEndsAt" = now() + interval '7 days' WHERE "email" = $1`, [email]);
  if (plan === 'trial-ended') {
    await sql(`UPDATE "User" SET "trialStatus" = 'ENDED', "trialStartedAt" = now() - interval '8 days', "trialEndsAt" = now() - interval '1 day' WHERE "email" = $1`, [email]);
  }
  return { client, email };
}

/** Verdict stocké par le job `radar-check` (forme du contrat `radarAssessmentSchema`). */
function assessment(verdict: Verdict) {
  const checks = ANALYSIS_CHECK_IDS.map((id) =>
    (RADAR_NOT_EVALUATED_CHECK_IDS as readonly string[]).includes(id)
      ? { id, status: 'unverified', unverifiedReason: 'not_in_radar', reasonCodes: [] }
      : { id, status: verdict === 'danger' && id === 'mint_authority' ? 'danger' : 'ok', unverifiedReason: null, reasonCodes: [] },
  );
  return {
    status: 'assessed',
    verdict,
    explanation: verdict === 'danger' ? 'L’autorité de mint est encore active : de nouveaux tokens peuvent être créés.' : 'Pool très récent : le recul manque pour juger.',
    checks,
    checksEvaluated: checks.filter((check) => check.status !== 'unverified').length,
    degraded: false,
    engineVersion: '1.0.0',
    assessedAt: new Date().toISOString(),
  };
}

interface Seeded {
  mint: string;
  minutesAgo: number;
  verdict: Verdict | null;
}

/** Lignes du radar de ce fichier (minutes depuis la découverte), du plus récent au plus ancien. */
const SEEDED: Seeded[] = [
  { mint: randomMint(), minutesAgo: 2, verdict: 'warn' },
  { mint: randomMint(), minutesAgo: 9, verdict: 'danger' },
  { mint: randomMint(), minutesAgo: 17, verdict: null },
  { mint: randomMint(), minutesAgo: 31, verdict: 'safe' },
];
/** Hors fenêtre (24 h par défaut) : jamais servi. */
const EXPIRED_MINT = randomMint();
/** Prix, volume et market cap glissés dans `facts` (réservé au banc) : jamais renvoyés par la route. */
const FACTS_WITH_PRICES = { priceUsd: 0.0042, volume24h: 123_456, marketCap: 9_999_999 };

async function seedRadar(): Promise<void> {
  for (const [index, row] of SEEDED.entries()) {
    await sql(
      `INSERT INTO "RadarEntry" ("mint", "discoveredAt", "discoverySource", "status", "pairAddress", "dexId", "poolCreatedAt", "liquidityUsd", "name", "symbol", "facts", "assessment", "engineVersion", "checkCount", "lastCheckedAt", "nextCheckAt", "updatedAt")
       VALUES ($1, now() - ($2 || ' minutes')::interval, $3, $4, $5, 'pumpswap', now() - ($2 || ' minutes')::interval, 18000, $6, $7, $8::jsonb, $9::jsonb, '1.0.0', 1, now(), now() + interval '6 hours', now())`,
      [
        row.mint,
        String(row.minutesAgo),
        index === 2 ? 'dexscreener_takeover' : 'dexscreener_profile',
        row.verdict ? 'CHECKED' : 'NEW',
        randomMint(),
        `Jeton e2e ${index + 1}`,
        `RDE${index + 1}`,
        JSON.stringify(FACTS_WITH_PRICES),
        row.verdict ? JSON.stringify(assessment(row.verdict)) : null,
      ],
    );
  }
  await sql(
    `INSERT INTO "RadarEntry" ("mint", "discoveredAt", "discoverySource", "status", "name", "symbol", "assessment", "updatedAt")
     VALUES ($1, now() - interval '30 hours', 'dexscreener_profile', 'CHECKED', 'Jeton e2e expiré', 'RDEX', $2::jsonb, now())`,
    [EXPIRED_MINT, JSON.stringify(assessment('warn'))],
  );
}

/** Clés de l'objet (récursif). */
function allKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((item) => allKeys(item, out));
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      out.push(key);
      allKeys(child, out);
    }
  }
  return out;
}

/** Toutes les pages (limite 2) : chaque page est conforme et triée, l'ensemble aussi (curseur stable). */
async function readAll(client: ApiClient, query = ''): Promise<RadarListResponse['items']> {
  const items: RadarListResponse['items'] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const params = new URLSearchParams(query);
    params.set('limit', '2');
    if (cursor) params.set('cursor', cursor);
    const res = await client.get<RadarListResponse>(`/radar?${params.toString()}`);
    expect(res.status).toBe(200);
    const parsed = radarListResponseSchema.safeParse(res.data);
    expect(parsed.success ? null : parsed.error.issues).toBeNull();
    items.push(...res.data.items);
    cursor = res.data.nextCursor;
    if (!cursor) return items;
  }
  throw new Error('Pagination du radar sans fin');
}

describe('Radar (e2e)', () => {
  beforeAll(seedRadar);

  afterAll(async () => {
    await sql(`DELETE FROM "RadarEntry" WHERE "mint" = ANY($1)`, [[...SEEDED.map((row) => row.mint), EXPIRED_MINT]]);
  });

  it('visiteur : GET radar/access 200 allowed false (sans donnée), GET radar 401', async () => {
    const anonymous = await new ApiClient().init();
    const access = await anonymous.get('/radar/access');
    expect(access.status).toBe(200);
    expect(access.headers['cache-control']).toBe('no-store');
    expect(radarAccessResponseSchema.safeParse(access.data).success).toBe(true);
    expect(access.data).toMatchObject({ enabled: true, allowed: false });
    expect(Object.keys(access.data).sort()).toEqual(['allowed', 'enabled', 'refreshMinutes', 'windowHours']);

    const list = await anonymous.get('/radar');
    expect(list.status).toBe(401);
    expect(list.data).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(list.data).not.toHaveProperty('items');
  });

  it.each([
    ['Gratuit', 'free'],
    ['essai Pro terminé', 'trial-ended'],
  ] as const)('%s : 403 RADAR_PLAN_REQUIRED sans aucune donnée, access allowed false', async (_label, plan) => {
    const { client } = await verifiedUser(`radar-${plan}`, plan);
    const access = await client.get('/radar/access');
    expect(access.status).toBe(200);
    expect(access.data).toMatchObject({ enabled: true, allowed: false });
    for (const path of ['/radar', '/radar?limit=50', '/radar?verdict=danger']) {
      const res = await client.get(path);
      expect(res.status).toBe(403);
      expect(res.data).toMatchObject({ code: 'RADAR_PLAN_REQUIRED' });
      const dump = JSON.stringify(res.data);
      expect(dump).not.toContain('items');
      for (const row of SEEDED) expect(dump).not.toContain(row.mint);
    }
  });

  it('e-mail non vérifié (même en Pro) : 403 RADAR_PLAN_REQUIRED, access allowed false', async () => {
    const { client, email } = await registered('radar-non-verifie');
    await sql(
      `UPDATE "User" SET "plan" = 'PRO', "trialStatus" = 'ACTIVE', "trialStartedAt" = now(), "trialEndsAt" = now() + interval '7 days' WHERE "email" = $1`,
      [email],
    );
    // La connexion par mot de passe est permise avant la confirmation de l'adresse ; le radar, non.
    expect((await client.post('/auth/login', { email, password: PASSWORD })).status).toBe(200);
    const access = await client.get('/radar/access');
    expect(access.status).toBe(200);
    expect(access.data).toMatchObject({ enabled: true, allowed: false });
    const res = await client.get('/radar');
    expect(res.status).toBe(403);
    expect(res.data).toMatchObject({ code: 'RADAR_PLAN_REQUIRED' });
    expect(JSON.stringify(res.data)).not.toContain('items');
  });

  it.each([
    ['Pro', 'pro'],
    ['essai Pro', 'trial'],
  ] as const)('%s : 200, contrat Zod, tri par date, curseur stable, hors fenêtre exclu, aucun prix ni volume', async (_label, plan) => {
    const { client } = await verifiedUser(`radar-${plan}`, plan);
    const access = await client.get('/radar/access');
    expect(access.status).toBe(200);
    expect(access.data).toMatchObject({ enabled: true, allowed: true });

    const first = await client.get<RadarListResponse>('/radar');
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('private, no-store');
    const parsed = radarListResponseSchema.safeParse(first.data);
    expect(parsed.success ? null : parsed.error.issues).toBeNull();
    expect(['ok', 'degraded']).toContain(first.data.meta.status);

    const all = await readAll(client);
    const mints = all.map((item) => item.mint);
    expect(new Set(mints).size).toBe(mints.length);
    // Ordre global : date de découverte décroissante, puis mint.
    for (let i = 1; i < all.length; i++) {
      const [prev, cur] = [all[i - 1], all[i]];
      expect(prev && cur && (prev.discoveredAt > cur.discoveredAt || (prev.discoveredAt === cur.discoveredAt && prev.mint < cur.mint))).toBe(true);
    }
    const ours = all.filter((item) => SEEDED.some((row) => row.mint === item.mint));
    expect(ours.map((item) => item.mint)).toEqual(SEEDED.map((row) => row.mint));
    expect(mints).not.toContain(EXPIRED_MINT);

    // Verdicts stockés, absence de verdict = « en attente » (jamais deviné), liens reconstruits.
    const [warn, danger, pending, safe] = ours;
    expect(warn?.assessment).toMatchObject({ status: 'assessed', verdict: 'warn' });
    expect(danger?.assessment).toMatchObject({ status: 'assessed', verdict: 'danger' });
    expect(pending?.assessment).toEqual({ status: 'pending', reason: 'awaiting_checks' });
    expect(safe?.assessment).toMatchObject({ status: 'assessed', verdict: 'safe' });
    expect(pending?.discoverySource).toBe('dexscreener_takeover');
    for (const item of ours) {
      expect(item.token.untrusted).toBe(true);
      expect(item.pool?.url ?? '').toMatch(/^https:\/\/dexscreener\.com\/solana\//);
      if (item.assessment.status === 'assessed') {
        expect(item.assessment.checks.find((check) => check.id === 'sell_simulation')).toMatchObject({ status: 'unverified', unverifiedReason: 'not_in_radar' });
      }
    }

    // Aucun prix, volume, market cap ni variation (le prix posé dans `facts` ne sort jamais).
    const keys = allKeys(first.data);
    expect(keys.filter((key) => FORBIDDEN_KEYS.test(key))).toEqual([]);
    expect(keys).not.toContain('facts');
    // Neutralité stricte : la liquidité USD reste en base (verdict, banc), jamais dans la réponse.
    expect(keys).not.toContain('liquidityUsd');
    const dump = JSON.stringify(first.data);
    for (const value of [...Object.values(FACTS_WITH_PRICES), 18000]) expect(dump).not.toContain(String(value));
    // Vocabulaire du radar (contrat) : aucun mot interdit dans les textes renvoyés.
    expect(findForbiddenRadarWords(ours.map((item) => (item.assessment.status === 'assessed' ? item.assessment.explanation : '')).join(' '))).toEqual([]);
  });

  it('filtre par verdict : uniquement le verdict demandé, « pending » = sans verdict', async () => {
    const { client } = await verifiedUser('radar-filtre', 'pro');
    const dangers = await readAll(client, 'verdict=danger');
    expect(dangers.every((item) => item.assessment.status === 'assessed' && item.assessment.verdict === 'danger')).toBe(true);
    expect(dangers.map((item) => item.mint)).toContain(SEEDED[1]?.mint);
    expect(dangers.map((item) => item.mint)).not.toContain(SEEDED[0]?.mint);
    const pendings = await readAll(client, 'verdict=pending');
    expect(pendings.every((item) => item.assessment.status === 'pending')).toBe(true);
    expect(pendings.map((item) => item.mint)).toContain(SEEDED[2]?.mint);
  });

  it('requête stricte : aucun paramètre de tri, curseur et limite validés (400)', async () => {
    const { client } = await verifiedUser('radar-requete', 'pro');
    for (const path of ['/radar?sort=price', '/radar?orderBy=volume', '/radar?verdict=top', '/radar?limit=500', '/radar?limit=0', '/radar?cursor=pas-un-curseur']) {
      const res = await client.get(path);
      expect({ path, status: res.status }).toEqual({ path, status: 400 });
      expect(res.data).toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    // Curseur bien formé (base64url de `date|mint`) mais mint invalide : refusé aussi.
    const forged = Buffer.from(`${new Date().toISOString()}|pas-un-mint`, 'utf8').toString('base64url');
    expect((await client.get(`/radar?cursor=${forged}`)).status).toBe(400);
  });
});
