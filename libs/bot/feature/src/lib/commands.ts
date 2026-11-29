import { t, tPlain, type BotTextKey } from '@raijin/bot-i18n';
import {
  buildAppPageUrl,
  buildBotDeepLink,
  cleanHostileText,
  encodeLinkCallbackData,
  hostileText,
  htmlText,
  parseStartPayload,
  trustedHtml,
  type StartPayload,
} from '@raijin/bot-util';
import { BOT_LANGS, BOT_MASKED_EMAIL_MAX_LENGTH, BOT_UNLINKED_ANALYSES_PER_DAY, type BotAccount, type BotLang } from '@raijin/shared-contracts';
import { truncateMiddle } from '@raijin/shared-util';
import { Composer, InlineKeyboard } from 'grammy';
import { runAnalysis } from './analysis';
import { committedWrite, type RaijinContext } from './bot-deps';
import { describeError } from './messenger';
import { apiErrorCode, mintFrom, parseSwitch, type BotToolkit } from './toolkit';

/** Tokens suivis listés au plus par `/watchlist` (le reste est dans l'app). */
export const WATCHLIST_MAX_ITEMS = 15;

const WATCH_ERROR_TEXT: Readonly<Record<string, BotTextKey>> = {
  BOT_ACCOUNT_NOT_LINKED: 'account.not_linked',
  WATCH_LIMIT_REACHED: 'watch.limit',
  AUTH_EMAIL_NOT_VERIFIED: 'watch.email_unverified',
  WATCH_NOT_FOUND: 'watch.not_watched',
  MINT_INVALID: 'scan.invalid',
};

/** Texte d'une erreur de suivi ; `null` pour une erreur inattendue (message générique). */
export function watchErrorText(error: unknown): BotTextKey | null {
  const code = apiErrorCode(error);
  return (code && WATCH_ERROR_TEXT[code]) || null;
}

function privateOnly(toolkit: BotToolkit) {
  return async (ctx: RaijinContext, next: () => Promise<void>): Promise<void> => {
    if (ctx.raijin.chat.kind === 'private') return next();
    ctx.raijin.outcome = 'private_only';
    await toolkit.reply(ctx, 'chat.private_only');
  };
}

/** Anti-spam : au-delà de 5 demandes par minute, l'utilisateur est ignoré 10 min, sans réponse. */
export async function admit(toolkit: BotToolkit, ctx: RaijinContext): Promise<boolean> {
  const userId = ctx.raijin.userId;
  if (!userId) return false;
  if (await toolkit.deps.state.admitUserRequest(userId)) return true;
  ctx.raijin.outcome = 'muted';
  return false;
}

/**
 * L'API a répondu « compte non lié » (délié depuis l'app, compte Raijin supprimé) : l'entrée `acct:<tg>` du cache est
 * périmée, elle est retirée pour que le bot n'affiche plus « lié ».
 */
export async function forgetStaleAccount(toolkit: BotToolkit, ctx: RaijinContext, error: unknown): Promise<void> {
  if (apiErrorCode(error) !== 'BOT_ACCOUNT_NOT_LINKED' || !ctx.raijin.userId) return;
  await toolkit.cache.forgetAccount(ctx.raijin.userId).catch(() => undefined);
}

function lowerArg(ctx: RaijinContext): string {
  return typeof ctx.match === 'string' ? ctx.match.trim().toLowerCase() : '';
}

function startKeyboard(toolkit: BotToolkit, lang: BotLang, account: BotAccount, payload: StartPayload): InlineKeyboard {
  const { appUrl } = toolkit.deps.config.links;
  // D1 : un `ref_<code>` devient la campagne UTM des liens d'inscription (aucun programme de parrainage en v1).
  const campaign = payload.kind === 'ref' ? (`ref_${payload.code}` as const) : 'private';
  const keyboard = new InlineKeyboard().url(toolkit.label(lang, 'button.open_app'), buildAppPageUrl(appUrl, 'home', campaign));
  if (!account.linked) {
    keyboard
      .row()
      .url(toolkit.label(lang, 'button.create_account'), buildAppPageUrl(appUrl, 'signup', campaign))
      .url(toolkit.label(lang, 'button.sign_in'), buildAppPageUrl(appUrl, 'login', campaign));
  }
  return keyboard.row().url(toolkit.label(lang, 'button.add_to_group'), buildBotDeepLink(toolkit.deps.config.telegram.username, undefined, 'startgroup'));
}

