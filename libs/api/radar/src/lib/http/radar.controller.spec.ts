import { HttpStatus, Injectable, type CanActivate, type ExecutionContext, type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AnalysisClock, MemoryKeyValueStore, RadarBreaker } from '@raijin/api-analysis';
import { AuthGuard, OptionalAuthGuard } from '@raijin/api-auth';
import { RadarAccessService, RadarEnabledGuard, RadarPlanGuard } from '@raijin/api-billing';
import { ApiCoreModule, ApiException, setupApp, testConfig } from '@raijin/api-core';
import { PrismaService } from '@raijin/api-prisma';
import { RADAR_ERROR_MESSAGES, radarAccessResponseSchema, radarListResponseSchema, type RadarListResponse } from '@raijin/shared-contracts';
import request from 'supertest';
import { fakeAssessedAssessment } from '../../testing/fake-radar-collector';
import { MemoryRadarDb } from '../../testing/memory-radar-db';
import { RADAR_CHECK_JOB } from '../jobs/radar-jobs.service';
import { decodeRadarCursor, encodeRadarCursor, RadarListService } from '../list/radar-list.service';
import { RadarController } from './radar.controller';
import { RADAR_PER_USER_PER_MINUTE, RadarThrottleGuard } from './radar-throttle.guard';

const NOW = new Date('2026-11-26T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (ms: number) => new Date(NOW.getTime() + ms);

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function mint(seed: number): string {
  let value = 0n;
  for (let index = 0; index < 32; index += 1) value = value * 256n + BigInt((seed * 31 + index * 7 + 1) % 256);
  let out = '';
  while (value > 0n) {
    out = ALPHABET[Number(value % 58n)] + out;
    value /= 58n;
  }
  return out;
}

const USERS = {
  pro: { id: '0195a0c4-0000-7000-8000-000000000001', plan: 'PRO', trialStatus: 'NONE', trialEndsAt: null, emailVerifiedAt: at(-30 * 24 * HOUR) },
  trial: { id: '0195a0c4-0000-7000-8000-000000000002', plan: 'FREE', trialStatus: 'ACTIVE', trialStartedAt: at(-24 * HOUR), trialEndsAt: at(6 * 24 * HOUR), emailVerifiedAt: at(-HOUR) },
  free: { id: '0195a0c4-0000-7000-8000-000000000003', plan: 'FREE', trialStatus: 'NONE', trialEndsAt: null, emailVerifiedAt: at(-HOUR) },
  unverified: { id: '0195a0c4-0000-7000-8000-000000000004', plan: 'PRO', trialStatus: 'NONE', trialEndsAt: null, emailVerifiedAt: null },
} as const;
type UserKey = keyof typeof USERS;

/** Session simulée : en-tête `x-test-user` (les vraies gardes sont testées dans `api-auth`). */
@Injectable()
class HeaderAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ headers: Record<string, string>; auth?: unknown }>();
    const user = USERS[req.headers['x-test-user'] as UserKey];
    if (!user) throw new ApiException('UNAUTHORIZED', HttpStatus.UNAUTHORIZED);
    req.auth = { userId: user.id, sessionId: 's', role: 'USER', accessTokenExpiresAt: at(HOUR) };
    return true;
  }
}

@Injectable()
class HeaderOptionalAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ headers: Record<string, string> }>();
    return req.headers['x-test-user'] ? new HeaderAuthGuard().canActivate(context) : true;
  }
}

class RadarTestDb extends MemoryRadarDb {
  failUsers = false;
  readonly user = {
    findUnique: async (args: { where: { id: string } }) => {
      if (this.failUsers) throw new Error('base indisponible');
      return Object.values(USERS).find((user) => user.id === args.where.id) ?? null;
    },
  };
}

