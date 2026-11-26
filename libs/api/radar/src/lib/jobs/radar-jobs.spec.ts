import { MemoryKeyValueStore } from '@raijin/api-analysis';
import { JobRegistry, JobRunService } from '@raijin/api-alerts';
import { testConfig } from '@raijin/api-core';
import type { PrismaService } from '@raijin/api-prisma';
import { fakeAssessedAssessment, fakeCheckResult, FakeRadarCollector } from '../../testing/fake-radar-collector';
import { MemoryRadarDb } from '../../testing/memory-radar-db';
import { RADAR_CHECK_LOCK_KEY, RADAR_DISCOVER_LOCK_KEY, RadarJobsService } from './radar-jobs.service';
import { nextCheckAt, RADAR_RETRY_MS, sanitizeCheck, validCandidates } from './radar-schedule';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = new Date('2026-11-26T12:00:00.000Z');
const at = (ms: number) => new Date(NOW.getTime() + ms);

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** Adresse base58 valide (32 octets) dérivée de `seed`. */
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

function setup(env: Record<string, string> = {}) {
  const db = new MemoryRadarDb();
  const collector = new FakeRadarCollector();
  const registry = new JobRegistry();
  const store = new MemoryKeyValueStore();
  const config = testConfig({ RADAR_ENABLED: '1', ...env });
  const service = new RadarJobsService(db as unknown as PrismaService, collector, registry, new JobRunService(db as unknown as PrismaService), store, config);
  service.onModuleInit();
  return { db, collector, registry, store, service, config };
}

describe('déclaration des jobs', () => {
  it('radar-discover et radar-check sur la file radar (période fixe), radar-purge sur maintenance (PURGE_CRON)', () => {
    const { registry } = setup();
    expect(registry.get('radar-discover')).toMatchObject({ queue: 'radar', scheduler: { everyMs: 120_000 }, manualRun: true });
    expect(registry.get('radar-check')).toMatchObject({ queue: 'radar', scheduler: { everyMs: 60_000 }, manualRun: true });
    expect(registry.get('radar-purge')).toMatchObject({ queue: 'maintenance', scheduler: { pattern: '30 3 * * *', tz: 'UTC' } });
  });

  it('coupe-circuit RADAR_ENABLED=0 : jobs non planifiés et sans effet (aucun appel au collecteur), purge maintenue', async () => {
    const { registry, service, collector, db } = setup({ RADAR_ENABLED: '0' });
    expect(registry.get('radar-discover')?.scheduler).toBeUndefined();
    expect(registry.get('radar-check')?.scheduler).toBeUndefined();
    expect(registry.get('radar-purge')?.scheduler).toBeDefined();
    collector.candidates = [{ mint: mint(1), source: 'dexscreener_profile' }];
    db.addEntry({ mint: mint(2), discoveredAt: NOW, nextCheckAt: NOW });
    expect(await service.discover(NOW)).toEqual({ disabled: true });
    expect(await service.check(NOW)).toEqual({ disabled: true });
    expect(collector.discoverCalls).toHaveLength(0);
    expect(collector.checkCalls).toHaveLength(0);
  });

  it('désactivé par défaut en test', () => {
    const registry = new JobRegistry();
    const db = new MemoryRadarDb();
    new RadarJobsService(db as unknown as PrismaService, new FakeRadarCollector(), registry, new JobRunService(db as unknown as PrismaService), new MemoryKeyValueStore(), testConfig()).onModuleInit();
    expect(registry.get('radar-check')?.scheduler).toBeUndefined();
  });

  it('`now` des données accepté seulement avec JOBS_TEST_TRIGGER=1 (jamais depuis BullMQ en conditions réelles)', async () => {
    const simulated = '2026-11-20T00:00:00.000Z';
    const withTrigger = setup({ JOBS_TEST_TRIGGER: '1' });
    withTrigger.collector.candidates = [{ mint: mint(1), source: 'dexscreener_profile' }];
    await withTrigger.registry.get('radar-discover')?.handler({ now: simulated });
    expect((withTrigger.db.entry(mint(1))?.['discoveredAt'] as Date).toISOString()).toBe(simulated);

    const without = setup();
    without.collector.candidates = [{ mint: mint(1), source: 'dexscreener_profile' }];
    await without.registry.get('radar-discover')?.handler({ now: simulated });
    expect((without.db.entry(mint(1))?.['discoveredAt'] as Date).toISOString()).not.toBe(simulated);
    // Données inattendues : ignorées (heure réelle), jamais d'exception.
    await expect(without.registry.get('radar-check')?.handler({ evil: true })).resolves.toBeDefined();
  });
});

