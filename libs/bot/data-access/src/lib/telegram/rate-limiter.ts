import { BOT_REDIS_KEY_PREFIX, type RedisLike } from '../state/bot-state-store';

/**
 * Limites d'envoi de Telegram (docs/decisions.md « Limites d'envoi ») : un message par seconde par
 * chat privé, 20 par minute par groupe, environ 30 par seconde au total (Raijin vise 25).
 * Implémentées en créneaux espacés : chaque envoi réserve le prochain créneau libre de sa clé.
 */
export const TELEGRAM_PRIVATE_INTERVAL_MS = 1_000;
export const TELEGRAM_GROUP_INTERVAL_MS = 3_000;
export const TELEGRAM_GLOBAL_INTERVAL_MS = 40;

export interface RateLimiter {
  /** Réserve le prochain créneau de `key` ; renvoie l'attente en ms avant de pouvoir envoyer. */
  reserve(key: string, intervalMs: number): Promise<number>;
  /** Après un 429 : aucun créneau de `key` avant `untilMs` (horloge du limiteur). */
  blockUntil(key: string, untilMs: number): Promise<void>;
}

/** Réservation atomique : créneau = max(maintenant, prochain libre) ; prochain libre += intervalle. */
export const RESERVE_SLOT_SCRIPT = [
  "local now = tonumber(ARGV[1])",
  "local interval = tonumber(ARGV[2])",
  "local nextFree = tonumber(redis.call('GET', KEYS[1]) or '0')",
  'local slot = math.max(now, nextFree)',
  "redis.call('SET', KEYS[1], slot + interval, 'PX', slot + interval - now + 1000)",
  'return slot - now',
].join('\n');

export const BLOCK_UNTIL_SCRIPT = [
  "local now = tonumber(ARGV[1])",
  "local untilMs = tonumber(ARGV[2])",
  "local nextFree = tonumber(redis.call('GET', KEYS[1]) or '0')",
  'if untilMs > nextFree then',
  "  redis.call('SET', KEYS[1], untilMs, 'PX', math.max(1, untilMs - now + 1000))",
  'end',
  'return 1',
].join('\n');

export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly redis: RedisLike,
    private readonly now: () => number = () => Date.now(),
    private readonly prefix = `${BOT_REDIS_KEY_PREFIX}rl:`,
  ) {}

  async reserve(key: string, intervalMs: number): Promise<number> {
    return Math.max(0, Number(await this.redis.eval(RESERVE_SLOT_SCRIPT, 1, this.prefix + key, this.now(), Math.ceil(intervalMs))));
  }

  async blockUntil(key: string, untilMs: number): Promise<void> {
    await this.redis.eval(BLOCK_UNTIL_SCRIPT, 1, this.prefix + key, this.now(), Math.ceil(untilMs));
  }
}

export class MemoryRateLimiter implements RateLimiter {
  private readonly nextFree = new Map<string, number>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async reserve(key: string, intervalMs: number): Promise<number> {
    const now = this.now();
    const slot = Math.max(now, this.nextFree.get(key) ?? 0);
    this.nextFree.set(key, slot + intervalMs);
    return slot - now;
  }

  async blockUntil(key: string, untilMs: number): Promise<void> {
    this.nextFree.set(key, Math.max(untilMs, this.nextFree.get(key) ?? 0));
  }
}
