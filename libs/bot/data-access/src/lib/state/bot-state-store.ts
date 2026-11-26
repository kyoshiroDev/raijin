/**
 * État éphémère du bot (anti-spam, verrous, caches), docs/BOT.md §8. Redis du bot en production
 * (clés `raijin-bot:*`, utilisateur ACL dédié), mémoire en test et en démonstration `fake`.
 * Aucun contenu de message n'y est stocké.
 */
export interface BotStateStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  /** Pose la clé si elle est absente ; `true` si posée (verrou, délai de « Rescan »). */
  setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean>;
  /** Compteur à fenêtre fixe : la durée de vie est fixée au premier incrément. */
  increment(key: string, ttlSeconds: number): Promise<number>;
  delete(key: string): Promise<void>;
}

/** Sous-ensemble d'ioredis utilisé (permet un double de test sans serveur). */
export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
  set(key: string, value: string, mode: 'EX', ttlSeconds: number, condition: 'NX'): Promise<unknown>;
  del(key: string): Promise<number>;
  eval(script: string, numberOfKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/** Préfixe des clés du bot (ACL Redis `~raijin-bot:*`). */
export const BOT_REDIS_KEY_PREFIX = 'raijin-bot:';

/** INCR + EXPIRE au premier incrément, atomique. */
export const INCREMENT_WITH_TTL_SCRIPT =
  "local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end return n";

function ttl(seconds: number): number {
  return Math.max(1, Math.ceil(seconds));
}

export class RedisBotStateStore implements BotStateStore {
  constructor(
    private readonly redis: RedisLike,
    private readonly prefix: string = BOT_REDIS_KEY_PREFIX,
  ) {}

  get(key: string): Promise<string | null> {
    return this.redis.get(this.prefix + key);
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(this.prefix + key, value, 'EX', ttl(ttlSeconds));
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    return (await this.redis.set(this.prefix + key, value, 'EX', ttl(ttlSeconds), 'NX')) === 'OK';
  }

  async increment(key: string, ttlSeconds: number): Promise<number> {
    return Number(await this.redis.eval(INCREMENT_WITH_TTL_SCRIPT, 1, this.prefix + key, ttl(ttlSeconds)));
  }

  async delete(key: string): Promise<void> {
    await this.redis.del(this.prefix + key);
  }
}

/** État en mémoire avec horloge injectable (tests, démonstration `fake`, un seul processus). */
export class MemoryBotStateStore implements BotStateStore {
  private readonly entries = new Map<string, { value: string; expiresAt: number }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  private live(key: string): { value: string; expiresAt: number } | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry;
  }

  async get(key: string): Promise<string | null> {
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.entries.set(key, { value, expiresAt: this.now() + ttl(ttlSeconds) * 1000 });
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (this.live(key)) return false;
    await this.set(key, value, ttlSeconds);
    return true;
  }

  async increment(key: string, ttlSeconds: number): Promise<number> {
    const entry = this.live(key);
    if (!entry) {
      await this.set(key, '1', ttlSeconds);
      return 1;
    }
    const next = Number(entry.value) + 1;
    entry.value = String(next);
    return next;
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }
}
