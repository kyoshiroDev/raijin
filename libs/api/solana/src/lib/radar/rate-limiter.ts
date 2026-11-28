import { SILENT_LOGGER, SYSTEM_CLOCK, type Clock, type SolanaLogger } from '../core/ports';
import type { RedisScriptClient } from '../core/redis-credit-budget';

/**
 * Débit **dédié** du radar (docs/RADAR.md §8.2), en plus des files `UpstreamGate` partagées avec les
 * analyses : fenêtre fixe d'une minute par source. Le radar n'appelle que DexScreener et RugCheck
 * (jamais Helius ni le RPC Solana).
 */
export const RADAR_UPSTREAMS = ['dexscreener', 'rugcheck'] as const;
export type RadarUpstream = (typeof RADAR_UPSTREAMS)[number];

/**
 * Plafond RugCheck par défaut (`RADAR_RUGCHECK_PER_MIN`). Mesure du 26/11/2026 (docs/RADAR.md §2) :
 * `x-rate-limit-limit: 15` par fenêtre d'**une seconde** environ ; 6/min reste à 1 % de cette
 * limite et laisse toute la place aux analyses (même IP sortante).
 */
export const RADAR_RUGCHECK_PER_MIN_DEFAULT = 6;
/** Plafond DexScreener du radar (limite officielle : 60/min sur les routes de découverte). */
export const RADAR_DEXSCREENER_PER_MIN_DEFAULT = 30;

export type RadarRateLimits = Readonly<Record<RadarUpstream, number>>;

export const DEFAULT_RADAR_RATE_LIMITS: RadarRateLimits = {
  dexscreener: RADAR_DEXSCREENER_PER_MIN_DEFAULT,
  rugcheck: RADAR_RUGCHECK_PER_MIN_DEFAULT,
};

/** Port implémenté par l'hôte (API : Redis partagé entre processus ; défaut : mémoire). */
export interface RadarRateLimiter {
  /** Réserve un appel vers `source` dans la minute courante ; `false` = plafond atteint (passe différée). */
  tryAcquire(source: RadarUpstream): Promise<boolean>;
}

function checkLimits(limits: RadarRateLimits): RadarRateLimits {
  for (const source of RADAR_UPSTREAMS) {
    const value = limits[source];
    if (!Number.isSafeInteger(value) || value < 0 || value > 600) throw new RangeError('Plafond radar invalide.');
  }
  return limits;
}

/** Minute epoch (fenêtre fixe). */
export function radarMinute(nowMs: number): number {
  return Math.floor(nowMs / 60_000);
}

/** Fenêtre fixe en mémoire (un processus : développement et tests sans Redis). */
export class MemoryRadarRateLimiter implements RadarRateLimiter {
  private readonly limits: RadarRateLimits;
  private minute = -1;
  private readonly used = new Map<RadarUpstream, number>();

  constructor(
    limits: RadarRateLimits = DEFAULT_RADAR_RATE_LIMITS,
    private readonly clock: Clock = SYSTEM_CLOCK,
  ) {
    this.limits = checkLimits(limits);
  }

  async tryAcquire(source: RadarUpstream): Promise<boolean> {
    const minute = radarMinute(this.clock.now());
    if (minute !== this.minute) {
      this.minute = minute;
      this.used.clear();
    }
    const used = this.used.get(source) ?? 0;
    if (used >= this.limits[source]) return false;
    this.used.set(source, used + 1);
    return true;
  }
}

/**
 * Réservation atomique : INCR, expiration posée à la création, annulation si le plafond est dépassé.
 * KEYS[1] : compteur ; ARGV[1] : plafond ; ARGV[2] : TTL (s).
 */
export const RADAR_RATE_LIMIT_SCRIPT = `
local used = redis.call('INCR', KEYS[1])
if used == 1 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end
if used > tonumber(ARGV[1]) then
  redis.call('DECR', KEYS[1])
  return 0
end
return 1
`;

const PREFIX_PATTERN = /^(?:[a-z0-9][a-z0-9-]{0,30}:)?$/;

export interface RedisRadarRateLimiterOptions {
  readonly limits?: RadarRateLimits;
  /** Préfixe des clés si la connexion n'en pose pas (défaut : aucun, la connexion de l'API pose `raijin:`). */
  readonly prefix?: string;
  readonly clock?: Clock;
  readonly logger?: SolanaLogger;
}

/**
 * Compteurs Redis par minute : `<prefix>radar:rl:<source>:<minute>` (TTL 120 s), partagés par tous les
 * processus. Redis **absent** (développement, tests) : fenêtre en mémoire. Redis **configuré mais en panne**
 * (production) : `false` (passe différée), jamais de repli par processus qui multiplierait le débit par le nombre
 * d'instances ; avertissement au plus une fois par minute, jamais d'exception.
 */
export class RedisRadarRateLimiter implements RadarRateLimiter {
  private readonly limits: RadarRateLimits;
  private readonly prefix: string;
  private readonly clock: Clock;
  private readonly logger: SolanaLogger;
  private readonly fallback: MemoryRadarRateLimiter;
  private lastWarning = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly redis: RedisScriptClient | null,
    options: RedisRadarRateLimiterOptions = {},
  ) {
    const prefix = options.prefix ?? '';
    if (!PREFIX_PATTERN.test(prefix)) throw new RangeError('Préfixe Redis invalide.');
    this.prefix = prefix;
    this.limits = checkLimits(options.limits ?? DEFAULT_RADAR_RATE_LIMITS);
    this.clock = options.clock ?? SYSTEM_CLOCK;
    this.logger = options.logger ?? SILENT_LOGGER;
    this.fallback = new MemoryRadarRateLimiter(this.limits, this.clock);
  }

  key(source: RadarUpstream, nowMs: number = this.clock.now()): string {
    return `${this.prefix}radar:rl:${source}:${radarMinute(nowMs)}`;
  }

  async tryAcquire(source: RadarUpstream): Promise<boolean> {
    if (this.limits[source] === 0) return false;
    if (!this.redis) return this.fallback.tryAcquire(source);
    try {
      const ok = await this.redis.eval(RADAR_RATE_LIMIT_SCRIPT, 1, this.key(source), String(this.limits[source]), '120');
      return Number(ok) === 1;
    } catch {
      this.warn();
      return false;
    }
  }

  private warn(): void {
    const now = this.clock.now();
    if (now - this.lastWarning < 60_000) return;
    this.lastWarning = now;
    this.logger.warn('radar_rate_limit_redis_unavailable', { prefix: this.prefix });
  }
}
