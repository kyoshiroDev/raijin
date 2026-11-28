import { summarizeError, type TelegramSendResult, type TelegramTarget } from '@raijin/bot-data-access';
import type { Api, InlineKeyboard, InputFile } from 'grammy';
import type { Message } from 'grammy/types';
import type { BotDeps, RaijinChat } from './bot-deps';
import type { SettingsCache } from './settings-cache';

export interface SendOptions {
  readonly keyboard?: InlineKeyboard;
  /** Message auquel répondre (groupe) ; envoyé quand même s'il a disparu. */
  readonly replyTo?: number;
}

/**
 * Envois du bot, tous par `TelegramSender` (limites par chat et globale, 429, 403) et toujours en
 * `parse_mode: "HTML"` avec un texte produit par `libs/bot/i18n` (paramètres échappés). Aperçus de
 * liens désactivés. Un 403 en groupe (bot retiré) marque le chat `left`.
 */
export class Messenger {
  constructor(
    private readonly deps: BotDeps,
    private readonly cache: SettingsCache,
  ) {}

  target(chat: RaijinChat): TelegramTarget {
    return { chatId: chat.id, chatType: chat.type };
  }

  async text(api: Api, chat: RaijinChat, html: string, options: SendOptions = {}): Promise<Message.TextMessage | null> {
    return this.unwrap(
      chat,
      'sendMessage',
      await this.deps.sender.send(this.target(chat), () =>
        api.sendMessage(chat.id, html, {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          ...(options.keyboard ? { reply_markup: options.keyboard } : {}),
          ...(options.replyTo ? { reply_parameters: { message_id: options.replyTo, allow_sending_without_reply: true } } : {}),
        }),
      ),
    );
  }

  async photo(api: Api, chat: RaijinChat, photo: InputFile | string, caption: string, options: SendOptions = {}): Promise<Message.PhotoMessage | null | 'failed'> {
    const result = await this.deps.sender.send(this.target(chat), () =>
      api.sendPhoto(chat.id, photo, {
        caption,
        parse_mode: 'HTML',
        ...(options.keyboard ? { reply_markup: options.keyboard } : {}),
        ...(options.replyTo ? { reply_parameters: { message_id: options.replyTo, allow_sending_without_reply: true } } : {}),
      }),
    );
    // Photo refusée (400 : fichier invalide, file_id expiré) : l'appelant se replie sur le texte.
    if (!result.ok && result.reason === 'failed') return 'failed';
    return this.unwrap(chat, 'sendPhoto', result);
  }

  async edit(api: Api, chat: RaijinChat, messageId: number, html: string, keyboard?: InlineKeyboard): Promise<boolean> {
    const result = await this.deps.sender.send(this.target(chat), () =>
      api.editMessageText(chat.id, messageId, html, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(keyboard ? { reply_markup: keyboard } : {}),
      }),
    );
    return this.unwrap(chat, 'editMessageText', result) !== null;
  }

  async remove(api: Api, chat: RaijinChat, messageId: number): Promise<void> {
    await this.deps.sender.send(this.target(chat), () => api.deleteMessage(chat.id, messageId), 'action');
  }

  async typing(api: Api, chat: RaijinChat): Promise<void> {
    await this.deps.sender.send(this.target(chat), () => api.sendChatAction(chat.id, 'typing'), 'action');
  }

  /** Réponse à un bouton : texte brut (Telegram n'interprète pas le HTML ici), 200 caractères au plus. */
  async answerCallback(api: Api, chat: RaijinChat, callbackQueryId: string, text?: string, alert = false): Promise<void> {
    await this.deps.sender.send(
      this.target(chat),
      () => api.answerCallbackQuery(callbackQueryId, text ? { text: text.slice(0, 200), show_alert: alert } : {}),
      'action',
    );
  }

  private async unwrap<T>(chat: RaijinChat, method: string, result: TelegramSendResult<T>): Promise<T | null> {
    if (result.ok) return result.value;
    if (result.reason === 'blocked' && chat.kind === 'group') {
      // Bot retiré du groupe ou privé de parole : plus aucun envoi vers ce chat.
      await this.deps.api.upsertChat(chat.id, { type: chat.type, status: 'left' }).catch(() => undefined);
      await this.cache.forgetChat(chat.id).catch(() => undefined);
    }
    const code = result.reason === 'failed' ? (result.errorCode ?? 'none') : result.reason === 'retry' ? `retry ${result.retryAfterSeconds}s` : 'blocked';
    this.deps.logger.warn(`envoi refusé method=${method} reason=${result.reason} code=${code}`);
    return null;
  }
}

/** Journalise une erreur sans son message (qui peut contenir l'URL de la Bot API, donc le token). */
export function describeError(error: unknown): string {
  const summary = summarizeError(error);
  return `${summary.kind}:${summary.code}${summary.method ? `:${summary.method}` : ''}`;
}
