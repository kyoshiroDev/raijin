import { isRaijinApiError } from '@raijin/bot-data-access';
import { t, tPlain, type BotTextKey } from '@raijin/bot-i18n';
import { buildAppPageUrl, buildProRedirectUrl, extractMintFromMessage, type BotAppPage, type MessageAddress } from '@raijin/bot-util';
import type { BotLang } from '@raijin/shared-contracts';
import { InlineKeyboard } from 'grammy';
import type { MessageEntity } from 'grammy/types';
import type { BotDeps, RaijinContext } from './bot-deps';
import { Messenger } from './messenger';
import { SettingsCache } from './settings-cache';

/** Statut d'un membre de groupe autorisé à changer `/lang` et `/autoscan`. */
const ADMIN_STATUSES = new Set(['creator', 'administrator']);

/**
 * Outils partagés des composers : envois limités, caches, textes, boutons et vérification d'admin.
 */
export class BotToolkit {
  readonly cache: SettingsCache;
  readonly messenger: Messenger;

  constructor(readonly deps: BotDeps) {
    this.cache = new SettingsCache(deps.store, deps.api);
    this.messenger = new Messenger(deps, this.cache);
  }

  /** Répond dans le chat de la mise à jour (en groupe : en réponse au message de l'utilisateur). */
  async reply(ctx: RaijinContext, key: BotTextKey, params?: Parameters<typeof t>[2], keyboard?: InlineKeyboard): Promise<number | null> {
    const lang = await ctx.raijin.lang();
    return this.replyHtml(ctx, t(lang, key, params), keyboard);
  }

  async replyHtml(ctx: RaijinContext, html: string, keyboard?: InlineKeyboard): Promise<number | null> {
    const replyTo = ctx.raijin.chat.kind === 'group' ? ctx.msg?.message_id : undefined;
    const sent = await this.messenger.text(ctx.api, ctx.raijin.chat, html, { ...(keyboard ? { keyboard } : {}), ...(replyTo ? { replyTo } : {}) });
    return sent?.message_id ?? null;
  }

  label(lang: BotLang, key: BotTextKey): string {
    return tPlain(lang, key);
  }

  appButton(lang: BotLang, key: BotTextKey, page: BotAppPage, campaign: Parameters<typeof buildAppPageUrl>[2]): InlineKeyboard {
    return new InlineKeyboard().url(this.label(lang, key), buildAppPageUrl(this.deps.config.links.appUrl, page, campaign));
  }

  /** Bouton « Relier mon compte » : écran Compte de l'app, où naît le code de liaison. */
  linkAccountKeyboard(lang: BotLang, ctx: RaijinContext): InlineKeyboard {
    return this.appButton(lang, 'button.link_account', 'account', ctx.raijin.chat.kind);
  }

  proKeyboard(lang: BotLang, ctx: RaijinContext): InlineKeyboard {
    return new InlineKeyboard().url(this.label(lang, 'button.pro'), buildProRedirectUrl(this.deps.config.links.publicApiUrl, ctx.raijin.chat.kind));
  }

  /**
   * Admin du groupe : statut `creator`/`administrator` (`getChatMember`, cache 5 min), ou message
   * envoyé au nom du groupe (admin anonyme : `sender_chat` = le groupe lui-même).
   */
  async isGroupAdmin(ctx: RaijinContext): Promise<boolean> {
    const chat = ctx.raijin.chat;
    if (ctx.msg?.sender_chat?.id !== undefined && String(ctx.msg.sender_chat.id) === chat.id) return true;
    const userId = ctx.raijin.userId;
    if (!userId) return false;
    const cached = await this.deps.state.getCachedAdmin(chat.id, userId);
    if (cached !== null) return cached;
    const result = await this.deps.sender.send(this.messenger.target(chat), () => ctx.api.getChatMember(chat.id, Number(userId)), 'action');
    if (!result.ok) return false;
    const isAdmin = ADMIN_STATUSES.has(result.value.status);
    await this.deps.state.setCachedAdmin(chat.id, userId, isAdmin);
    return isAdmin;
  }
}

/** URL des entités `text_link` (lien caché derrière un texte), examinées après le texte visible. */
export function textLinkUrls(entities: readonly MessageEntity[] | undefined): string[] {
  return (entities ?? []).flatMap((entity) => (entity.type === 'text_link' ? [entity.url] : []));
}

/** Adresse d'un argument de commande ou d'un message (liens sur liste blanche seulement). */
export function mintFrom(text: string | undefined, entities?: readonly MessageEntity[]): MessageAddress | null {
  return typeof text === 'string' ? extractMintFromMessage(text, textLinkUrls(entities)) : null;
}

/** Argument `on`/`off` (insensible à la casse), sinon `null`. */
export function parseSwitch(arg: string): boolean | null {
  const value = arg.trim().toLowerCase();
  return value === 'on' ? true : value === 'off' ? false : null;
}

export function apiErrorCode(error: unknown): string | null {
  return isRaijinApiError(error) ? error.code : null;
}