async function createApp(env: Record<string, string> = {}) {
  const config = testConfig({ RADAR_ENABLED: '1', ...env });
  const db = new RadarTestDb();
  const breaker = new RadarBreaker(new MemoryKeyValueStore(() => NOW.getTime()), () => NOW.getTime());
  const clock = { now: () => NOW };
  const moduleRef = await Test.createTestingModule({
    imports: [ApiCoreModule.forRoot(config)],
    controllers: [RadarController],
    providers: [
      { provide: PrismaService, useValue: db },
      { provide: AnalysisClock, useValue: clock },
      { provide: RadarBreaker, useValue: breaker },
      { provide: RadarAccessService, useFactory: () => new RadarAccessService(db as unknown as PrismaService, clock as never, config) },
      RadarEnabledGuard,
      RadarPlanGuard,
      RadarThrottleGuard,
      RadarListService,
    ],
  })
    .overrideGuard(AuthGuard)
    .useClass(HeaderAuthGuard)
    .overrideGuard(OptionalAuthGuard)
    .useClass(HeaderOptionalAuthGuard)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: false });
  setupApp(app, config);
  await app.init();
  return { app, db, breaker };
}

/** Entrées : 4 contrôlées (Sain, Prudence, Danger, Prudence), 1 en attente, 1 jamais contrôlée, 1 hors fenêtre, 1 expirée. */
function seed(db: MemoryRadarDb): string[] {
  const rows: Array<[number, string, unknown, number]> = [
    [1, 'CHECKED', fakeAssessedAssessment('safe'), -1 * MINUTE],
    [2, 'CHECKED', fakeAssessedAssessment('warn'), -2 * MINUTE],
    [3, 'CHECKED', fakeAssessedAssessment('danger'), -3 * MINUTE],
    [4, 'PENDING', { status: 'pending', reason: 'source_unavailable' }, -4 * MINUTE],
    [5, 'NEW', null, -5 * MINUTE],
    [6, 'CHECKED', fakeAssessedAssessment('warn'), -6 * MINUTE],
    [7, 'CHECKED', fakeAssessedAssessment('safe'), -25 * HOUR],
    [8, 'EXPIRED', fakeAssessedAssessment('safe'), -2 * HOUR],
  ];
  for (const [seedValue, status, assessment, offset] of rows) {
    db.addEntry({
      mint: mint(seedValue),
      status,
      assessment,
      discoveredAt: at(offset),
      pairAddress: mint(100 + seedValue),
      dexId: 'pumpswap',
      poolCreatedAt: at(offset - MINUTE),
      liquidityUsd: 12_000,
      name: `Jeton ${seedValue}`,
      symbol: `J${seedValue}`,
      facts: { secret: 'faits bruts réservés au banc' },
    });
  }
  return [1, 2, 3, 4, 5, 6].map(mint);
}

function get(app: INestApplication, path: string, user?: UserKey) {
  const req = request(app.getHttpServer()).get(`/api/v1${path}`);
  return user ? req.set('x-test-user', user) : req;
}

