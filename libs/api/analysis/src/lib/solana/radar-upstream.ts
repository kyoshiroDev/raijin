import { type AppConfig } from '@raijin/api-core';
import {
  RADAR_DEXSCREENER_PER_MIN_DEFAULT,
  RedisRadarRateLimiter,
  type RadarRateLimiter,
  type RadarSourceCall,
  type RadarUpstream,
  type RedisScriptClient,
  type SolanaLogger,
} from '@raijin/api-solana';
import type { KeyValueStore } from '../store/key-value-store';

/**
 * Coupe-circuit du radar par source (docs/RADAR.md §8.3), partagé par tous les processus de l'API :
 * - `radar:breaker:<source>` : ouvert tant que la clé existe (TTL `RADAR_BREAKER_OPEN_MS`), puis **se rétablit seul** ;
 * - `radar:breaker:<source>:failures` : échecs consécutifs (TTL `RADAR_BREAKER_FAILURES_TTL_MS`), remis à zéro par un succès.
 * Un 429 ouvre immédiatement ; `RADAR_BREAKER_THRESHOLD` échecs consécutifs aussi. Clés sous le préfixe `raijin:` posé
 * par la connexion Redis de l'API (ACL `~raijin:*`). Redis configuré mais indisponible : coupe-circuit considéré
 * **ouvert** (passe différée, aucun appel externe) pour ne jamais multiplier le débit par le nombre d'instances ;
 * jamais d'exception. Le repli mémoire (`MemoryKeyValueStore`) reste réservé au développement et aux tests sans Redis.
 */
export const RADAR_BREAKER_THRESHOLD = 3;
/** Pause après ouverture (au moins le `Retry-After` maximal accepté par les clients, 60 s). */
export const RADAR_BREAKER_OPEN_MS = 10 * 60_000;
export const RADAR_BREAKER_FAILURES_TTL_MS = 30 * 60_000;

export function radarBreakerKey(source: RadarUpstream): string {
  return `radar:breaker:${source}`;
}

function failuresKey(source: RadarUpstream): string {
  return `${radarBreakerKey(source)}:failures`;
}

/** État affiché par `GET radar` (`meta.sources`). */
export type RadarBreakerState = 'ok' | 'degraded' | 'down';

export class RadarBreaker {
  constructor(
    private readonly store: KeyValueStore,
    private readonly now: () => number = Date.now,
  ) {}

  /** `true` si la source est en pause **ou** si l'état partagé est illisible (Redis en panne : prudence). */
  async isOpen(source: RadarUpstream): Promise<boolean> {
    try {
      return (await this.store.getOrThrow(radarBreakerKey(source))) !== null;
    } catch {
      return true;
    }
  }

  /** `down` : pause en cours ; `degraded` : au moins un échec récent ; `ok` sinon. */
  async state(source: RadarUpstream): Promise<RadarBreakerState> {
    if (await this.isOpen(source)) return 'down';
    return (await this.failures(source)) > 0 ? 'degraded' : 'ok';
  }

  /**
   * Enregistre l'issue d'un appel : `ok`/`not_found` = succès (compteur remis à zéro) ; `error` = échec
   * (429 → ouverture immédiate) ; `deferred` = appel non tenté (sans effet).
   */
  async record(source: RadarUpstream, call: RadarSourceCall): Promise<void> {
    if (call.outcome === 'deferred') return;
    if (call.outcome === 'ok' || call.outcome === 'not_found') {
      if ((await this.failures(source)) > 0) await this.store.delete(failuresKey(source));
      return;
    }
    if (call.errorKind === 'rate_limited') return this.open(source);
    const failures = (await this.failures(source)) + 1;
    if (failures >= RADAR_BREAKER_THRESHOLD) return this.open(source);
    await this.store.set(failuresKey(source), String(failures), RADAR_BREAKER_FAILURES_TTL_MS);
  }

  private async open(source: RadarUpstream): Promise<void> {
    await this.store.set(radarBreakerKey(source), new Date(this.now() + RADAR_BREAKER_OPEN_MS).toISOString(), RADAR_BREAKER_OPEN_MS);
    // Après la pause, la source repart d'un compteur à zéro (un seul échec ne la rouvre pas).
    await this.store.delete(failuresKey(source));
  }

  private async failures(source: RadarUpstream): Promise<number> {
    const raw = Number(await this.store.get(failuresKey(source)));
    return Number.isSafeInteger(raw) && raw > 0 ? raw : 0;
  }
}

/**
 * Plafond radar d'une source **et** coupe-circuit : source en pause → appel refusé (`deferred` côté collecteur),
 * sinon réservation dans le compteur par minute.
 */
export class BreakerAwareRadarRateLimiter implements RadarRateLimiter {
  constructor(
    private readonly inner: RadarRateLimiter,
    private readonly breaker: RadarBreaker,
  ) {}

  async tryAcquire(source: RadarUpstream): Promise<boolean> {
    if (await this.breaker.isOpen(source)) return false;
    return this.inner.tryAcquire(source);
  }
}

/**
 * Limiteur du radar de l'API : compteurs Redis `raijin:radar:rl:<source>:<minute>` (préfixe de la connexion, aucun
 * préfixe ajouté), `RADAR_RUGCHECK_PER_MIN` pour RugCheck et `RADAR_DEXSCREENER_PER_MIN_DEFAULT` (30/min, la moitié
 * de la limite officielle) pour DexScreener ; coupe-circuit `radar:breaker:<source>`.
 */
export function createRadarRateLimiter(config: AppConfig, store: KeyValueStore, redis: RedisScriptClient | null, logger?: SolanaLogger): RadarRateLimiter {
  const limiter = new RedisRadarRateLimiter(redis, {
    limits: { rugcheck: config.radar.rugcheckPerMinute, dexscreener: RADAR_DEXSCREENER_PER_MIN_DEFAULT },
    ...(logger ? { logger } : {}),
  });
  return new BreakerAwareRadarRateLimiter(limiter, new RadarBreaker(store));
}
