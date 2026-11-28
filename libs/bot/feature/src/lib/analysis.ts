import { BOT_UNLINKED_ANALYSES_PER_DAY, type BotLang, type BotScanResponse, type BotScanTrigger } from '@raijin/shared-contracts';
import { t, tPlain, translator, type BotTextKey } from '@raijin/bot-i18n';
import {
  buildAnalysisCaption,
  buildFullAnalysisUrl,
  buildSupergroupMessageLink,
  encodeCallbackData,
} from '@raijin/bot-util';
import { InlineKeyboard, InputFile } from 'grammy';
import { markCommitted, type RaijinContext } from './bot-deps';
import { describeError } from './messenger';
import { apiErrorCode, type BotToolkit } from './toolkit';

export interface AnalysisRequest {
  readonly mint: string;
  readonly trigger: BotScanTrigger;
}

type ScanOutcome = { readonly ok: true; readonly value: BotScanResponse } | { readonly ok: false; readonly error: unknown };

const ERROR_TEXT: Readonly<Record<string, BotTextKey>> = {
  MINT_INVALID: 'scan.invalid',
  VALIDATION_FAILED: 'scan.invalid',
  TOKEN_NOT_FOUND: 'scan.not_found',
  TOKEN_UNANALYZABLE: 'scan.unanalyzable',
  RATE_LIMITED: 'scan.rate_limited',
};

/** Boutons d'analyse : « Full analysis » (URL Raijin, UTM), « Watch » et « Rescan ». Aucun bouton d'achat. */
export function analysisKeyboard(toolkit: BotToolkit, lang: BotLang, mint: string, ctx: RaijinContext): InlineKeyboard {
  return new InlineKeyboard()
    .url(tPlain(lang, 'button.full_analysis'), buildFullAnalysisUrl(toolkit.deps.config.links.appUrl, mint, ctx.raijin.chat.kind))
    .row()
    .text(tPlain(lang, 'button.watch'), encodeCallbackData({ action: 'watch', mint }))
    .text(tPlain(lang, 'button.rescan'), encodeCallbackData({ action: 'rescan', mint }));
}

function cancellableDelay(ms: number): { promise: Promise<'timer'>; cancel: () => void } {
  let handle: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<'timer'>((resolve) => {
    handle = setTimeout(() => resolve('timer'), ms);
  });
  return { promise, cancel: () => clearTimeout(handle) };
}

/**
 * Analyse d'un token demandée au bot (docs/BOT.md §5 et §8). En groupe : anti-doublon de 10 min (réponse
 * au message précédent), limite horaire du groupe, puis analyse. Action « typing » immédiate ; si l'API
 * n'a pas répondu en 1 s, message « Analyse en cours… » puis une seule édition. Image Open Graph de
 * `/t/<mint>` (cache de `file_id`), sinon texte seul. Le verdict vient de l'API, jamais du bot.
 */
