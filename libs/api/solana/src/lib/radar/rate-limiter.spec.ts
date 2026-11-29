import type { SolanaLogger } from '../core/ports';
import type { RedisScriptClient } from '../core/redis-credit-budget';
import { DEFAULT_RADAR_RATE_LIMITS, MemoryRadarRateLimiter, RADAR_RUGCHECK_PER_MIN_DEFAULT, RedisRadarRateLimiter, radarMinute } from './index';

class FakeRedis implements RedisScriptClient {
  readonly store = new Map<string, number>();
  readonly ttl = new Map<string, number>();
  fail = false;

  async eval(_script: string, _numKeys: number, ...args: Array<string | number>): Promise<unknown> {
    if (this.fail) throw new Error('ECONNREFUSED redis://secret');
    const [key, limit, ttl] = args.map(String) as [string, string, string];
    const used = (this.store.get(key) ?? 0) + 1;
    this.store.set(key, used);
    if (used === 1) this.ttl.set(key, Number(ttl));
    if (used > Number(limit)) {
      this.store.set(key, used - 1);
      return 0;
    }
    return 1;
  }

  async get(key: string): Promise<string | null> {
    return this.store.has(key) ? String(this.store.get(key)) : null;
  }
}

class CountingLogger implements SolanaLogger {
  warnings = 0;
  readonly debug = (): void => undefined;
  warn(): void {
    this.warnings += 1;
  }
}

describe('plafond dédié du radar', () => {
  it('valeurs par défaut : RugCheck 6/min (mesure du 26/11/2026), DexScreener 30/min', () => {
    expect(RADAR_RUGCHECK_PER_MIN_DEFAULT).toBe(6);
    expect(DEFAULT_RADAR_RATE_LIMITS).toEqual({ dexscreener: 30, rugcheck: 6 });
  });

  it('mémoire : fenêtre fixe d’une minute, sources indépendantes', async () => {
    let now = Date.parse('2026-11-26T06:00:10.000Z');
    const limiter = new MemoryRadarRateLimiter({ dexscreener: 1, rugcheck: 2 }, { now: () => now });
    expect(await limiter.tryAcquire('rugcheck')).toBe(true);
    expect(await limiter.tryAcquire('rugcheck')).toBe(true);
    expect(await limiter.tryAcquire('rugcheck')).toBe(false);
    expect(await limiter.tryAcquire('dexscreener')).toBe(true);
    expect(await limiter.tryAcquire('dexscreener')).toBe(false);
    now += 60_000;
    expect(await limiter.tryAcquire('rugcheck')).toBe(true);
  });

  it.each([[-1], [1.5], [601], [Number.NaN]])('plafond invalide (%p) refusé', (value) => {
    expect(() => new MemoryRadarRateLimiter({ dexscreener: 1, rugcheck: value })).toThrow(RangeError);
  });

  it('Redis : compteur partagé par minute, TTL 120 s, préfixe facultatif', async () => {
    const now = Date.parse('2026-11-26T06:00:10.000Z');
    const redis = new FakeRedis();
    const limiter = new RedisRadarRateLimiter(redis, { limits: { dexscreener: 30, rugcheck: 1 }, clock: { now: () => now } });
    expect(await limiter.tryAcquire('rugcheck')).toBe(true);
    expect(await limiter.tryAcquire('rugcheck')).toBe(false);
    const key = `radar:rl:rugcheck:${radarMinute(now)}`;
    expect(limiter.key('rugcheck')).toBe(key);
    expect(redis.store.get(key)).toBe(1);
    expect(redis.ttl.get(key)).toBe(120);
    expect(new RedisRadarRateLimiter(redis, { prefix: 'raijin-bench:' }).key('dexscreener', now)).toBe(`raijin-bench:radar:rl:dexscreener:${radarMinute(now)}`);
    expect(() => new RedisRadarRateLimiter(redis, { prefix: 'Mauvais Préfixe' })).toThrow(RangeError);
  });

  it('Redis configuré mais en panne : passe différée (`false`, aucun repli par processus), un seul avertissement par minute, jamais d’exception', async () => {
    let now = Date.parse('2026-11-26T06:00:10.000Z');
    const redis = new FakeRedis();
    redis.fail = true;
    const logger = new CountingLogger();
    const limiter = new RedisRadarRateLimiter(redis, { limits: { dexscreener: 30, rugcheck: 1 }, clock: { now: () => now }, logger });
    expect(await limiter.tryAcquire('rugcheck')).toBe(false);
    expect(await limiter.tryAcquire('dexscreener')).toBe(false);
    expect(logger.warnings).toBe(1);
    now += 61_000;
    expect(await limiter.tryAcquire('dexscreener')).toBe(false);
    expect(logger.warnings).toBe(2);
    // Redis rétabli : le compteur partagé reprend.
    redis.fail = false;
    expect(await limiter.tryAcquire('rugcheck')).toBe(true);
    expect(await limiter.tryAcquire('rugcheck')).toBe(false);
  });

  it('Redis absent (développement, tests) : fenêtre en mémoire du processus', async () => {
    const limiter = new RedisRadarRateLimiter(null, { limits: { dexscreener: 1, rugcheck: 1 } });
    expect(await limiter.tryAcquire('dexscreener')).toBe(true);
    expect(await limiter.tryAcquire('dexscreener')).toBe(false);
  });

  it('plafond à 0 : radar coupé pour cette source, sans appel Redis', async () => {
    const redis = new FakeRedis();
    const limiter = new RedisRadarRateLimiter(redis, { limits: { dexscreener: 0, rugcheck: 6 } });
    expect(await limiter.tryAcquire('dexscreener')).toBe(false);
    expect(redis.store.size).toBe(0);
  });
});
