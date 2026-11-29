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
  /** Lit et supprime la clé en une seule opération (usage unique) ; `null` si absente. Atomique en Redis. */
  take(key: string): Promise<string | null>;
  /**
   * Bail exclusif (une seule instance active, ex. relève des alertes) : pris si libre, prolongé si
   * `owner` le détient déjà ; `false` si une autre instance le détient. Atomique en Redis.
   */
  acquireLease(key: string, owner: string, ttlSeconds: number): Promise<boolean>;
  /** Rend le bail s'il appartient encore à `owner` (sans effet sinon). */
  releaseLease(key: string, owner: string): Promise<void>;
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

/** GET puis DEL, atomique (équivaut à GETDEL sans exiger Redis 6.2). */
export const TAKE_SCRIPT = "local v = redis.call('GET', KEYS[1]) if v then redis.call('DEL', KEYS[1]) end return v";

/** Prend ou prolonge un bail détenu par ARGV[1], atomique. */
export const ACQUIRE_LEASE_SCRIPT =
  "local v = redis.call('GET', KEYS[1]) if v == false then redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2]) return 1 elseif v == ARGV[1] then redis.call('EXPIRE', KEYS[1], ARGV[2]) return 1 end return 0";

/** Supprime le bail seulement s'il appartient à ARGV[1], atomique. */
export const RELEASE_LEASE_SCRIPT = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";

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

  async take(key: string): Promise<string | null> {
    const value = await this.redis.eval(TAKE_SCRIPT, 1, this.prefix + key);
    return typeof value === 'string' ? value : null;
  }

  async acquireLease(key: string, owner: string, ttlSeconds: number): Promise<boolean> {
    return Number(await this.redis.eval(ACQUIRE_LEASE_SCRIPT, 1, this.prefix + key, owner, ttl(ttlSeconds))) === 1;
  }

  async releaseLease(key: string, owner: string): Promise<void> {
    await this.redis.eval(RELEASE_LEASE_SCRIPT, 1, this.prefix + key, owner);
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

  async take(key: string): Promise<string | null> {
    const value = this.live(key)?.value ?? null;
    this.entries.delete(key);
    return value;
  }

  async acquireLease(key: string, owner: string, ttlSeconds: number): Promise<boolean> {
    const entry = this.live(key);
    if (entry && entry.value !== owner) return false;
    await this.set(key, owner, ttlSeconds);
    return true;
  }

  async releaseLease(key: string, owner: string): Promise<void> {
    if (this.live(key)?.value === owner) this.entries.delete(key);
  }
}
