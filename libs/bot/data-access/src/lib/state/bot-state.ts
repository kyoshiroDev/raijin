import { createHash } from 'node:crypto';
import {
  BOT_GROUP_DEDUPE_SECONDS,
  BOT_RESCAN_COOLDOWN_SECONDS,
  BOT_USER_MUTE_SECONDS,
} from '@raijin/shared-contracts';
import type { BotStateStore } from './bot-state-store';

/** Demandes d'un utilisateur par minute au-delà desquelles il est ignoré 10 min (docs/BOT.md §8). */
export const BOT_USER_REQUESTS_PER_MINUTE = 5;
/** Cache du statut d'admin d'un membre de groupe (`getChatMember`). */
export const BOT_ADMIN_CACHE_SECONDS = 300;
/** Cache du `file_id` de l'image OG par (mint, ETag). */
export const BOT_FILE_ID_CACHE_SECONDS = 600;

export interface RecentGroupScan {
  readonly messageId: number;
  /** Instant de l'analyse précédente (ms). */
  readonly at: number;
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

/**
 * Règles d'état du bot au-dessus d'un `BotStateStore` : anti-doublon de groupe (10 min), limite
 * horaire par groupe, mise en sourdine d'un utilisateur qui spamme, délai de « Rescan », caches
 * d'admin et de `file_id`. Les politiques (quoi répondre) restent dans `bot-feature`.
 */
export class BotState {
  constructor(
    private readonly store: BotStateStore,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Mémorise l'analyse d'un token dans un groupe (message de réponse du bot). */
  async recordGroupScan(chatId: string, mint: string, messageId: number): Promise<void> {
    const value: RecentGroupScan = { messageId, at: this.now() };
    await this.store.set(`spam:scan:${chatId}:${mint}`, JSON.stringify(value), BOT_GROUP_DEDUPE_SECONDS);
  }

  /** Analyse du même token dans ce groupe il y a moins de 10 min, sinon `null`. */
  async findRecentGroupScan(chatId: string, mint: string): Promise<RecentGroupScan | null> {
    const raw = await this.store.get(`spam:scan:${chatId}:${mint}`);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<RecentGroupScan>;
      return Number.isSafeInteger(parsed.messageId) && Number.isFinite(parsed.at)
        ? { messageId: parsed.messageId as number, at: parsed.at as number }
        : null;
    } catch {
      return null;
    }
  }

  /**
   * Réserve une analyse dans la limite horaire du groupe (fenêtre fixe d'une heure) ; `false` si la
   * limite est atteinte.
   */
  async takeGroupAnalysis(chatId: string, limitPerHour: number): Promise<boolean> {
    const window = Math.floor(this.now() / 3_600_000);
    return (await this.store.increment(`spam:group:${chatId}:${window}`, 3_600)) <= limitPerHour;
  }

  /**
   * Compte une demande de l'utilisateur. Au-delà de 5 par minute, il est ignoré 10 min.
   * Renvoie `true` si la demande doit être traitée.
   */
  async admitUserRequest(telegramUserId: string): Promise<boolean> {
    if (await this.isMuted(telegramUserId)) return false;
    const window = Math.floor(this.now() / 60_000);
    const count = await this.store.increment(`spam:user:${telegramUserId}:${window}`, 60);
    if (count > BOT_USER_REQUESTS_PER_MINUTE) {
      await this.store.set(`spam:mute:${telegramUserId}`, '1', BOT_USER_MUTE_SECONDS);
      return false;
    }
    return true;
  }

  async isMuted(telegramUserId: string): Promise<boolean> {
    return (await this.store.get(`spam:mute:${telegramUserId}`)) !== null;
  }

  /** « Rescan » : 1 par minute et par token (aligné sur le cache de 60 s de l'API). */
  tryRescan(mint: string): Promise<boolean> {
    return this.store.setIfAbsent(`rescan:${mint}`, '1', BOT_RESCAN_COOLDOWN_SECONDS);
  }

  async getCachedAdmin(chatId: string, telegramUserId: string): Promise<boolean | null> {
    const value = await this.store.get(`admin:${chatId}:${telegramUserId}`);
    return value === null ? null : value === '1';
  }

  async setCachedAdmin(chatId: string, telegramUserId: string, isAdmin: boolean): Promise<void> {
    await this.store.set(`admin:${chatId}:${telegramUserId}`, isAdmin ? '1' : '0', BOT_ADMIN_CACHE_SECONDS);
  }

  /** `file_id` Telegram de l'image OG déjà envoyée (propre à ce bot, jamais partagé entre environnements). */
  getOgFileId(mint: string, etag: string): Promise<string | null> {
    return this.store.get(`og:${mint}:${shortHash(etag)}`);
  }

  async setOgFileId(mint: string, etag: string, fileId: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(fileId)) return;
    await this.store.set(`og:${mint}:${shortHash(etag)}`, fileId, BOT_FILE_ID_CACHE_SECONDS);
  }
}
