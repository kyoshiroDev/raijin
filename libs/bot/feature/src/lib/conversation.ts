import { t, tPlain } from '@raijin/bot-i18n';
import { hostileText, parseCallbackData, parseLinkCallbackData, trustedHtml, type LinkCallback } from '@raijin/bot-util';
import { BOT_MASKED_EMAIL_MAX_LENGTH, type BotLang, type BotScanTrigger } from '@raijin/shared-contracts';
import { Composer } from 'grammy';
import type { Message, MessageEntity } from 'grammy/types';
import { runAnalysis } from './analysis';
import { committedWrite, type RaijinContext } from './bot-deps';
import { admit, forgetStaleAccount, replyLinkError, watchErrorText } from './commands';
import { describeError } from './messenger';
import { mintFrom, type BotToolkit } from './toolkit';

/** Le message mentionne-t-il le bot (`@RaijinShieldBot`, casse indifférente) ? */
export function mentionsBot(message: Pick<Message, 'text' | 'entities'>, username: string): boolean {
  const text = message.text ?? '';
  const target = `@${username}`.toLowerCase();
  return (message.entities ?? []).some(
    (entity: MessageEntity) => entity.type === 'mention' && text.slice(entity.offset, entity.offset + entity.length).toLowerCase() === target,
  );
}

/**
 * Messages hors commandes (docs/BOT.md §5 et §8). Privé : une adresse collée vaut `/scan`. Groupe
 * (mode confidentialité conservé) : mention du bot, réponse à un message du bot, ou `/autoscan on`.
 * Un message de groupe sans adresse ni mention est ignoré sans aucun appel à l'API.
 */
function textMessages(toolkit: BotToolkit): Composer<RaijinContext> {
  const composer = new Composer<RaijinContext>();
  composer.on('message:text', async (ctx) => {
    const message = ctx.msg;
    // Commande inconnue ou adressée à un autre bot : rien à faire.
    if (message.text.startsWith('/')) return;
    const found = mintFrom(message.text, message.entities);
    const chat = ctx.raijin.chat;

    if (chat.kind === 'private') {
      ctx.raijin.kind = 'paste';
      if (!(await admit(toolkit, ctx))) return;
      if (!found) {
        ctx.raijin.outcome = 'invalid';
        await toolkit.reply(ctx, 'scan.invalid');
        return;
      }
      await runAnalysis(toolkit, ctx, { mint: found.address, trigger: 'paste' });
      return;
    }

    const mentioned = mentionsBot(message, toolkit.deps.config.telegram.username);
    const replyToBot = message.reply_to_message?.from?.id === ctx.me.id;
    let trigger: BotScanTrigger | null = mentioned ? 'mention' : replyToBot ? 'reply' : null;
    if (!found) {
      if (mentioned) {
        ctx.raijin.kind = 'mention';
        if (!(await admit(toolkit, ctx))) return;
        ctx.raijin.outcome = 'usage';
        await toolkit.reply(ctx, 'scan.usage');
      }
      return;
    }
    if (trigger === null) {
      const settings = await toolkit.cache.chat(chat.id, chat.type);
      if (!settings.autoscan) return;
      trigger = 'autoscan';
    }
    ctx.raijin.kind = trigger;
    if (!(await admit(toolkit, ctx))) return;
    await runAnalysis(toolkit, ctx, { mint: found.address, trigger });
  });
  return composer;
}

/**
 * Boutons « Confirmer » / « Annuler » d'une liaison (`/start link_<code>`) : privé seulement, rendus par l'état du bot
 * uniquement à l'utilisateur et au chat qui ont ouvert le lien, à usage unique, 5 min au plus. Le code de liaison n'est
 * consommé (`POST links`) qu'ici, après « Confirmer ». Tout appui passe d'abord par un plafond dédié (`admitLinkCallback`) ;
 * seuls les jetons invalides passent ensuite par l'anti-spam (`admit`).
 */
async function linkCallback(toolkit: BotToolkit, ctx: RaijinContext, lang: BotLang, callback: LinkCallback, answer: (text?: string, alert?: boolean) => Promise<void>): Promise<void> {
  ctx.raijin.kind = `callback:${callback.action}`;
  const chat = ctx.raijin.chat;
  const userId = ctx.raijin.userId;
  if (chat.kind !== 'private' || !userId) {
    ctx.raijin.outcome = 'invalid';
    return answer(tPlain(lang, 'callback.invalid'));
  }
  // Plafond dédié (10 appuis/min/utilisateur) avant toute recherche du jeton : au-delà, réponse vide sans lire Redis.
  if (!(await toolkit.deps.state.admitLinkCallback(userId))) {
    ctx.raijin.outcome = 'muted';
    return answer();
  }
  // Jeton valide : la demande a déjà été comptée au `/start link_<code>` qui l'a créé (un jeton au plus par `/start`,
  // usage unique) ; elle n'est ni recomptée ni bloquée par le silence (docs/BOT.md §8, décision D2 de docs/REVIEW.md).
  const pending = await toolkit.deps.state.takeLinkConfirmation(callback.nonce, { telegramUserId: userId, chatId: chat.id });
  if (!pending) {
    // Jeton inconnu, expiré, déjà utilisé ou d'un autre utilisateur : compté, et ignoré sans réponse en cas de rafale.
    if (!(await admit(toolkit, ctx))) return answer();
    ctx.raijin.outcome = 'expired';
    return answer(tPlain(lang, 'link.confirm_expired'), true);
  }
  const messageId = ctx.callbackQuery?.message?.message_id;
  // Remplace le message de confirmation (boutons retirés) ; à défaut, nouveau message.
  const show = async (html: string): Promise<void> => {
    if (messageId !== undefined && (await toolkit.messenger.edit(ctx.api, chat, messageId, html))) return;
    await toolkit.replyHtml(ctx, html);
  };
  if (callback.action === 'link_cancel') {
    ctx.raijin.outcome = 'cancelled';
    await answer();
    await show(t(lang, 'link.cancelled'));
    return;
  }
  await answer();
  try {
    // L'e-mail masqué n'est ni mis en cache ni journalisé : il rappelle quel compte vient d'être relié (/unlink sinon).
    const { maskedEmail, ...account } = await committedWrite(ctx, toolkit.deps.api.link({ code: pending.code, telegramUserId: userId }));
    await toolkit.cache.rememberAccount(account);
    ctx.raijin.outcome = 'linked';
    await show(t(account.lang, 'link.success', { email: hostileText(maskedEmail, BOT_MASKED_EMAIL_MAX_LENGTH) ?? trustedHtml('***') }));
  } catch (error) {
    if (!(await replyLinkError(toolkit, ctx, lang, error))) throw error;
  }
}