describe('radar-discover', () => {
  it('insère les nouveaux mints (NEW, dus tout de suite), ignore les connus, les invalides et les doublons ; JobRun journalisé', async () => {
    const { service, collector, db } = setup();
    db.addEntry({ mint: mint(9), discoveredAt: at(-3 * HOUR) });
    collector.candidates = [
      { mint: mint(1), source: 'dexscreener_profile' },
      { mint: mint(1), source: 'dexscreener_takeover' },
      { mint: mint(2), source: 'dexscreener_takeover' },
      { mint: mint(9), source: 'dexscreener_profile' },
      { mint: 'pas-une-adresse', source: 'dexscreener_profile' },
      { mint: mint(3), source: 'dexscreener_boost' as never },
    ];
    collector.discoverFailures = [{ source: 'dexscreener', code: 'RATE_LIMITED' }];
    const result = await service.discover(NOW);
    expect(result).toEqual({ candidates: 3, discovered: 2, known: 1, skipped: 0, invalid: 2, errors: { 'dexscreener:RATE_LIMITED': 1 } });
    expect(db.entry(mint(1))).toMatchObject({ status: 'NEW', discoverySource: 'dexscreener_profile', discoveredAt: NOW, nextCheckAt: NOW, checkCount: 0 });
    expect(db.entry(mint(2))).toMatchObject({ discoverySource: 'dexscreener_takeover' });
    // Dates de découverte distinctes (1 ms par rang, le premier candidat étant le plus récent) : aucun ex æquo.
    expect((db.entry(mint(2))?.['discoveredAt'] as Date).getTime()).toBe(NOW.getTime() - 1);
    expect(db.runs).toEqual([expect.objectContaining({ job: 'radar-discover', status: 'SUCCESS', details: result })]);
  });

  it('plafond RADAR_MAX_NEW_PER_HOUR sur une heure glissante : le surplus est ignoré et compté', async () => {
    const { service, collector, db } = setup({ RADAR_MAX_NEW_PER_HOUR: '3' });
    db.addEntry({ mint: mint(50), discoveredAt: at(-30 * MINUTE) });
    db.addEntry({ mint: mint(51), discoveredAt: at(-2 * HOUR) });
    collector.candidates = [1, 2, 3, 4].map((seed) => ({ mint: mint(seed), source: 'dexscreener_profile' as const }));
    expect(await service.discover(NOW)).toMatchObject({ discovered: 2, skipped: 2 });
    expect(db.entry(mint(3))).toBeUndefined();
    expect(await service.discover(at(10 * MINUTE))).toMatchObject({ discovered: 0, skipped: 2 });
    expect(await service.discover(at(31 * MINUTE))).toMatchObject({ discovered: 1, skipped: 1 });
  });

  it('aucun candidat valide : aucune écriture ; panne générale du collecteur : JobRun FAILED avec le code seul', async () => {
    const { service, collector, db } = setup();
    expect(await service.discover(NOW)).toMatchObject({ discovered: 0, candidates: 0 });
    collector.failNext = Object.assign(new Error('boom https://secret.example'), { code: 'UPSTREAM_TIMEOUT' });
    await expect(service.discover(NOW)).rejects.toThrow();
    const failedRun = db.runs.at(-1);
    expect(failedRun).toMatchObject({ job: 'radar-discover', status: 'FAILED' });
    expect(String(failedRun?.['error'])).not.toContain('secret');
    expect(db.entries).toHaveLength(0);
  });

  it('verrou anti-chevauchement : une passe en cours (verrou pris) → { locked: true }, rien n’est appelé', async () => {
    const { service, collector, store } = setup();
    await store.set(RADAR_DISCOVER_LOCK_KEY, 'autre-instance', 60_000);
    collector.candidates = [{ mint: mint(1), source: 'dexscreener_profile' }];
    expect(await service.discover(NOW)).toEqual({ locked: true });
    expect(collector.discoverCalls).toHaveLength(0);
    await store.set(RADAR_CHECK_LOCK_KEY, 'autre-instance', 60_000);
    expect(await service.check(NOW)).toEqual({ locked: true });
    expect(collector.checkCalls).toHaveLength(0);
  });

  it('le verrou est libéré après la passe, même en échec', async () => {
    const { service, collector, store } = setup();
    collector.failNext = new Error('x');
    await expect(service.discover(NOW)).rejects.toThrow();
    expect(await store.get(RADAR_DISCOVER_LOCK_KEY)).toBeNull();
    await service.discover(NOW);
    expect(await store.get(RADAR_DISCOVER_LOCK_KEY)).toBeNull();
  });
});

