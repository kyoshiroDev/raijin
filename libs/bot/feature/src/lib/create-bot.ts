import { hashChatId } from '@raijin/bot-data-access';
import { botCommands, botDescriptions, tPlain, t } from '@raijin/bot-i18n';
import { BOT_DEFAULT_LANG, BOT_LANGS, botLangFromLanguageCode, type BotChatType, type BotLang } from '@raijin/shared-contracts';
import { Bot, type Api, type BotError, type Transformer } from 'grammy';
import type { BotFullInfo } from 'grammy/types';
import type { BotDeps, RaijinContext, RaijinRequest } from './bot-deps';
import { commandComposers } from './commands';
import { conversationComposers } from './conversation';
import { describeError } from './messenger';
import { BotToolkit } from './toolkit';

/** Mises à jour demandées à Telegram (webhook et polling) : rien d'autre n'est reçu. */
export const BOT_ALLOWED_UPDATES = ['message', 'callback_query', 'my_chat_member'] as const;

const SUPPORTED_CHAT_TYPES: ReadonlySet<string> = new Set<BotChatType>(['private', 'group', 'supergroup']);

export interface CreateBotOptions {
  /** Identité du bot connue d'avance (tests : aucun `getMe`). */
  readonly botInfo?: BotFullInfo;
  /** Transformateurs de la Bot API (tests : faux Telegram en mémoire). */
  readonly transformers?: readonly Transformer[];
}

/**
 * Premier middleware : ignore les canaux, les types de chat inconnus et les autres bots (sauf un
 * admin anonyme, qui écrit au nom du groupe) ; pose `ctx.raijin` ; journalise le type de demande, le
 * chat haché, la durée et l'issue, jamais le contenu (docs/BOT.md §10).
 */
function requestMiddleware(toolkit: BotToolkit) {
  const { deps, cache } = toolkit;
  return async (ctx: RaijinContext, next: () => Promise<void>): Promise<void> => {
    const chat = ctx.chat;
    if (!chat || !SUPPORTED_CHAT_TYPES.has(chat.type)) return;
    const anonymousAdmin = ctx.msg?.sender_chat?.id !== undefined && ctx.msg.sender_chat.id === chat.id;
    if (ctx.from?.is_bot && !anonymousAdmin) return;
    const type = chat.type as BotChatType;
    const kind = type === 'private' ? 'private' : 'group';
    const userId = ctx.from ? String(ctx.from.id) : null;
    const languageCode = ctx.from?.language_code;
    let lang: Promise<BotLang> | undefined;
    const resolveLang = async (): Promise<BotLang> => {
      try {
        if (kind === 'private') return userId ? (await cache.account(userId, languageCode)).lang : botLangFromLanguageCode(languageCode);
        return (await cache.chat(String(chat.id), type)).lang;
      } catch {
        return kind === 'private' ? botLangFromLanguageCode(languageCode) : BOT_DEFAULT_LANG;
      }
    };
    const request: RaijinRequest = {
      chat: { id: String(chat.id), type, kind },
      userId,
      languageCode,
      lang: () => (lang ??= resolveLang()),
      kind: 'other',
      outcome: 'ok',
      committed: false,
    };
    ctx.raijin = request;
    const started = deps.now();
    try {
      await next();
    } finally {
      if (request.kind !== 'other') {
        deps.logger.log(
          `update kind=${request.kind} chat=${kind}:${hashChatId(deps.config.logSalt, request.chat.id)} ms=${deps.now() - started} result=${request.outcome}`,
        );
      }
    }
  };
}

/**
 * Doublons de livraison (renvoi de Telegram après un délai, redémarrage, deux instances) : `update_id` réservé dans
 * Redis (`SET NX EX 3600`, repli en mémoire) avant tout traitement ; un renvoi est ignoré sans réponse. Le dispatcher du
 * webhook écarte déjà les renvois vus par ce processus ; ceci couvre aussi le polling et le multi-instance.
 * Erreur qui échappe à `errorBoundary` (middleware de requête, Redis…) : réservation annulée puis erreur relancée, pour
 * qu'un renvoi soit traité et non perdu comme doublon, **seulement si aucun effet de bord n'a été enregistré**
 * (`ctx.raijin.committed` : quota décompté, suivi, liaison, réglage…), sinon le renvoi rejouerait la commande. Les
 * erreurs des commandes, rattrapées par `errorBoundary`, ne l'annulent pas : l'utilisateur a déjà reçu une réponse
 * neutre et, en webhook, Telegram a reçu un 200 et ne renvoie rien. Exporté pour les tests.
 */