describe('GET /api/v1/radar', () => {
  let app: INestApplication;
  let db: RadarTestDb;
  let breaker: RadarBreaker;
  let visible: string[];

  beforeAll(async () => {
    ({ app, db, breaker } = await createApp());
    visible = seed(db);
    db.runs.push({ id: 'r1', job: RADAR_CHECK_JOB, status: 'SUCCESS', startedAt: at(-2 * MINUTE), finishedAt: at(-2 * MINUTE) });
    db.runs.push({ id: 'r0', job: RADAR_CHECK_JOB, status: 'FAILED', startedAt: at(-MINUTE), finishedAt: at(-MINUTE) });
  });
  afterAll(() => app.close());

  it('anonyme : 401 UNAUTHORIZED sans donnée', async () => {
    const res = await get(app, '/radar').expect(401);
    expect(res.body).toEqual({ code: 'UNAUTHORIZED', message: expect.any(String) });
  });

  it('Gratuit : 403 RADAR_PLAN_REQUIRED (message neutre du contrat, aucune donnée)', async () => {
    const res = await get(app, '/radar', 'free').expect(403);
    expect(res.body).toEqual({ code: 'RADAR_PLAN_REQUIRED', message: RADAR_ERROR_MESSAGES.RADAR_PLAN_REQUIRED });
  });

  it('e-mail non vérifié (même Pro) : 403 RADAR_PLAN_REQUIRED, comme le scan de wallet', async () => {
    await get(app, '/radar', 'unverified').expect(403);
  });

  it('Pro : 200 conforme au contrat, fenêtre 24 h, tri par date décroissante, aucune donnée de prix ni de volume, aucun fait brut', async () => {
    const res = await get(app, '/radar', 'pro').expect(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const body = radarListResponseSchema.parse(res.body) as RadarListResponse;
    expect(body.items.map((item) => item.mint)).toEqual(visible);
    expect(body.nextCursor).toBeNull();
    expect(body.items[0]).toMatchObject({
      token: { name: 'Jeton 1', symbol: 'J1', untrusted: true },
      discoverySource: 'dexscreener_profile',
      pool: { dexId: 'pumpswap', url: `https://dexscreener.com/solana/${mint(101)}` },
      assessment: { status: 'assessed', verdict: 'safe' },
    });
    expect(body.items[4]?.assessment).toEqual({ status: 'pending', reason: 'awaiting_checks' });
    const text = JSON.stringify(res.body).toLowerCase();
    expect(body.items[0]?.pool).not.toHaveProperty('liquidityUsd');
    for (const word of ['price', 'prix', 'volume', 'marketcap', 'fdv', 'change', 'faits bruts', 'liquidityusd', 'usd']) expect(text).not.toContain(word);
    expect(body.meta).toEqual({
      status: 'ok',
      refreshedAt: at(-2 * MINUTE).toISOString(),
      nextRefreshAt: at(3 * MINUTE).toISOString(),
      windowHours: 24,
      refreshMinutes: 5,
      sources: [
        { id: 'dexscreener', state: 'ok' },
        { id: 'rugcheck', state: 'ok' },
      ],
    });
  });

  it('essai Pro actif : 200', async () => {
    const res = await get(app, '/radar', 'trial').expect(200);
    expect(res.body.items).toHaveLength(6);
  });

  it('pagination par curseur : pages disjointes et complètes, dernière page sans curseur', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await get(app, `/radar?limit=4${cursor ? `&cursor=${cursor}` : ''}`, 'pro').expect(200);
      const body = radarListResponseSchema.parse(res.body);
      seen.push(...body.items.map((item) => item.mint));
      cursor = body.nextCursor;
      pages += 1;
    } while (cursor && pages < 5);
    expect(pages).toBe(2);
    expect(seen).toEqual(visible);
  });

  it('curseur : départage par mint à date égale ; curseur invalide → 400 VALIDATION_ERROR', async () => {
    const position = { discoveredAt: at(-MINUTE), mint: mint(1) };
    expect(decodeRadarCursor(encodeRadarCursor(position))).toEqual(position);
    expect(decodeRadarCursor(Buffer.from(`${NOW.toISOString()}|pas-un-mint`).toString('base64url'))).toBeNull();
    expect(decodeRadarCursor(Buffer.from('2026-13-45|x|y').toString('base64url'))).toBeNull();
    const res = await get(app, `/radar?cursor=${Buffer.from('nimporte|quoi').toString('base64url')}`, 'pro').expect(400);
    expect(res.body).toEqual({ code: 'VALIDATION_ERROR', message: 'Curseur invalide.' });
  });

  it('filtre par verdict (danger, pending) ; aucun paramètre de tri ni paramètre inconnu accepté', async () => {
    const danger = radarListResponseSchema.parse((await get(app, '/radar?verdict=danger', 'pro').expect(200)).body);
    expect(danger.items.map((item) => item.mint)).toEqual([mint(3)]);
    const warn = radarListResponseSchema.parse((await get(app, '/radar?verdict=warn', 'pro').expect(200)).body);
    expect(warn.items.map((item) => item.mint)).toEqual([mint(2), mint(6)]);
    const pending = radarListResponseSchema.parse((await get(app, '/radar?verdict=pending', 'pro').expect(200)).body);
    expect(pending.items.map((item) => item.mint)).toEqual([mint(4), mint(5)]);
    for (const query of ['sort=liquidity', 'order=asc', 'verdict=top', 'limit=500', 'limit=0', 'verdict=safe&verdict=warn']) {
      const res = await get(app, `/radar?${query}`, 'pro').expect(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    }
    // Gratuit avec des paramètres invalides : 403 d'abord (droits avant schéma), aucune information.
    await get(app, '/radar?sort=liquidity', 'free').expect(403);
  });

  it('source en difficulté : meta.status degraded et état par source, liste toujours servie (jamais de 5xx)', async () => {
    await breaker.record('rugcheck', { outcome: 'error', errorKind: 'rate_limited' });
    await breaker.record('dexscreener', { outcome: 'error', errorKind: 'timeout' });
    const body = radarListResponseSchema.parse((await get(app, '/radar', 'pro').expect(200)).body);
    expect(body.items).toHaveLength(6);
    expect(body.meta.status).toBe('degraded');
    expect(body.meta.sources).toEqual([
      { id: 'dexscreener', state: 'degraded' },
      { id: 'rugcheck', state: 'down' },
    ]);
  });
});

