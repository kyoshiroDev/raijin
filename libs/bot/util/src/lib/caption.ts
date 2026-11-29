import {
  BOT_CAPTION_MAX_LENGTH,
  BOT_CAPTION_REASONS_MAX,
  DATA_SOURCE_NAMES,
  type AnalysisResult,
  type BotLang,
  type DataSourceId,
  type RiskReasonCode,
  type TokenMetadata,
  type Verdict,
} from '@raijin/shared-contracts';
import { truncateMiddle } from '@raijin/shared-util';
import { formatAgeDays, formatAgeHours, formatPercentValue, formatUsd } from './format';
import { hostileText } from './hostile-text';
import { htmlText, telegramVisibleLength, trustedHtml } from './html';
import type { BotTranslate } from './text-keys';

/**
 * Légende d'analyse (docs/BOT.md §5), HTML Telegram, ≤ 1024 caractères visibles :
 * ```
 * <b>⚠️ PRUDENCE</b>
 * <Nom> ($SYMBOLE) · <code>7xKX…9fQp</code>
 * • raison 1            (3 au plus, textes Raijin de libs/bot/i18n, jamais ceux d'une source)
 * Liquidité 48k$ · Âge 6 h · Top10 41 %
 * Source X indisponible : résultat partiel.   (si degraded)
 * <i>Analyse de risque, pas un conseil en investissement.</i>
 * ```
 * Nom et symbole : données hostiles, nettoyées, sans emoji, tronquées à 32 puis échappées.
 * Le verdict vient de l'API (aucune règle de score ici).
 */
export interface AnalysisCaptionInput {
  readonly analysis: AnalysisResult;
  readonly lang: BotLang;
  readonly t: BotTranslate;
}

const STATUS_RANK: Readonly<Record<string, number>> = { danger: 0, warn: 1 };

/**
 * Raisons à afficher : contrôles `danger` d'abord, puis `warn`, dans l'ordre des contrôles ; sans
 * doublon ni `DATA_UNAVAILABLE` (signalé par la ligne « source indisponible »).
 */
export function selectReasonCodes(analysis: Pick<AnalysisResult, 'checks'>, max: number = BOT_CAPTION_REASONS_MAX): RiskReasonCode[] {
  const ordered = analysis.checks
    .map((check, index) => ({ check, index }))
    .filter(({ check }) => check.status === 'danger' || check.status === 'warn')
    .sort((a, b) => (STATUS_RANK[a.check.status] ?? 9) - (STATUS_RANK[b.check.status] ?? 9) || a.index - b.index);
  const codes: RiskReasonCode[] = [];
  for (const { check } of ordered) {
    for (const code of check.reasonCodes) {
      if (code !== 'DATA_UNAVAILABLE' && !codes.includes(code)) codes.push(code);
    }
  }
  return codes.slice(0, Math.max(0, max));
}

/** Ligne de verdict, toujours icône + mot (« 🛡 SAIN »), en gras. */
export function verdictLine(verdict: Verdict, t: BotTranslate): string {
  return `<b>${t(`verdict.${verdict}`)}</b>`;
}

/** Ligne « <nom> ($SYMBOLE) · 7xKX…9fQp » ; nom absent → libellé de repli. */
export function tokenLine(mint: string, token: Pick<TokenMetadata, 'name' | 'symbol'> | null, t: BotTranslate): string {
  const name = hostileText(token?.name) ?? trustedHtml(t('caption.unknown_token'));
  const symbol = hostileText(token?.symbol);
  const address = htmlText(truncateMiddle(mint));
  return symbol ? t('caption.token_line', { name, symbol, address }) : t('caption.token_line_no_symbol', { name, address });
}

function metricValue(analysis: AnalysisResult, key: string): { value: unknown; unit: string | null } | null {
  for (const check of analysis.checks) {
    const metric = check.metrics.find((candidate) => candidate.key === key);
    if (metric) return { value: metric.value, unit: metric.unit };
  }
  return null;
}

function metricsLine(analysis: AnalysisResult, lang: BotLang, t: BotTranslate): string | null {
  const parts: string[] = [];
  const liquidity = metricValue(analysis, 'liquidity_usd');
  const liquidityText = liquidity ? formatUsd(liquidity.value, lang, t) : null;
  if (liquidityText) parts.push(t('caption.liquidity', { value: trustedHtml(liquidityText) }));
  const age = metricValue(analysis, 'token_age');
  const ageText = age ? (age.unit === 'hours' ? formatAgeHours(age.value, lang, t) : formatAgeDays(age.value, lang, t)) : null;
  if (ageText) parts.push(t('caption.age', { value: trustedHtml(ageText) }));
  const top10 = metricValue(analysis, 'top10_pct');
  const top10Text = top10 ? formatPercentValue(top10.value, lang, t) : null;
  if (top10Text) parts.push(t('caption.top10', { value: trustedHtml(top10Text) }));
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Noms des sources des contrôles indisponibles (constantes Raijin, échappées par `t()`). */
export function unavailableSourceNames(analysis: Pick<AnalysisResult, 'checks'>): string[] {
  const ids = new Set<DataSourceId>();
  for (const check of analysis.checks) {
    if (check.status === 'unavailable') for (const source of check.sources) ids.add(source.id);
  }
  return [...ids].map((id) => DATA_SOURCE_NAMES[id]);
}

function degradedLine(analysis: AnalysisResult, t: BotTranslate): string | null {
  if (!analysis.degraded) return null;
  const names = unavailableSourceNames(analysis);
  return t('caption.degraded', { sources: names.length > 0 ? names.join(t('unit.list_separator')) : '?' });
}

export function reasonLines(codes: readonly RiskReasonCode[], t: BotTranslate): string[] {
  return codes.map((code) => t('caption.reason_line', { reason: trustedHtml(t(`reason.${code}`)) }));
}

/** Légende complète. Si elle dépassait 1024 caractères visibles, les raisons sont retirées une à une. */
export function buildAnalysisCaption({ analysis, lang, t }: AnalysisCaptionInput): string {
  const head = [verdictLine(analysis.verdict, t), tokenLine(analysis.mint, analysis.token, t)];
  const tail = [metricsLine(analysis, lang, t), degradedLine(analysis, t), `<i>${t('caption.disclaimer')}</i>`].filter(
    (line): line is string => line !== null,
  );
  const codes = selectReasonCodes(analysis);
  let reasons =
    codes.length > 0
      ? reasonLines(codes, t)
      : analysis.verdict === 'safe'
        ? [t('caption.reason_line', { reason: trustedHtml(t('caption.no_reason')) })]
        : [];
  let caption = [...head, ...reasons, ...tail].join('\n');
  while (telegramVisibleLength(caption) > BOT_CAPTION_MAX_LENGTH && reasons.length > 0) {
    reasons = reasons.slice(0, -1);
    caption = [...head, ...reasons, ...tail].join('\n');
  }
  return caption;
}
