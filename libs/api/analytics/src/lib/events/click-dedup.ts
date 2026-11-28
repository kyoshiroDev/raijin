import { Logger } from '@nestjs/common';
import { errorCode, hmac, ipBucket } from '@raijin/api-core';
import type Redis from 'ioredis';

/**
 * Robots d'aperçu de liens, moteurs et clients HTTP outillés : leurs requêtes ne sont pas des clics humains.
 * Liste explicite (pas un simple « bot » : `CUBOT` est une marque de téléphones) complétée par les mots
 * `bot`, `crawler`, `spider`, `preview` isolés. Les navigateurs intégrés des applications (Telegram, Snapchat,
 * Facebook…) envoient un User-Agent de navigateur : ils restent comptés.
 */
const PREVIEW_BOT_PATTERNS: readonly RegExp[] = [
  /telegrambot|twitterbot|facebookexternalhit|facebookcatalog|meta-externalagent|slackbot|slack-imgproxy|discordbot/i,
  /whatsapp|linkedinbot|skypeuripreview|redditbot|pinterestbot|applebot|googlebot|google-inspectiontool|bingbot/i,
  /yandex(?:bot|images)|duckduckbot|baiduspider|vkshare|embedly|iframely|mastodon\/|bluesky cardyb|cardyb/i,
  /outbrain|quora link preview|petalbot|ahrefsbot|semrushbot|mj12bot|dotbot|bytespider|headlesschrome/i,
  /\b(?:bot|crawler|spider|preview)\b/i,
];

/** `true` pour un robot d'aperçu ou un crawler connu (User-Agent borné à 512 caractères avant analyse). */
export function isLinkPreviewBot(userAgent: string | null | undefined): boolean {
  if (typeof userAgent !== 'string' || userAgent.length === 0) return false;
  const ua = userAgent.slice(0, 512);
  return PREVIEW_BOT_PATTERNS.some((pattern) => pattern.test(ua));
}

/** Clic mesuré : événement et cible (valeurs fermées ou validées par l'appelant), client de la requête. */
export interface TrackedClick {
  readonly event: string;
  readonly target: string;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export interface ClickDeduplicatorOptions {
  /** Fenêtre de déduplication (10 min). */
  readonly windowSeconds?: number;
  /** Délai maximal accordé à Redis : au-delà, l'événement est perdu (la redirection ne doit pas attendre). */
  readonly timeoutMs?: number;
  readonly now?: () => number;
}

/** Préfixe des clés (`raijin:` est ajouté par la connexion, `raijinRedisOptions`). */
export const CLICK_DEDUP_KEY_PREFIX = 'click:v1:' as const;
const MEMORY_MAX_ENTRIES = 5_000;

/**
 * Filtre des écritures `ProductEvent` déclenchées par des liens publics (`GET go/pro`, `GET share/t/:mint`) :
 * robots d'aperçu ignorés, puis un seul enregistrement par (événement, cible, IP hachée) sur 10 min via
 * `SET NX EX` (`raijin:click:v1:<événement>:<hmac>`). L'IP n'est jamais stockée en clair : HMAC-SHA-256 avec le
 * sel serveur `IP_HASH_SECRET`, sur le bloc d'IP (`ipBucket`). Ne lève jamais : Redis indisponible ou lent ⇒
 * `false` (événement perdu, réponse inchangée). Sans Redis configuré (dev, tests) : déduplication en mémoire.
 */
export class ClickDeduplicator {
  private readonly logger = new Logger('ClickDedup');
  private readonly windowSeconds: number;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly memory = new Map<string, number>();
  private lastWarning = 0;

  constructor(
    private readonly redis: Pick<Redis, 'set'> | null,
    private readonly secret: string,
    options: ClickDeduplicatorOptions = {},
  ) {
    this.windowSeconds = Math.max(1, Math.round(options.windowSeconds ?? 600));
    this.timeoutMs = Math.max(1, options.timeoutMs ?? 300);
    this.now = options.now ?? Date.now;
  }

  /** Clé Redis (hors préfixe de connexion) d'un clic. */
  keyFor(click: Pick<TrackedClick, 'event' | 'target' | 'ip'>): string {
    const digest = hmac(this.secret, `click:${click.event}\n${click.target}\n${ipBucket(click.ip)}`).slice(0, 32);
    return `${CLICK_DEDUP_KEY_PREFIX}${click.event}:${digest}`;
  }

  /** `true` si le clic doit être enregistré (humain présumé, premier de la fenêtre). */
  async shouldRecord(click: TrackedClick): Promise<boolean> {
    if (isLinkPreviewBot(click.userAgent)) return false;
    const key = this.keyFor(click);
    if (!this.redis) return this.claimInMemory(key);
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), this.timeoutMs);
      });
      const result = await Promise.race([this.redis.set(key, '1', 'EX', this.windowSeconds, 'NX'), timeout]);
      if (result === 'timeout') {
        this.warn('TIMEOUT');
        return false;
      }
      return result === 'OK';
    } catch (error) {
      this.warn(errorCode(error));
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private claimInMemory(key: string): boolean {
    const now = this.now();
    const expiresAt = this.memory.get(key);
    if (expiresAt !== undefined && expiresAt > now) return false;
    this.memory.delete(key);
    if (this.memory.size >= MEMORY_MAX_ENTRIES) {
      for (const [entry, expiry] of this.memory) if (expiry <= now) this.memory.delete(entry);
      if (this.memory.size >= MEMORY_MAX_ENTRIES) {
        const oldest = this.memory.keys().next().value;
        if (oldest !== undefined) this.memory.delete(oldest);
      }
    }
    this.memory.set(key, now + this.windowSeconds * 1000);
    return true;
  }

  private warn(code: string): void {
    if (Date.now() - this.lastWarning < 60_000) return;
    this.lastWarning = Date.now();
    this.logger.warn(`Déduplication des clics indisponible (${code}) : événement non enregistré`);
  }
}
