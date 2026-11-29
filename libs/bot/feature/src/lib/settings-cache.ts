import type { BotStateStore, RaijinApi } from '@raijin/bot-data-access';
import {
  botAccountSchema,
  botChatSchema,
  type BotAccount,
  type BotChat,
  type BotChatType,
} from '@raijin/shared-contracts';

/**
 * Compte Telegram en cache : sert surtout la langue de chaque réponse privée. Tout affichage de l'état de liaison relit
 * l'API (`{ fresh: true }` : /start, /unlink, quota épuisé) ; /watch, /watchlist, /alerts sont tranchés par l'API, et
 * sa réponse `BOT_ACCOUNT_NOT_LINKED` retire l'entrée (déliaison depuis l'app ou compte Raijin supprimé).
 */
export const BOT_ACCOUNT_CACHE_SECONDS = 120;
/** Réglages de groupe en cache : seul le bot les modifie (`/lang`, `/autoscan`), le cache suit. */
export const BOT_CHAT_CACHE_SECONDS = 300;

/**
 * Caches du compte et des réglages de groupe au-dessus du `BotStateStore` (Redis du bot). Évite un
 * appel à l'API à chaque message ; toute écriture du bot rafraîchit l'entrée. Les valeurs relues
 * sont revalidées par les contrats (un cache corrompu est ignoré).
 */
export class SettingsCache {
  constructor(
    private readonly store: BotStateStore,
    private readonly api: RaijinApi,
  ) {}

  async account(telegramUserId: string, languageCode: string | undefined, options: { fresh?: boolean } = {}): Promise<BotAccount> {
    if (!options.fresh) {
      const cached = await this.read(`acct:${telegramUserId}`, botAccountSchema);
      if (cached) return cached;
    }
    const account = await this.api.upsertAccount(telegramUserId, languageCode ? { languageCode: languageCode.slice(0, 35) } : {});
    await this.rememberAccount(account);
    return account;
  }

  async rememberAccount(account: BotAccount): Promise<void> {
    await this.store.set(`acct:${account.telegramUserId}`, JSON.stringify(account), BOT_ACCOUNT_CACHE_SECONDS);
  }

  async forgetAccount(telegramUserId: string): Promise<void> {
    await this.store.delete(`acct:${telegramUserId}`);
  }

  async chat(chatId: string, type: BotChatType): Promise<BotChat> {
    const cached = await this.read(`chat:${chatId}`, botChatSchema);
    if (cached) return cached;
    const chat = await this.api.upsertChat(chatId, { type });
    await this.rememberChat(chat);
    return chat;
  }

  async rememberChat(chat: BotChat): Promise<void> {
    await this.store.set(`chat:${chat.chatId}`, JSON.stringify(chat), BOT_CHAT_CACHE_SECONDS);
  }

  async forgetChat(chatId: string): Promise<void> {
    await this.store.delete(`chat:${chatId}`);
  }

  private async read<T>(key: string, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }): Promise<T | null> {
    const raw = await this.store.get(key);
    if (!raw) return null;
    try {
      const parsed = schema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
}