export async function runAnalysis(toolkit: BotToolkit, ctx: RaijinContext, request: AnalysisRequest): Promise<void> {
  const { deps, messenger } = toolkit;
  const chat = ctx.raijin.chat;
  const userId = ctx.raijin.userId;
  if (!userId) return;
  const lang = await ctx.raijin.lang();
  const replyTo = chat.kind === 'group' ? ctx.msg?.message_id : undefined;

  if (chat.kind === 'group') {
    if (request.trigger !== 'rescan') {
      const recent = await deps.state.findRecentGroupScan(chat.id, request.mint);
      if (recent) {
        const minutes = Math.max(1, Math.ceil((deps.now() - recent.at) / 60_000));
        const url = buildSupergroupMessageLink(chat.id, recent.messageId);
        const html = url ? t(lang, 'scan.already_scanned_link', { minutes, url }) : t(lang, 'scan.already_scanned', { minutes });
        await messenger.text(ctx.api, chat, html, { replyTo: recent.messageId });
        ctx.raijin.outcome = 'duplicate';
        return;
      }
    }
    const settings = await toolkit.cache.chat(chat.id, chat.type);
    if (!(await deps.state.takeGroupAnalysis(chat.id, settings.analysesPerHour))) {
      // Une seule réponse par heure et par groupe : la limite ne doit pas devenir elle-même du bruit.
      const window = Math.floor(deps.now() / 3_600_000);
      if (await deps.store.setIfAbsent(`spam:grouplimit:${chat.id}:${window}`, '1', 3_600)) {
        await messenger.text(ctx.api, chat, t(lang, 'scan.group_limit', { limit: settings.analysesPerHour }), replyTo ? { replyTo } : {});
      }
      ctx.raijin.outcome = 'group_limit';
      return;
    }
  }

  void messenger.typing(ctx.api, chat).catch(() => undefined);
  const scan: Promise<ScanOutcome> = deps.api
    .scan({ mint: request.mint, telegramUserId: userId, chatKind: chat.kind, trigger: request.trigger })
    .then(
      (value) => {
        // Analyse rendue : décomptée du quota côté API, un renvoi de la mise à jour ne doit pas la rejouer.
        markCommitted(ctx);
        return { ok: true as const, value };
      },
      (error: unknown) => ({ ok: false as const, error }),
    );
  const timer = cancellableDelay(deps.progressDelayMs);
  const first = await Promise.race([scan.then(() => 'scan' as const), timer.promise]);
  timer.cancel();
  let placeholder: number | null = null;
  if (first === 'timer') {
    placeholder = (await messenger.text(ctx.api, chat, t(lang, 'scan.in_progress'), replyTo ? { replyTo } : {}))?.message_id ?? null;
  }
  const outcome = await scan;

  if (!outcome.ok) {
    await replyScanError(toolkit, ctx, lang, outcome.error, placeholder);
    return;
  }

  const { analysis, account } = outcome.value;
  await toolkit.cache.rememberAccount(account).catch(() => undefined);
  const caption = buildAnalysisCaption({ analysis, lang, t: translator(lang) });
  const keyboard = analysisKeyboard(toolkit, lang, analysis.mint, ctx);
  const options = { keyboard, ...(replyTo ? { replyTo } : {}) };

  let sentId: number | null = null;
  const og = await deps.api.fetchOgImage(analysis.mint).catch(() => null);
  if (og) {
    const cachedFileId = og.etag ? await deps.state.getOgFileId(analysis.mint, og.etag) : null;
    let sent = cachedFileId ? await messenger.photo(ctx.api, chat, cachedFileId, caption, options) : 'failed';
    if (sent === 'failed') sent = await messenger.photo(ctx.api, chat, new InputFile(og.png, 'raijin-shield.png'), caption, options);
    if (sent && sent !== 'failed') {
      sentId = sent.message_id;
      const largest = sent.photo.at(-1)?.file_id;
      if (og.etag && largest && largest !== cachedFileId) await deps.state.setOgFileId(analysis.mint, og.etag, largest);
      if (placeholder !== null) await messenger.remove(ctx.api, chat, placeholder);
    } else if (sent === null) {
      ctx.raijin.outcome = 'send_failed';
      return;
    }
  }
  if (sentId === null) {
    // Image absente ou refusée : texte seul, dans le message « Analyse en cours… » s'il existe.
    if (placeholder !== null && (await messenger.edit(ctx.api, chat, placeholder, caption, keyboard))) sentId = placeholder;
    else sentId = (await messenger.text(ctx.api, chat, caption, options))?.message_id ?? null;
  }
  ctx.raijin.outcome = analysis.degraded ? 'degraded' : 'ok';
  if (sentId !== null && chat.kind === 'group') await deps.state.recordGroupScan(chat.id, analysis.mint, sentId);
}

async function replyScanError(toolkit: BotToolkit, ctx: RaijinContext, lang: BotLang, error: unknown, placeholder: number | null): Promise<void> {
  const code = apiErrorCode(error);
  let html: string;
  let keyboard: InlineKeyboard | undefined;
  if (code === 'QUOTA_EXCEEDED') {
    // Lecture fraîche : le message dit « lié » ou « non lié » ; le cache (120 s) peut ignorer une déliaison depuis l'app.
    const account = ctx.raijin.userId ? await toolkit.cache.account(ctx.raijin.userId, ctx.raijin.languageCode, { fresh: true }).catch(() => null) : null;
    if (account?.linked) {
      html = `${t(lang, 'scan.quota_exceeded_linked')}\n${t(lang, 'scan.quota_hint_linked')}`;
      keyboard = toolkit.proKeyboard(lang, ctx);
    } else {
      html = `${t(lang, 'scan.quota_exceeded', { limit: BOT_UNLINKED_ANALYSES_PER_DAY })}\n${t(lang, 'scan.quota_hint_unlinked')}`;
      keyboard = toolkit.linkAccountKeyboard(lang, ctx);
    }
    ctx.raijin.outcome = 'quota';
  } else {
    const key = (code && ERROR_TEXT[code]) || 'scan.unavailable';
    html = t(lang, key);
    ctx.raijin.outcome = code ? code.toLowerCase() : 'error';
    if (!code || key === 'scan.unavailable') toolkit.deps.logger.warn(`analyse en échec ${describeError(error)}`);
  }
  const chat = ctx.raijin.chat;
  if (placeholder !== null && (await toolkit.messenger.edit(ctx.api, chat, placeholder, html, keyboard))) return;
  const replyTo = chat.kind === 'group' ? ctx.msg?.message_id : undefined;
  await toolkit.messenger.text(ctx.api, chat, html, { ...(keyboard ? { keyboard } : {}), ...(replyTo ? { replyTo } : {}) });
}
