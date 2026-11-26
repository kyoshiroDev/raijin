import { BOT_DEFAULT_LANG, BOT_LANGS, botLangFromLanguageCode, type BotLang } from '@raijin/shared-contracts';
import { escapeHtml, isTrustedHtml, type BotTranslate, type TextParam, type TextParams } from '@raijin/bot-util';
import en from './en.json';
import fr from './fr.json';

/**
 * Textes du bot (docs/BOT.md §5) : `en.json` (référence des clés) et `fr.json` (mêmes clés, vérifié
 * par test). Aucun texte en dur ailleurs dans apps/bot ni libs/bot/*.
 */
export type BotTextKey = keyof typeof en;

/** `fr.json` doit fournir toutes les clés de `en.json` (contrôle à la compilation). */
const FR: Readonly<Record<BotTextKey, string>> = fr;
const CATALOGS: Readonly<Record<BotLang, Readonly<Record<BotTextKey, string>>>> = { en, fr: FR };

export { BOT_DEFAULT_LANG, BOT_LANGS, botLangFromLanguageCode };
export type { BotLang };

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;

export function isBotTextKey(key: string): key is BotTextKey {
  return Object.prototype.hasOwnProperty.call(en, key);
}

/** Gabarit brut d'une clé (repli sur l'anglais si la langue est inconnue). */
export function template(lang: BotLang, key: BotTextKey): string {
  return (CATALOGS[lang] ?? CATALOGS[BOT_DEFAULT_LANG])[key];
}

function interpolate(text: string, params: TextParams | undefined, render: (value: TextParam, name: string) => string): string {
  return text.replace(PLACEHOLDER, (_match, name: string) => {
    const value = params?.[name];
    if (value === undefined) throw new Error(`Paramètre manquant : ${name}.`);
    return render(value, name);
  });
}

/**
 * Texte HTML Telegram (`parse_mode: "HTML"`). Le gabarit est du HTML écrit par Raijin ; chaque
 * paramètre chaîne ou nombre est **échappé**, seul un `TrustedHtml` (déjà échappé) est inséré tel quel.
 * Un paramètre manquant lève une erreur (bug détecté par les tests).
 */
export function t(lang: BotLang, key: BotTextKey, params?: TextParams): string {
  return interpolate(template(lang, key), params, (value) =>
    isTrustedHtml(value) ? value.html : escapeHtml(String(value)),
  );
}

/**
 * Texte brut, pour ce que Telegram n'interprète pas en HTML : libellés de boutons, réponses de
 * `answerCallbackQuery`, descriptions de commandes et du bot. Un gabarit contenant une balise ou une
 * entité est refusé, comme un paramètre `TrustedHtml`. Les paramètres hostiles passent d'abord par
 * `cleanHostileText` (`@raijin/bot-util`).
 */
export function tPlain(lang: BotLang, key: BotTextKey, params?: TextParams): string {
  const text = template(lang, key);
  if (/[<&]/.test(text)) throw new Error(`Texte HTML lu en texte brut : ${key}.`);
  return interpolate(text, params, (value, name) => {
    if (isTrustedHtml(value)) throw new Error(`Paramètre HTML dans un texte brut : ${name}.`);
    return String(value);
  });
}

/** Traduction liée à une langue, pour les formateurs de `@raijin/bot-util` (légende, alertes). */
export function translator(lang: BotLang): BotTranslate<BotTextKey> {
  return (key, params) => t(lang, key, params);
}

export function allTextKeys(): BotTextKey[] {
  return Object.keys(en) as BotTextKey[];
}