async function sendStartEvent(toolkit: BotToolkit, payload: StartPayload['kind'], lang: BotLang): Promise<void> {
  await toolkit.deps.api.sendEvent({ type: 'bot_start', properties: { payload, lang } }).catch((error: unknown) => {
    toolkit.deps.logger.warn(`événement bot_start perdu ${describeError(error)}`);
  });
}

/** Longueur de l'e-mail masqué dans le libellé du bouton « Confirmer » (le message porte l'e-mail complet). */
const LINK_BUTTON_EMAIL_MAX_LENGTH = 32;

function linkConfirmKeyboard(toolkit: BotToolkit, lang: BotLang, maskedEmail: string, nonce: string): InlineKeyboard {
  // Libellé de bouton : texte brut (Telegram n'y lit pas le HTML), donnée hostile nettoyée et tronquée.
  const email = cleanHostileText(maskedEmail, LINK_BUTTON_EMAIL_MAX_LENGTH) ?? '***';
  return new InlineKeyboard()
    .text(tPlain(lang, 'button.link_confirm', { email }), encodeLinkCallbackData({ action: 'link_confirm', nonce }))
    .row()
    .text(toolkit.label(lang, 'button.link_cancel'), encodeLinkCallbackData({ action: 'link_cancel', nonce }));
}

/** Refus de liaison connus (code invalide, Telegram déjà lié) : message dédié ; `false` pour une erreur inattendue. */
export async function replyLinkError(toolkit: BotToolkit, ctx: RaijinContext, lang: BotLang, error: unknown): Promise<boolean> {
  const code = apiErrorCode(error);
  if (code === 'BOT_LINK_CODE_INVALID' || code === 'VALIDATION_FAILED') {
    ctx.raijin.outcome = 'link_invalid';
    await toolkit.replyHtml(ctx, t(lang, 'link.invalid'), toolkit.linkAccountKeyboard(lang, ctx));
    return true;
  }
  if (code === 'BOT_ACCOUNT_ALREADY_LINKED') {
    ctx.raijin.outcome = 'already_linked';
    await toolkit.replyHtml(ctx, t(lang, 'link.already_linked'));
    return true;
  }
  return false;
}

/** `/start` : accueil, liaison (`link_<code>`, avec confirmation), parrainage mesuré (`ref_<code>`). */
function startCommand(toolkit: BotToolkit): Composer<RaijinContext> {
  const composer = new Composer<RaijinContext>();
  composer.command('start', async (ctx) => {
    ctx.raijin.kind = 'start';
    if (ctx.raijin.chat.kind === 'group') {
      await toolkit.reply(ctx, 'group.welcome');
      return;
    }
    const userId = ctx.raijin.userId;
    if (!userId) return;
    // Le code de liaison n'est jamais journalisé : seule la nature de la charge utile l'est.
    const payload = parseStartPayload(typeof ctx.match === 'string' ? ctx.match : '');
    ctx.raijin.kind = `start:${payload.kind}`;

    if (payload.kind === 'link') {
      // Liaison en deux temps : aperçu (code non consommé), puis boutons « Confirmer » / « Annuler ». Un lien
      // `link_<code>` d'un autre compte qu'on m'aurait fait ouvrir ne lie donc rien sans mon accord explicite.
      if (ctx.raijin.chat.kind !== 'private') return;
      // Anti-spam avant l'aperçu : chaque `/start link_<code>` interroge l'API (tentatives de code bornées).
      if (!(await admit(toolkit, ctx))) return;
      await toolkit.cache.account(userId, ctx.raijin.languageCode, { fresh: true });
      const lang = await ctx.raijin.lang();
      try {
        // L'e-mail masqué n'est ni mis en cache ni journalisé ; donnée hostile : nettoyée, tronquée, échappée.
        const preview = await toolkit.deps.api.previewLink({ code: payload.code, telegramUserId: userId });
        const nonce = await toolkit.deps.state.createLinkConfirmation(
          { code: payload.code, telegramUserId: userId, chatId: ctx.raijin.chat.id },
          Date.parse(preview.expiresAt),
        );
        ctx.raijin.outcome = 'confirm';
        await toolkit.replyHtml(
          ctx,
          t(lang, 'link.confirm', { email: hostileText(preview.maskedEmail, BOT_MASKED_EMAIL_MAX_LENGTH) ?? trustedHtml('***') }),
          linkConfirmKeyboard(toolkit, lang, preview.maskedEmail, nonce),
        );
      } catch (error) {
        if (!(await replyLinkError(toolkit, ctx, lang, error))) throw error;
      }
      await sendStartEvent(toolkit, 'link', lang);
      return;
    }

    const account =
      payload.kind === 'ref'
        ? await committedWrite(
            ctx,
            toolkit.deps.api.upsertAccount(userId, {
              ...(ctx.raijin.languageCode ? { languageCode: ctx.raijin.languageCode.slice(0, 35) } : {}),
              refCode: payload.code,
            }),
          )
        : await toolkit.cache.account(userId, ctx.raijin.languageCode, { fresh: true });
    await toolkit.cache.rememberAccount(account);
    const lang = account.lang;
    const second = account.linked ? t(lang, 'start.linked') : t(lang, 'start.unlinked', { limit: BOT_UNLINKED_ANALYSES_PER_DAY });
    await toolkit.replyHtml(ctx, `${t(lang, 'start.welcome')}\n\n${second}`, startKeyboard(toolkit, lang, account, payload));
    await sendStartEvent(toolkit, payload.kind, lang);
  });
  return composer;
}

