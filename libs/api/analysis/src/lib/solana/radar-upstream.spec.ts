import { testConfig } from '@raijin/api-core';
import { MemoryRadarRateLimiter, type RadarSourceCall } from '@raijin/api-solana';
import { MemoryKeyValueStore, RedisKeyValueStore } from '../store/key-value-store';
import {
  BreakerAwareRadarRateLimiter,
  createRadarRateLimiter,
  RADAR_BREAKER_OPEN_MS,
  RadarBreaker,
  radarBreakerKey,
} from './radar-upstream';

const OK: RadarSourceCall = { outcome: 'ok', errorKind: null };
const TIMEOUT: RadarSourceCall = { outcome: 'error', errorKind: 'timeout' };
const LIMITED: RadarSourceCall = { outcome: 'error', errorKind: 'rate_limited' };

function setup() {
  let now = Date.parse('2026-11-26T12:00:00.000Z');
  const clock = () => now;
  const store = new MemoryKeyValueStore(clock);
  const breaker = new RadarBreaker(store, clock);
  return { store, breaker, advance: (ms: number) => (now += ms) };
}

describe('RadarBreaker (coupe-circuit radar, docs/RADAR.md §8.3)', () => {
  it('3 échecs consécutifs : source en pause 10 min, puis rétablie seule', async () => {
    const { breaker, advance, store } = setup();
    await breaker.record('rugcheck', TIMEOUT);
    expect(await breaker.state('rugcheck')).toBe('degraded');
    await breaker.record('rugcheck', TIMEOUT);
    expect(await breaker.isOpen('rugcheck')).toBe(false);
    await breaker.record('rugcheck', TIMEOUT);
    expect(await breaker.isOpen('rugcheck')).toBe(true);
    expect(await breaker.state('rugcheck')).toBe('down');
    expect(await store.get(radarBreakerKey('rugcheck'))).not.toBeNull();
    expect(await breaker.state('dexscreener')).toBe('ok');
    advance(RADAR_BREAKER_OPEN_MS - 1);
    expect(await breaker.isOpen('rugcheck')).toBe(true);
    advance(1);
    expect(await breaker.isOpen('rugcheck')).toBe(false);
    // Compteur remis à zéro à l'ouverture : un seul nouvel échec ne rouvre pas.
    await breaker.record('rugcheck', TIMEOUT);
    expect(await breaker.state('rugcheck')).toBe('degraded');
  });

  it('un 429 ouvre immédiatement ; un succès (ou « introuvable ») remet le compteur à zéro ; un appel différé ne compte pas', async () => {
    const { breaker } = setup();
    await breaker.record('dexscreener', LIMITED);
    expect(await breaker.state('dexscreener')).toBe('down');
    await breaker.record('rugcheck', TIMEOUT);
    await breaker.record('rugcheck', TIMEOUT);
    await breaker.record('rugcheck', { outcome: 'not_found', errorKind: null });
    expect(await breaker.state('rugcheck')).toBe('ok');
    await breaker.record('rugcheck', TIMEOUT);
    await breaker.record('rugcheck', { outcome: 'deferred', errorKind: null });
    await breaker.record('rugcheck', OK);
    expect(await breaker.state('rugcheck')).toBe('ok');
  });

  it('clés sous le préfixe de la connexion (`raijin:` posé par ioredis, ACL ~raijin:*) : aucun préfixe ajouté', () => {
    expect(radarBreakerKey('rugcheck')).toBe('radar:breaker:rugcheck');
  });
});

describe('RadarBreaker : Redis configuré mais en panne', () => {
  it('coupe-circuit considéré ouvert (source `down`, appel refusé sans entamer le plafond), puis fermé au rétablissement', async () => {
    let fail = true;
    const redis = {
      get: jest.fn(async () => {
        if (fail) throw new Error('ECONNREFUSED');
        return null;
      }),
      set: jest.fn(async () => 'OK'),
      del: jest.fn(async () => 1),
      eval: jest.fn(async () => 0),
      disconnect: jest.fn(),
    };
    const store = new RedisKeyValueStore(redis as unknown as ConstructorParameters<typeof RedisKeyValueStore>[0]);
    const breaker = new RadarBreaker(store);
    expect(await breaker.isOpen('rugcheck')).toBe(true);
    expect(await breaker.state('rugcheck')).toBe('down');
    const inner = new MemoryRadarRateLimiter({ dexscreener: 1, rugcheck: 1 });
    const limiter = new BreakerAwareRadarRateLimiter(inner, breaker);
    expect(await limiter.tryAcquire('rugcheck')).toBe(false);
    fail = false;
    expect(await breaker.isOpen('rugcheck')).toBe(false);
    expect(await limiter.tryAcquire('rugcheck')).toBe(true);
  });
});

describe('BreakerAwareRadarRateLimiter', () => {
  it('source en pause : appel refusé sans entamer le plafond ; sinon plafond par minute', async () => {
    const { breaker } = setup();
    const inner = new MemoryRadarRateLimiter({ dexscreener: 2, rugcheck: 1 });
    const limiter = new BreakerAwareRadarRateLimiter(inner, breaker);
    expect(await limiter.tryAcquire('rugcheck')).toBe(true);
    expect(await limiter.tryAcquire('rugcheck')).toBe(false);
    await breaker.record('dexscreener', LIMITED);
    expect(await limiter.tryAcquire('dexscreener')).toBe(false);
    expect(await inner.tryAcquire('dexscreener')).toBe(true);
  });

  it('createRadarRateLimiter : RADAR_RUGCHECK_PER_MIN appliqué, compteurs `radar:rl:*` sans préfixe ajouté (Redis absent : mémoire)', async () => {
    const limiter = createRadarRateLimiter(testConfig({ RADAR_RUGCHECK_PER_MIN: '2', RADAR_CHECKS_PER_TICK: '2' }), new MemoryKeyValueStore(), null);
    expect(await limiter.tryAcquire('rugcheck')).toBe(true);
    expect(await limiter.tryAcquire('rugcheck')).toBe(true);
    expect(await limiter.tryAcquire('rugcheck')).toBe(false);

    const keys: string[] = [];
    const redis = { eval: jest.fn(async (_script: string, _n: number, ...args: Array<string | number>) => (keys.push(String(args[0])), 1)), get: jest.fn(async () => null) };
    await createRadarRateLimiter(testConfig(), new MemoryKeyValueStore(), redis).tryAcquire('dexscreener');
    expect(keys[0]).toMatch(/^radar:rl:dexscreener:\d+$/);
    expect(redis.eval.mock.calls[0]?.[3]).toBe('30');
  });
});