/** Boutons « Watch » (`w:<mint>`), « Rescan » (`r:<mint>`, 1 par minute et par token) et confirmation de liaison. */
function callbacks(toolkit: BotToolkit): Composer<RaijinContext> {
  const composer = new Composer<RaijinContext>();
  composer.on('callback_query:data', async (ctx) => {
    const query = ctx.callbackQuery;
    const chat = ctx.raijin.chat;
    const lang = await ctx.raijin.lang();
    const answer = (text?: string, alert = false) => toolkit.messenger.answerCallback(ctx.api, chat, query.id, text, alert);
    const link = parseLinkCallbackData(query.data);
    if (link) return linkCallback(toolkit, ctx, lang, link, answer);
    const callback = parseCallbackData(query.data);
    if (!callback) {
      ctx.raijin.kind = 'callback';
      ctx.raijin.outcome = 'invalid';
      await answer(tPlain(lang, 'callback.invalid'));
      return;
    }
    ctx.raijin.kind = `callback:${callback.action}`;
    const userId = ctx.raijin.userId;
    if (!userId) return answer();
    if (!(await admit(toolkit, ctx))) return answer();

    if (callback.action === 'watch') {
      try {
        const { created } = await committedWrite(ctx, toolkit.deps.api.addWatch(userId, callback.mint));
        ctx.raijin.outcome = created ? 'added' : 'already';
        await answer(tPlain(lang, created ? 'watch.added' : 'watch.already'));
      } catch (error) {
        await forgetStaleAccount(toolkit, ctx, error);
        const key = watchErrorText(error);
        ctx.raijin.outcome = key ? 'refused' : 'error';
        if (!key) toolkit.deps.logger.warn(`suivi en échec ${describeError(error)}`);
        await answer(tPlain(lang, key ?? 'error.generic'), true);
      }
      return;
    }

    if (!(await toolkit.deps.state.tryRescan(callback.mint))) {
      ctx.raijin.outcome = 'cooldown';
      await answer(tPlain(lang, 'scan.rescan_cooldown'));
      return;
    }
    await answer();
    await runAnalysis(toolkit, ctx, { mint: callback.mint, trigger: 'rescan' });
  });
  return composer;
}

const PRESENT = new Set(['member', 'administrator', 'creator', 'restricted']);
const GONE = new Set(['left', 'kicked']);

/**
 * Présence du bot (`my_chat_member`) : ajout à un groupe → réglages créés, accueil en 3 lignes,
 * `bot_group_added` ; retrait → chat `left`, `bot_group_removed`. Le titre du groupe n'est jamais lu.
 */
function membership(toolkit: BotToolkit): Composer<RaijinContext> {
  const composer = new Composer<RaijinContext>();
  composer.on('my_chat_member', async (ctx) => {
    const update = ctx.myChatMember;
    const chat = ctx.raijin.chat;
    const before = update.old_chat_member.status;
    const after = update.new_chat_member.status;
    if (chat.kind === 'private') {
      ctx.raijin.kind = 'member:private';
      // Bot bloqué par l'utilisateur : alertes coupées (compte lié seulement).
      if (after === 'kicked' && ctx.raijin.userId) {
        await committedWrite(ctx, toolkit.deps.api.updateAccount(ctx.raijin.userId, { alertsEnabled: false })).catch(() => undefined);
        ctx.raijin.outcome = 'blocked';
      }
      return;
    }
    if (GONE.has(before) && PRESENT.has(after)) {
      ctx.raijin.kind = 'member:added';
      await toolkit.cache.rememberChat(await committedWrite(ctx, toolkit.deps.api.upsertChat(chat.id, { type: chat.type, status: 'member' })));
      await toolkit.deps.api.sendEvent({ type: 'bot_group_added', properties: {} }).catch(() => undefined);
      await toolkit.reply(ctx, 'group.welcome');
      ctx.raijin.outcome = 'welcome';
    } else if (PRESENT.has(before) && GONE.has(after)) {
      ctx.raijin.kind = 'member:removed';
      await committedWrite(ctx, toolkit.deps.api.upsertChat(chat.id, { type: chat.type, status: 'left' }));
      await toolkit.cache.forgetChat(chat.id);
      await toolkit.deps.api.sendEvent({ type: 'bot_group_removed', properties: {} }).catch(() => undefined);
      ctx.raijin.outcome = 'left';
    } else {
      ctx.raijin.kind = 'member:changed';
      // Promotion ou rétrogradation : le cache d'admin et des réglages repart de l'API.
      await toolkit.cache.forgetChat(chat.id);
    }
  });
  return composer;
}

export function conversationComposers(toolkit: BotToolkit): Composer<RaijinContext>[] {
  return [textMessages(toolkit), callbacks(toolkit), membership(toolkit)];
}