/** `/scan <adresse ou lien>` (privé et groupe). */
function scanCommand(toolkit: BotToolkit): Composer<RaijinContext> {
  const composer = new Composer<RaijinContext>();
  composer.command('scan', async (ctx) => {
    ctx.raijin.kind = 'scan';
    if (!(await admit(toolkit, ctx))) return;
    const arg = typeof ctx.match === 'string' ? ctx.match : '';
    if (arg.trim() === '') {
      ctx.raijin.outcome = 'usage';
      await toolkit.reply(ctx, 'scan.usage');
      return;
    }
    const found = mintFrom(arg, ctx.msg?.entities);
    if (!found) {
      ctx.raijin.outcome = 'invalid';
      await toolkit.reply(ctx, 'scan.invalid');
      return;
    }
    await runAnalysis(toolkit, ctx, { mint: found.address, trigger: 'command' });
  });
  return composer;
}

/** `/watch`, `/unwatch`, `/watchlist` : privé seulement, compte lié requis (l'API le vérifie). */
function watchCommands(toolkit: BotToolkit): Composer<RaijinContext> {
  const composer = new Composer<RaijinContext>();
  const guard = privateOnly(toolkit);

  const replyWatchError = async (ctx: RaijinContext, error: unknown): Promise<void> => {
    await forgetStaleAccount(toolkit, ctx, error);
    const key = watchErrorText(error);
    if (!key) throw error;
    ctx.raijin.outcome = apiErrorCode(error)?.toLowerCase() ?? 'error';
    const lang = await ctx.raijin.lang();
    await toolkit.reply(ctx, key, undefined, key === 'account.not_linked' ? toolkit.linkAccountKeyboard(lang, ctx) : undefined);
  };

  composer.command(['watch', 'unwatch'], guard, async (ctx) => {
    const command = ctx.msg?.text?.startsWith('/unwatch') ? 'unwatch' : 'watch';
    ctx.raijin.kind = command;
    const userId = ctx.raijin.userId;
    if (!userId) return;
    const found = mintFrom(typeof ctx.match === 'string' ? ctx.match : '', ctx.msg?.entities);
    if (!found) {
      ctx.raijin.outcome = 'usage';
      await toolkit.reply(ctx, command === 'watch' ? 'watch.usage' : 'unwatch.usage');
      return;
    }
    try {
      if (command === 'watch') {
        const { created } = await committedWrite(ctx, toolkit.deps.api.addWatch(userId, found.address));
        ctx.raijin.outcome = created ? 'added' : 'already';
        await toolkit.reply(ctx, created ? 'watch.added' : 'watch.already');
      } else {
        await committedWrite(ctx, toolkit.deps.api.removeWatch(userId, found.address));
        ctx.raijin.outcome = 'removed';
        await toolkit.reply(ctx, 'watch.removed');
      }
    } catch (error) {
      await replyWatchError(ctx, error);
    }
  });

  composer.command('watchlist', guard, async (ctx) => {
    ctx.raijin.kind = 'watchlist';
    const userId = ctx.raijin.userId;
    if (!userId) return;
    const lang = await ctx.raijin.lang();
    let list;
    try {
      list = await toolkit.deps.api.listWatches(userId);
    } catch (error) {
      await replyWatchError(ctx, error);
      return;
    }
    if (list.items.length === 0) {
      ctx.raijin.outcome = 'empty';
      await toolkit.reply(ctx, 'watch.list_empty');
      return;
    }
    const lines = [t(lang, 'watch.list_header', { count: list.items.length })];
    for (const watch of list.items.slice(0, WATCHLIST_MAX_ITEMS)) {
      // Nom et symbole : données hostiles (nettoyées, tronquées puis échappées).
      const token = hostileText(watch.token?.symbol ? `${watch.token.name ?? ''} $${watch.token.symbol}` : watch.token?.name) ?? trustedHtml(t(lang, 'caption.unknown_token'));
      lines.push(t(lang, 'watch.list_item', { token, address: htmlText(truncateMiddle(watch.mint)) }));
    }
    if (list.items.length > WATCHLIST_MAX_ITEMS) lines.push(t(lang, 'watch.list_more', { count: list.items.length - WATCHLIST_MAX_ITEMS }));
    ctx.raijin.outcome = 'ok';
    await toolkit.replyHtml(ctx, lines.join('\n'), toolkit.appButton(lang, 'button.open_app', 'account', 'private'));
  });
  return composer;
}

