import type { BotLang } from '@raijin/shared-contracts';
import type { BotTranslate } from './text-keys';

/**
 * Nombres de la légende et des alertes, mis en forme par `Intl` selon la langue ; les unités
 * (« $ », « h », « j »…) viennent des gabarits `unit.*` de `libs/bot/i18n`.
 */

const LOCALES: Readonly<Record<BotLang, string>> = { en: 'en-US', fr: 'fr-FR' };

function compact(value: number, lang: BotLang): string {
  // Une décimale pour 1,2k et 1,3M ; aucune pour 48k ou 950.
  const fractionDigits = (value >= 1_000 && value < 10_000) || value >= 1_000_000 ? 1 : 0;
  return new Intl.NumberFormat(LOCALES[lang], { notation: 'compact', maximumFractionDigits: fractionDigits })
    .format(value)
    .replace(/[\u00a0\u202f ]/g, '');
}

function plain(value: number, lang: BotLang, fractionDigits: number): string {
  return new Intl.NumberFormat(LOCALES[lang], { maximumFractionDigits: fractionDigits }).format(value).replace(/\u202f/g, '\u00a0');
}

/** `48210` → « $48K » (en) / « 48k$ » (fr). `null` si la valeur n'est pas un nombre fini positif. */
export function formatUsd(value: unknown, lang: BotLang, t: BotTranslate): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return t('unit.usd', { value: compact(value, lang) });
}

/** `41.2` → « 41% » (en) / « 41 % » (fr). */
export function formatPercentValue(value: unknown, lang: BotLang, t: BotTranslate, fractionDigits = 0): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return t('unit.percent', { value: plain(value, lang, fractionDigits) });
}

/** Âge en jours (fraction acceptée) : heures sous 2 jours, jours sous 60, mois sous 2 ans, puis années. */
export function formatAgeDays(days: unknown, lang: BotLang, t: BotTranslate): string | null {
  if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) return null;
  if (days < 2) return t('unit.hours', { value: plain(Math.max(0, Math.floor(days * 24)), lang, 0) });
  if (days < 60) return t('unit.days', { value: plain(Math.floor(days), lang, 0) });
  if (days < 730) return t('unit.months', { value: plain(Math.floor(days / 30), lang, 0) });
  return t('unit.years', { value: plain(Math.floor(days / 365), lang, 0) });
}

/** Âge en heures (unité `hours` d'une métrique). */
export function formatAgeHours(hours: unknown, lang: BotLang, t: BotTranslate): string | null {
  return typeof hours === 'number' ? formatAgeDays(hours / 24, lang, t) : null;
}