describe('radar-check', () => {
  it('contrôle différé (plafond, file des analyses, coupe-circuit) : aucun contrôle consommé, statut inchangé, toujours dû', async () => {
    const { service, collector, db } = setup();
    db.addEntry({ mint: mint(1), discoveredAt: at(-MINUTE), nextCheckAt: at(-MINUTE) });
    db.addEntry({ mint: mint(2), discoveredAt: at(-2 * HOUR), status: 'CHECKED', checkCount: 1, nextCheckAt: at(-HOUR), assessment: fakeAssessedAssessment('safe') });
    collector.checkFailures = [{ source: 'rugcheck', code: 'BREAKER_OPEN' }];
    collector.checkResult = (address) =>
      fakeCheckResult(address, { deferred: true, facts: null, engineVersion: null, assessment: { status: 'pending', reason: 'budget' }, pool: { pairAddress: mint(77), dexId: 'raydium', createdAt: null, liquidityUsd: null } });
    expect(await service.check(NOW)).toMatchObject({ due: 2, assessed: 0, pending: 0, failed: 0, deferred: 2, errors: { 'rugcheck:BREAKER_OPEN': 1 } });
    expect(db.entry(mint(1))).toMatchObject({ status: 'NEW', checkCount: 0, nextCheckAt: at(-MINUTE), lastErrorCode: 'RADAR_DEFERRED', pairAddress: mint(77), dexId: 'raydium', assessment: null });
    expect(db.entry(mint(2))).toMatchObject({ status: 'CHECKED', checkCount: 1, assessment: { verdict: 'safe' }, liquidityUsd: null });
    collector.checkResult = (address) => fakeCheckResult(address);
    expect(await service.check(NOW)).toMatchObject({ due: 2, assessed: 2, deferred: 0 });
    expect(db.entry(mint(1))).toMatchObject({ status: 'CHECKED', checkCount: 1 });
  });

  it('contrôle au plus RADAR_CHECKS_PER_TICK entrées : jamais contrôlées d’abord, puis les plus anciennes', async () => {
    const { service, collector, db } = setup({ RADAR_CHECKS_PER_TICK: '2' });
    db.addEntry({ mint: mint(1), discoveredAt: at(-2 * HOUR), status: 'CHECKED', checkCount: 1, nextCheckAt: at(-HOUR) });
    db.addEntry({ mint: mint(2), discoveredAt: at(-MINUTE), nextCheckAt: at(-MINUTE) });
    db.addEntry({ mint: mint(3), discoveredAt: at(-5 * MINUTE), nextCheckAt: at(-5 * MINUTE) });
    db.addEntry({ mint: mint(4), discoveredAt: at(-MINUTE), nextCheckAt: at(5 * MINUTE) });
    await service.check(NOW);
    expect(collector.checkCalls).toEqual([[mint(3), mint(2)]]);
  });

  it('verdict obtenu : CHECKED, colonnes écrites (textes revalidés), recontrôle à +60 min puis +360 min, puis plus rien', async () => {
    const { service, collector, db } = setup();
    db.addEntry({ mint: mint(1), discoveredAt: NOW, nextCheckAt: NOW });
    collector.checkResult = (address) =>
      fakeCheckResult(address, { token: { name: '  Jeton\u0000\u202E  ', symbol: 'TEST' }, pool: { pairAddress: mint(77), dexId: 'raydium', createdAt: at(-HOUR), liquidityUsd: 4_200 } });
    expect(await service.check(NOW)).toMatchObject({ due: 1, assessed: 1, pending: 0, failed: 0 });
    const row = db.entry(mint(1));
    expect(row).toMatchObject({ status: 'CHECKED', checkCount: 1, lastCheckedAt: NOW, nextCheckAt: at(60 * MINUTE), lastErrorCode: null, engineVersion: '1.0.0' });
    expect(row).toMatchObject({ pairAddress: mint(77), dexId: 'raydium', liquidityUsd: 4_200, poolCreatedAt: at(-HOUR), symbol: 'TEST', facts: { mint: mint(1) } });
    expect(String(row?.['name'])).not.toContain(String.fromCharCode(0));
    expect(String(row?.['name'])).not.toContain(String.fromCharCode(0x202e));
    expect(row?.['assessment']).toMatchObject({ status: 'assessed', verdict: 'warn' });

    expect(await service.check(at(30 * MINUTE))).toMatchObject({ due: 0 });
    await service.check(at(60 * MINUTE));
    expect(db.entry(mint(1))).toMatchObject({ checkCount: 2, nextCheckAt: at(360 * MINUTE) });
    await service.check(at(360 * MINUTE));
    expect(db.entry(mint(1))).toMatchObject({ checkCount: 3, nextCheckAt: null });
    expect(await service.check(at(400 * MINUTE))).toMatchObject({ due: 0 });
    expect(collector.checkCalls).toHaveLength(3);
  });

  it('pas de verdict (source indisponible) : PENDING, nouvel essai dans 10 min, 3 tentatives au plus', async () => {
    const { service, collector, db } = setup();
    db.addEntry({ mint: mint(1), discoveredAt: NOW, nextCheckAt: NOW });
    collector.checkResult = (address) => fakeCheckResult(address, { assessment: { status: 'pending', reason: 'source_unavailable' } });
    collector.checkFailures = [{ source: 'rugcheck', code: 'BREAKER_OPEN' }];
    expect(await service.check(NOW)).toMatchObject({ pending: 1, errors: { 'rugcheck:BREAKER_OPEN': 1 } });
    expect(db.entry(mint(1))).toMatchObject({ status: 'PENDING', checkCount: 1, nextCheckAt: at(RADAR_RETRY_MS), lastErrorCode: 'RADAR_NO_VERDICT', assessment: { status: 'pending' } });
    await service.check(at(RADAR_RETRY_MS));
    await service.check(at(2 * RADAR_RETRY_MS));
    expect(db.entry(mint(1))).toMatchObject({ checkCount: 3, nextCheckAt: null });
    expect(collector.checkCalls).toHaveLength(3);
  });

  it('recontrôle sans verdict d’une entrée CHECKED : le dernier verdict est conservé', async () => {
    const { service, collector, db } = setup();
    const previous = fakeAssessedAssessment('safe');
    db.addEntry({ mint: mint(1), discoveredAt: at(-HOUR), status: 'CHECKED', checkCount: 1, nextCheckAt: NOW, assessment: previous, name: 'Ancien' });
    collector.checkResult = (address) => fakeCheckResult(address, { assessment: { status: 'pending', reason: 'source_unavailable' } });
    await service.check(NOW);
    expect(db.entry(mint(1))).toMatchObject({ status: 'CHECKED', checkCount: 2, assessment: previous, name: 'Ancien', lastErrorCode: 'RADAR_NO_VERDICT' });
  });

  it('résultat absent ou verdict invalide : compté en erreur, jamais écrit tel quel', async () => {
    const { service, collector, db } = setup();
    db.addEntry({ mint: mint(1), discoveredAt: NOW, nextCheckAt: NOW });
    db.addEntry({ mint: mint(2), discoveredAt: NOW, nextCheckAt: NOW });
    collector.checkResult = (address) =>
      address === mint(1) ? undefined : fakeCheckResult(address, { assessment: { status: 'assessed', verdict: 'safe' } as never });
    expect(await service.check(NOW)).toMatchObject({ due: 2, failed: 2, errors: { RADAR_INVALID_RESULT: 1 } });
    expect(db.entry(mint(1))).toMatchObject({ status: 'PENDING', lastErrorCode: 'RADAR_NO_RESULT', assessment: null, checkCount: 1 });
    expect(db.entry(mint(2))).toMatchObject({ status: 'PENDING', lastErrorCode: 'RADAR_INVALID_RESULT', assessment: null });
  });

  it('panne générale du collecteur : passe close (codes), entrées reportées de 10 min, aucune exception', async () => {
    const { service, collector, db } = setup();
    db.addEntry({ mint: mint(1), discoveredAt: NOW, nextCheckAt: NOW });
    collector.failNext = Object.assign(new Error('x'), { code: 'UPSTREAM_TIMEOUT' });
    const result = await service.check(NOW);
    expect(result).toMatchObject({ due: 1, failed: 1 });
    expect(Object.keys(result['errors'] as object)).toHaveLength(1);
    expect(db.entry(mint(1))).toMatchObject({ status: 'PENDING', nextCheckAt: at(RADAR_RETRY_MS), lastErrorCode: 'RADAR_NO_RESULT' });
    expect(db.runs.at(-1)).toMatchObject({ job: 'radar-check', status: 'SUCCESS' });
  });

  it('écriture en échec pour une entrée : les autres sont mises à jour', async () => {
    const { service, db } = setup();
    db.addEntry({ mint: mint(1), discoveredAt: NOW, nextCheckAt: NOW });
    db.addEntry({ mint: mint(2), discoveredAt: at(-MINUTE), nextCheckAt: at(-MINUTE) });
    db.failNextUpdate = Object.assign(new Error('db'), { code: 'P1001' });
    const result = await service.check(NOW);
    expect(result['errors']).toEqual({ P1001: 1 });
    expect(db.entries.filter((row) => row['status'] === 'CHECKED')).toHaveLength(1);
  });

  it('fenêtre RADAR_WINDOW_HOURS dépassée : EXPIRED, plus contrôlée', async () => {
    const { service, collector, db } = setup();
    db.addEntry({ mint: mint(1), discoveredAt: at(-25 * HOUR), status: 'PENDING', checkCount: 1, nextCheckAt: at(-HOUR) });
    db.addEntry({ mint: mint(2), discoveredAt: at(-23 * HOUR), status: 'CHECKED', checkCount: 3, nextCheckAt: null });
    expect(await service.check(NOW)).toMatchObject({ expired: 1, due: 0 });
    expect(db.entry(mint(1))).toMatchObject({ status: 'EXPIRED', nextCheckAt: null });
    expect(db.entry(mint(2))).toMatchObject({ status: 'CHECKED' });
    expect(collector.checkCalls).toHaveLength(0);
  });
});