/** `/alerts on|off`, `/unlink` et `/forget` : privé seulement. */
function accountCommands(toolkit: BotToolkit): Composer<RaijinContext> {
  const composer = new Composer<RaijinContext>();
  const guard = privateOnly(toolkit);

  composer.command('alerts', guard, async (ctx) => {
    ctx.raijin.kind = 'alerts';
    const userId = ctx.raijin.userId;
    if (!userId) return;
    const enabled = parseSwitch(lowerArg(ctx));
    if (enabled === null) {
      ctx.raijin.outcome = 'usage';
      await toolkit.reply(ctx, 'alerts.usage');
      return;
    }
    try {
      const account = await committedWrite(ctx, toolkit.deps.api.updateAccount(userId, { alertsEnabled: enabled }));
      await toolkit.cache.rememberAccount(account);
      ctx.raijin.outcome = enabled ? 'on' : 'off';
      await toolkit.reply(ctx, enabled ? 'alerts.on' : 'alerts.off');
    } catch (error) {
      if (apiErrorCode(error) !== 'BOT_ACCOUNT_NOT_LINKED') throw error;
      await forgetStaleAccount(toolkit, ctx, error);
      ctx.raijin.outcome = 'not_linked';
      const lang = await ctx.raijin.lang();
      await toolkit.reply(ctx, 'account.not_linked', undefined, toolkit.linkAccountKeyboard(lang, ctx));
    }
  });

  composer.command('unlink', guard, async (ctx) => {
    ctx.raijin.kind = 'unlink';
    const userId = ctx.raijin.userId;
    if (!userId) return;
    const account = await toolkit.cache.account(userId, ctx.raijin.languageCode, { fresh: true });
    if (!account.linked) {
      ctx.raijin.outcome = 'not_linked';
      await toolkit.reply(ctx, 'unlink.not_linked');
      return;
    }
    await committedWrite(ctx, toolkit.deps.api.unlink(userId));
    await toolkit.cache.rememberAccount({ ...account, linked: false, plan: null, trialActive: false, alertsEnabled: false });
    ctx.raijin.outcome = 'unlinked';
    await toolkit.reply(ctx, 'unlink.done');
  });

  // `/forget` : données Telegram effacées côté API (compte, langue, liaison, alertes en attente), caches du bot vidés.
  composer.command('forget', guard, async (ctx) => {
    ctx.raijin.kind = 'forget';
    const userId = ctx.raijin.userId;
    if (!userId) return;
    // La langue est lue avant l'effacement : la réponse part dans la langue de l'utilisateur.
    const lang = await ctx.raijin.lang();
    await committedWrite(ctx, toolkit.deps.api.forgetAccount(userId));
    await toolkit.cache.forgetAccount(userId);
    ctx.raijin.outcome = 'forgotten';
    await toolkit.replyHtml(ctx, t(lang, 'forget.done'));
  });
  return composer;
}

