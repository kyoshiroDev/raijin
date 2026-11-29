import { AUTH_EMAIL_LINK_PATHS, billingPlansResponseSchema, RADAR_ERROR_MESSAGES, radarAccessResponseSchema } from '@raijin/shared-contracts';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { Client as PgClient } from 'pg';
import { startApi, stopApi } from '../support/api-server';
import { ApiClient, tokenFrom, uniqueFreeEmail, waitForMail } from '../support/client';

/**
 * Radar coupé (décision D3, docs/RADAR.md §2) contre une **seconde instance** de l'API réelle lancée avec
 * `RADAR_ENABLED=0` (même Postgres, Redis et Mailpit que le banc). Jobs coupés sur cette instance (`JOBS_ENABLED=0`) :
 * elle ne consomme aucun job des autres specs. Attendu : `GET radar` 404 `RADAR_DISABLED` pour tous (Pro compris),
 * `GET radar/access` `enabled: false`, et aucun droit `radar` dans `GET billing/plans` ni `GET billing/subscription`.
 */
const HOST = process.env['HOST'] ?? 'localhost';
const PORT = (process.env['API_PORT'] ? Number(process.env['API_PORT']) : 3200) + 17;
const BASE_URL = `http://${HOST}:${PORT}`;
const PASSWORD = 'une phrase de passe e2e solide';
const DATABASE_URL = process.env['DATABASE_URL'] ?? 'postgresql://raijin:changeme-factice@localhost:5433/raijin?schema=public';

function randomIp(): string {
  const b = randomBytes(3);
  return `10.${b[0]}.${b[1]}.${b[2]}`;
}

async function sql(query: string, params: unknown[]): Promise<void> {
  const pg = new PgClient({ connectionString: DATABASE_URL });
  await pg.connect();
  try {
    await pg.query(query, params);
  } finally {
    await pg.end();
  }
}

/** Compte Pro (abonnement posé en base), e-mail vérifié, sur l'instance radar coupé. */
async function proUser(): Promise<ApiClient> {
  const email = uniqueFreeEmail('radar-off-pro');
  const client = new ApiClient(BASE_URL);
  client.headers['X-Forwarded-For'] = randomIp();
  await client.init();
  expect((await client.post('/auth/register', { email, password: PASSWORD, acceptTerms: true })).status).toBe(202);
  const text = await waitForMail(email, 'Confirme ton adresse');
  expect((await client.post('/auth/verify-email', { token: tokenFrom(text, AUTH_EMAIL_LINK_PATHS.verifyEmail) })).status).toBe(200);
  await sql(`UPDATE "User" SET "plan" = 'PRO' WHERE "email" = $1`, [email]);
  return client;
}

describe('Radar coupé (e2e, RADAR_ENABLED=0)', () => {
  let api: ChildProcess | undefined;

  beforeAll(async () => {
    api = await startApi(
      join(__dirname, '..', '..', '..', '..'),
      PORT,
      HOST,
      { RADAR_ENABLED: '0', JOBS_ENABLED: '0', JOBS_TEST_TRIGGER: '0' },
      'api-radar-disabled.log',
    );
  }, 90_000);

  afterAll(() => stopApi(api), 20_000);

  it('visiteur : GET radar 404 RADAR_DISABLED (avant la session), radar/access enabled false', async () => {
    const anonymous = new ApiClient(BASE_URL);
    anonymous.headers['X-Forwarded-For'] = randomIp();
    await anonymous.init();
    const list = await anonymous.get('/radar');
    expect(list.status).toBe(404);
    expect(list.data).toEqual({ code: 'RADAR_DISABLED', message: RADAR_ERROR_MESSAGES.RADAR_DISABLED });
    const access = await anonymous.get('/radar/access');
    expect(access.status).toBe(200);
    expect(radarAccessResponseSchema.parse(access.data)).toMatchObject({ enabled: false, allowed: false });
  });

  it('Pro vérifié : 404 RADAR_DISABLED (jamais « fait partie du plan Pro »), aucune donnée', async () => {
    const pro = await proUser();
    const list = await pro.get('/radar');
    expect(list.status).toBe(404);
    expect(list.data).toEqual({ code: 'RADAR_DISABLED', message: RADAR_ERROR_MESSAGES.RADAR_DISABLED });
    expect(JSON.stringify(list.data)).not.toMatch(/items|meta|RADAR_PLAN_REQUIRED/);
    expect(radarAccessResponseSchema.parse((await pro.get('/radar/access')).data)).toMatchObject({ enabled: false, allowed: false });
    const account = await pro.get<{ entitlements: { radar: boolean } }>('/billing/subscription');
    expect(account.status).toBe(200);
    expect(account.data.entitlements.radar).toBe(false);
  });

  it('GET billing/plans : aucun plan ne porte le radar, le reste des droits est inchangé', async () => {
    const res = await new ApiClient(BASE_URL).get('/billing/plans');
    expect(res.status).toBe(200);
    const plans = billingPlansResponseSchema.parse(res.data);
    expect([plans.free.entitlements.radar, plans.pro.entitlements.radar, plans.trial.entitlements.radar]).toEqual([false, false, false]);
    expect(plans.pro.entitlements.pushAlerts).toBe(true);
    // Instance principale du banc (radar ouvert en développement) : le Pro garde le radar.
    const open = billingPlansResponseSchema.parse((await new ApiClient().get('/billing/plans')).data);
    expect(open.pro.entitlements.radar).toBe(true);
  });
});