export function dedupeMiddleware(deps: Pick<BotDeps, 'state' | 'logger'>) {
  return async (ctx: RaijinContext, next: () => Promise<void>): Promise<void> => {
    const updateId = ctx.update.update_id;
    if (!(await deps.state.claimUpdate(updateId))) {
      deps.logger.log('update kind=duplicate result=ignored');
      return;
    }
    try {
      await next();
    } catch (error) {
      if (!ctx.raijin?.committed) await deps.state.releaseUpdate(updateId);
      throw error;
    }
  };
}

/**
 * Bot grammY de Raijin Shield (docs/BOT.md §5) : commandes, analyses privé/groupe, boutons, présence
 * dans les groupes. Aucun bouton d'achat, aucune connexion de wallet. Le transport (polling, webhook,
 * faux serveur) est choisi par `BotRuntime`.
 */
export function createRaijinBot(deps: BotDeps, options: CreateBotOptions = {}): Bot<RaijinContext> {
  const bot = new Bot<RaijinContext>(deps.config.telegram.token.reveal(), {
    client: { apiRoot: deps.config.telegram.apiRoot },
    ...(options.botInfo ? { botInfo: options.botInfo } : {}),
  });
  for (const transformer of options.transformers ?? []) bot.api.config.use(transformer);
  const toolkit = new BotToolkit(deps);

  const onError = async (error: BotError<RaijinContext>): Promise<void> => {
    const ctx = error.ctx;
    deps.logger.error(`mise à jour en échec ${describeError(error.error)}`);
    // Réservation de l'`update_id` gardée : une partie de la commande a pu avoir un effet (quota, suivi…) et la
    // réponse neutre ci-dessous clôt la mise à jour ; un renvoi serait un doublon (voir `dedupeMiddleware`).
    if (!ctx.raijin) return;
    ctx.raijin.outcome = 'error';
    try {
      const lang = await ctx.raijin.lang();
      if (ctx.callbackQuery) await toolkit.messenger.answerCallback(ctx.api, ctx.raijin.chat, ctx.callbackQuery.id, tPlain(lang, 'error.generic'), true);
      else await toolkit.replyHtml(ctx, t(lang, 'error.generic'));
    } catch {
      // Jamais de crash : l'erreur est déjà journalisée.
    }
  };

  bot.use(dedupeMiddleware(deps));
  bot.use(requestMiddleware(toolkit));
  // Toute erreur d'un composer est rattrapée ici (webhook comme polling) : réponse neutre, aucun crash.
  const guarded = bot.errorBoundary(onError);
  for (const composer of commandComposers(toolkit)) guarded.use(composer);
  for (const composer of conversationComposers(toolkit)) guarded.use(composer);
  bot.catch((error) => deps.logger.error(`mise à jour en échec ${describeError(error.error)}`));
  return bot;
}

/**
 * Commandes (`setMyCommands`), description et description courte, en anglais (portée par défaut) et
 * en français (`language_code: "fr"`). Un échec est journalisé sans bloquer le démarrage.
 */
export async function registerBotProfile(api: Api, logger: BotDeps['logger']): Promise<void> {
  for (const lang of BOT_LANGS) {
    const language = lang === BOT_DEFAULT_LANG ? {} : { language_code: lang };
    const { description, shortDescription } = botDescriptions(lang);
    const calls: [string, () => Promise<unknown>][] = [
      ['setMyCommands:private', () => api.setMyCommands(botCommands(lang, 'private'), { scope: { type: 'all_private_chats' }, ...language })],
      ['setMyCommands:group', () => api.setMyCommands(botCommands(lang, 'group'), { scope: { type: 'all_group_chats' }, ...language })],
      ['setMyDescription', () => api.setMyDescription(description, language)],
      ['setMyShortDescription', () => api.setMyShortDescription(shortDescription, language)],
    ];
    for (const [name, call] of calls) {
      try {
        await call();
      } catch (error) {
        logger.warn(`profil du bot : ${name} (${lang}) en échec ${describeError(error)}`);
      }
    }
  }
}