/** `/lang en|fr` (privé ; admins en groupe) et `/autoscan on|off` (admins de groupe). */
function settingsCommands(toolkit: BotToolkit): Composer<RaijinContext> {
  const composer = new Composer<RaijinContext>();

  composer.command('lang', async (ctx) => {
    ctx.raijin.kind = 'lang';
    const userId = ctx.raijin.userId;
    if (!userId) return;
    const arg = lowerArg(ctx);
    const lang = (BOT_LANGS as readonly string[]).includes(arg) ? (arg as BotLang) : null;
    const chat = ctx.raijin.chat;
    if (chat.kind === 'group' && !(await toolkit.isGroupAdmin(ctx))) {
      ctx.raijin.outcome = 'not_admin';
      await toolkit.reply(ctx, 'chat.admin_only');
      return;
    }
    if (!lang) {
      ctx.raijin.outcome = 'usage';
      await toolkit.reply(ctx, 'lang.usage');
      return;
    }
    if (chat.kind === 'group') {
      await toolkit.cache.rememberChat(await committedWrite(ctx, toolkit.deps.api.upsertChat(chat.id, { type: chat.type, lang })));
    } else {
      await toolkit.cache.rememberAccount(await committedWrite(ctx, toolkit.deps.api.updateAccount(userId, { lang })));
    }
    ctx.raijin.outcome = lang;
    await toolkit.replyHtml(ctx, t(lang, 'lang.set'));
  });

  composer.command('autoscan', async (ctx) => {
    ctx.raijin.kind = 'autoscan';
    const chat = ctx.raijin.chat;
    if (chat.kind !== 'group') {
      ctx.raijin.outcome = 'group_only';
      await toolkit.reply(ctx, 'chat.group_only');
      return;
    }
    if (!(await toolkit.isGroupAdmin(ctx))) {
      ctx.raijin.outcome = 'not_admin';
      await toolkit.reply(ctx, 'chat.admin_only');
      return;
    }
    const enabled = parseSwitch(lowerArg(ctx));
    if (enabled === null) {
      ctx.raijin.outcome = 'usage';
      await toolkit.reply(ctx, 'autoscan.usage');
      return;
    }
    await toolkit.cache.rememberChat(await committedWrite(ctx, toolkit.deps.api.upsertChat(chat.id, { type: chat.type, autoscan: enabled })));
    ctx.raijin.outcome = enabled ? 'on' : 'off';
    await toolkit.reply(ctx, enabled ? 'autoscan.on' : 'autoscan.off');
  });
  return composer;
}

/** `/pro` et `/help` (privé et groupe). */
function infoCommands(toolkit: BotToolkit): Composer<RaijinContext> {
  const composer = new Composer<RaijinContext>();
  composer.command('pro', async (ctx) => {
    ctx.raijin.kind = 'pro';
    const lang = await ctx.raijin.lang();
    await toolkit.reply(ctx, 'pro.text', undefined, toolkit.proKeyboard(lang, ctx));
  });
  composer.command('help', async (ctx) => {
    ctx.raijin.kind = 'help';
    const lang = await ctx.raijin.lang();
    if (ctx.raijin.chat.kind === 'group') {
      await toolkit.reply(ctx, 'help.group');
      return;
    }
    const keyboard = new InlineKeyboard().url(
      toolkit.label(lang, 'button.add_to_group'),
      buildBotDeepLink(toolkit.deps.config.telegram.username, undefined, 'startgroup'),
    );
    await toolkit.reply(ctx, 'help.private', undefined, keyboard);
  });
  return composer;
}

export function commandComposers(toolkit: BotToolkit): Composer<RaijinContext>[] {
  return [startCommand(toolkit), scanCommand(toolkit), watchCommands(toolkit), accountCommands(toolkit), settingsCommands(toolkit), infoCommands(toolkit)];
}