describe('GET /api/v1/radar : pause et fraîcheur', () => {
  it('radar coupé (RADAR_ENABLED=0, décision D3) : 404 RADAR_DISABLED avant la session et le plan, aucune donnée', async () => {
    const { app, db } = await createApp({ RADAR_ENABLED: '0' });
    try {
      seed(db);
      db.runs.push({ id: 'r1', job: RADAR_CHECK_JOB, status: 'SUCCESS', startedAt: at(-MINUTE), finishedAt: at(-MINUTE) });
      const findUnique = jest.spyOn(db.user, 'findUnique');
      for (const user of [undefined, 'free', 'unverified', 'pro', 'trial'] as const) {
        const res = await get(app, '/radar', user).expect(404);
        expect(res.body).toEqual({ code: 'RADAR_DISABLED', message: RADAR_ERROR_MESSAGES.RADAR_DISABLED });
        expect(JSON.stringify(res.body)).not.toContain(mint(1));
      }
      // Requête invalide : toujours 404 (le drapeau passe avant la validation).
      await get(app, '/radar?sort=liquidity', 'pro').expect(404);
      expect(findUnique).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('RadarAccessService.requireAccess : radar coupé → RADAR_DISABLED même pour un Pro (défense en profondeur)', async () => {
    const db = new RadarTestDb();
    const service = new RadarAccessService(db as unknown as PrismaService, { now: () => NOW } as never, testConfig({ RADAR_ENABLED: '0' }));
    expect(service.enabled).toBe(false);
    await expect(service.requireAccess(USERS.pro.id)).rejects.toMatchObject({ code: 'RADAR_DISABLED' });
    await expect(service.requireAccess(USERS.pro.id).catch((error: ApiException) => error.getStatus())).resolves.toBe(HttpStatus.NOT_FOUND);
    await expect(service.isAllowed(USERS.pro.id)).resolves.toBe(false);
  });

  it('jamais rafraîchi ou dernier succès > 30 min : degraded ; liste vide valide', async () => {
    const { app, db } = await createApp();
    try {
      const never = radarListResponseSchema.parse((await get(app, '/radar', 'pro').expect(200)).body);
      expect(never).toMatchObject({ items: [], nextCursor: null, meta: { status: 'degraded', refreshedAt: null, nextRefreshAt: null } });
      db.runs.push({ id: 'r1', job: RADAR_CHECK_JOB, status: 'SUCCESS', startedAt: at(-40 * MINUTE), finishedAt: at(-40 * MINUTE) });
      const stale = radarListResponseSchema.parse((await get(app, '/radar', 'pro').expect(200)).body);
      expect(stale.meta.status).toBe('degraded');
      // Prochain rafraîchissement jamais dans le passé : au plus tôt la prochaine passe (RADAR_CHECK_SECONDS).
      expect(stale.meta.nextRefreshAt).toBe(at(MINUTE).toISOString());
    } finally {
      await app.close();
    }
  });

  it('ligne hors contrat (source inconnue, verdict corrompu) : écartée ou ramenée à « en attente », jamais de 500', async () => {
    const { app, db } = await createApp();
    try {
      db.addEntry({ mint: mint(1), discoveredAt: at(-MINUTE), discoverySource: 'boost_payant', status: 'CHECKED', assessment: fakeAssessedAssessment() });
      db.addEntry({ mint: mint(2), discoveredAt: at(-2 * MINUTE), status: 'PENDING', assessment: { status: 'assessed', verdict: 'moon' } });
      db.addEntry({ mint: mint(3), discoveredAt: at(-3 * MINUTE), status: 'CHECKED', name: 'x'.repeat(5_000), assessment: fakeAssessedAssessment() });
      db.addEntry({ mint: mint(4), discoveredAt: at(-4 * MINUTE), status: 'CHECKED', name: '<script>x</script>'.repeat(10), assessment: fakeAssessedAssessment() });
      const body = radarListResponseSchema.parse((await get(app, '/radar', 'pro').expect(200)).body);
      expect(body.items.map((item) => item.mint)).toEqual([mint(2), mint(4)]);
      expect((body.items[1]?.token.name ?? '').length).toBeLessThanOrEqual(64);
      expect(body.items[0]?.assessment).toEqual({ status: 'pending', reason: 'source_unavailable' });
      expect(body.items[0]?.pool).toBeNull();
    } finally {
      await app.close();
    }
  });
});

describe('GET /api/v1/radar/access', () => {
  let app: INestApplication;
  let db: RadarTestDb;
  beforeAll(async () => ({ app, db } = await createApp()));
  afterAll(() => app.close());

  it('anonyme, Gratuit, e-mail non vérifié : allowed false (200, jamais 403) ; Pro et essai : true', async () => {
    const expected: Array<[UserKey | undefined, boolean]> = [
      [undefined, false],
      ['free', false],
      ['unverified', false],
      ['pro', true],
      ['trial', true],
    ];
    for (const [user, allowed] of expected) {
      const res = await get(app, '/radar/access', user).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(radarAccessResponseSchema.parse(res.body)).toEqual({ enabled: true, allowed, windowHours: 24, refreshMinutes: 5 });
    }
  });

  it('base indisponible : allowed false plutôt qu’une erreur', async () => {
    db.failUsers = true;
    try {
      expect((await get(app, '/radar/access', 'pro').expect(200)).body.allowed).toBe(false);
    } finally {
      db.failUsers = false;
    }
  });
});

describe('GET /api/v1/radar/access : radar coupé (décision D3)', () => {
  it('enabled false et allowed false pour tous, Pro compris, sans lecture en base', async () => {
    const { app, db } = await createApp({ RADAR_ENABLED: '0' });
    try {
      const findUnique = jest.spyOn(db.user, 'findUnique');
      for (const user of [undefined, 'free', 'pro', 'trial'] as const) {
        const res = await get(app, '/radar/access', user).expect(200);
        expect(radarAccessResponseSchema.parse(res.body)).toEqual({ enabled: false, allowed: false, windowHours: 24, refreshMinutes: 5 });
      }
      expect(findUnique).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});

describe('RadarThrottleGuard', () => {
  it(`${RADAR_PER_USER_PER_MINUTE} consultations par minute et par utilisateur, puis 429 RATE_LIMITED ; sans session 401`, async () => {
    const hits = new Map<string, number>();
    const storage = { increment: jest.fn(async (key: string) => ({ totalHits: (hits.set(key, (hits.get(key) ?? 0) + 1), hits.get(key) ?? 0) })) };
    const guard = new RadarThrottleGuard(storage as never);
    const context = (userId?: string) => ({ switchToHttp: () => ({ getRequest: () => (userId ? { auth: { userId } } : {}) }) }) as never;
    for (let index = 0; index < RADAR_PER_USER_PER_MINUTE; index += 1) await expect(guard.canActivate(context('u1'))).resolves.toBe(true);
    await expect(guard.canActivate(context('u1'))).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(guard.canActivate(context('u2'))).resolves.toBe(true);
    await expect(guard.canActivate(context())).rejects.toMatchObject({ code: 'AUTH_SESSION_EXPIRED' });
    expect(storage.increment.mock.calls[0]?.[0]).toBe('radar:u:u1');
  });
});