describe('radar-purge', () => {
  it('supprime les entrées de plus de RADAR_RETENTION_DAYS (purge active même radar coupé)', async () => {
    const { service, db } = setup({ RADAR_ENABLED: '0' });
    db.addEntry({ mint: mint(1), discoveredAt: at(-8 * 24 * HOUR), status: 'EXPIRED' });
    db.addEntry({ mint: mint(2), discoveredAt: at(-6 * 24 * HOUR), status: 'EXPIRED' });
    expect(await service.purge(NOW)).toEqual({ purged: 1 });
    expect(db.entries.map((row) => row['mint'])).toEqual([mint(2)]);
    expect(db.runs.at(-1)).toMatchObject({ job: 'radar-purge', status: 'SUCCESS', details: { purged: 1 } });
  });
});

describe('radar-schedule', () => {
  const base = { discoveredAt: NOW, now: NOW, recheckAfterMinutes: [60, 360], windowHours: 24 };

  it('prochain contrôle : recontrôles relatifs à la découverte, jamais dans le passé, jamais hors fenêtre', () => {
    expect(nextCheckAt({ ...base, checkCount: 1, assessed: true })).toEqual(at(60 * MINUTE));
    expect(nextCheckAt({ ...base, checkCount: 2, assessed: true, now: at(2 * HOUR) })).toEqual(at(360 * MINUTE));
    expect(nextCheckAt({ ...base, checkCount: 2, assessed: true, now: at(7 * HOUR) })).toEqual(at(7 * HOUR));
    expect(nextCheckAt({ ...base, checkCount: 3, assessed: true })).toBeNull();
    expect(nextCheckAt({ ...base, checkCount: 1, assessed: false })).toEqual(at(RADAR_RETRY_MS));
    expect(nextCheckAt({ ...base, checkCount: 1, assessed: false, now: at(24 * HOUR - MINUTE) })).toBeNull();
  });

  it('candidats : mint et source revalidés, doublons retirés (premier gardé)', () => {
    const { valid, invalid } = validCandidates([
      { mint: mint(1), source: 'dexscreener_takeover' },
      { mint: ` ${mint(1)} `, source: 'dexscreener_profile' },
      { mint: '0OIl', source: 'dexscreener_profile' },
      null as never,
    ]);
    expect(valid).toEqual([{ mint: mint(1), source: 'dexscreener_takeover' }]);
    expect(invalid).toBe(2);
  });

  it('résultat : adresse de paire, DEX, liquidité, date et faits hostiles neutralisés', () => {
    const sanitized = sanitizeCheck(
      fakeCheckResult(mint(1), {
        pool: { pairAddress: 'javascript:alert(1)', dexId: 'x'.repeat(200), createdAt: new Date('invalide'), liquidityUsd: -5 },
        facts: { blob: 'y'.repeat(70 * 1024) },
        engineVersion: 'v1; DROP TABLE',
      }),
    );
    expect(sanitized).toMatchObject({ pairAddress: null, poolCreatedAt: null, liquidityUsd: null, facts: null, engineVersion: '1.0.0' });
    expect(Array.from(sanitized?.dexId ?? '').length).toBeLessThanOrEqual(32);
    expect(sanitizeCheck(fakeCheckResult(mint(1), { assessment: { status: 'pending', reason: 'nope' } as never }))).toBeNull();
    expect(sanitizeCheck(fakeCheckResult(mint(1), { assessment: { status: 'pending', reason: 'budget' }, engineVersion: 'v1; DROP' }))?.engineVersion).toBeNull();
  });
});
