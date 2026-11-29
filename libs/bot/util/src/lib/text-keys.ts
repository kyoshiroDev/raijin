import { ALERT_TYPES, RISK_REASON_CODES, type AlertType, type RiskReasonCode } from '@raijin/shared-contracts';
import type { TrustedHtml } from './html';

/**
 * Clés de texte dont les formateurs de `bot-util` ont besoin. Les textes eux-mêmes sont dans
 * `libs/bot/i18n` (en.json, fr.json) ; un test de `bot-i18n` vérifie que chaque clé existe dans les
 * deux langues. Les formateurs reçoivent la fonction de traduction en paramètre (pas de dépendance
 * circulaire util ↔ i18n).
 */
export const FORMAT_TEXT_KEYS = [
  'verdict.safe',
  'verdict.warn',
  'verdict.danger',
  'caption.token_line',
  'caption.token_line_no_symbol',
  'caption.unknown_token',
  'caption.reason_line',
  'caption.no_reason',
  'caption.liquidity',
  'caption.age',
  'caption.top10',
  'caption.degraded',
  'caption.disclaimer',
  'unit.usd',
  'unit.percent',
  'unit.hours',
  'unit.days',
  'unit.months',
  'unit.years',
  'unit.list_separator',
  'alert.severity.warn',
  'alert.severity.danger',
  'alert.delayed_notice',
  'alert.verdict_change',
  'alert.lp_removed_detail',
  'alert.lp_removed_amounts',
  'alert.holder_sold_detail',
  'alert.holder_sold_out',
  'alert.mint_reactivated_detail',
  'alert.freeze_reactivated_detail',
  ...RISK_REASON_CODES.map((code) => `reason.${code}` as const),
  ...ALERT_TYPES.map((type) => `alert.title.${type}` as const),
] as const;

export type FormatTextKey = (typeof FORMAT_TEXT_KEYS)[number];
export type ReasonTextKey = `reason.${RiskReasonCode}`;
export type AlertTitleKey = `alert.title.${AlertType}`;

/** Paramètre d'un texte : chaîne et nombre échappés par `t()`, `TrustedHtml` inséré tel quel. */
export type TextParam = string | number | TrustedHtml;
export type TextParams = Readonly<Record<string, TextParam>>;

/** Fonction de traduction liée à une langue (`(key, params) => t(lang, key, params)`), renvoie du HTML sûr. */
export type BotTranslate<K extends string = FormatTextKey> = (key: K, params?: TextParams) => string;
