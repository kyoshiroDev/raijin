import { BOT_TOKEN_TEXT_MAX_LENGTH } from '@raijin/shared-contracts';
import { sanitizeUntrustedText } from '@raijin/shared-util';
import { escapeHtml, trustedHtml, type TrustedHtml } from './html';

/** Points de suspension ajoutés à un texte tronqué (compte pour un caractère). */
export const HOSTILE_TEXT_ELLIPSIS = '…';

/** Longueur brute lue au plus (le contrat borne déjà nom et symbole ; défense en profondeur). */
const RAW_MAX_LENGTH = 1024;
/** Marques combinantes gardées par graphème (texte « zalgo » réduit). */
const MAX_MARKS_PER_GRAPHEME = 2;

/**
 * Emojis, drapeaux, modificateurs de teinte, keycaps, sélecteurs de variante et caractères d'étiquette :
 * retirés des données hostiles. Empêche un nom de token d'afficher 🚀 💰, ou d'imiter un verdict
 * (« 🛡 SAFE ») dans la légende.
 */
const EMOJI_LIKE =
  /\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}]|[\u{FE00}-\u{FE0F}]|\u{20E3}|[\u{E0000}-\u{E007F}]|[\u{E0100}-\u{E01EF}]/gu;
const MARK = /^\p{M}$/u;

let segmenter: Intl.Segmenter | undefined;
function graphemes(value: string): string[] {
  segmenter ??= new Intl.Segmenter('en', { granularity: 'grapheme' });
  return Array.from(segmenter.segment(value), (part) => part.segment);
}

function capMarks(grapheme: string): string {
  const chars = Array.from(grapheme);
  if (chars.length <= MAX_MARKS_PER_GRAPHEME + 1) return grapheme;
  let marks = 0;
  return chars
    .filter((char) => !MARK.test(char) || ++marks <= MAX_MARKS_PER_GRAPHEME)
    .join('');
}

/**
 * Texte brut d'une donnée hostile, nettoyé et tronqué, **non échappé** (pour `answerCallbackQuery`,
 * qui n'interprète pas le HTML). Contrôles et caractères bidi/invisibles retirés
 * (`sanitizeUntrustedText`), emojis retirés, espaces fusionnées, `maxLength` graphèmes au plus
 * (ellipse comprise). `null` si rien de lisible ne reste.
 */
export function cleanHostileText(value: unknown, maxLength: number = BOT_TOKEN_TEXT_MAX_LENGTH): string | null {
  if (typeof value !== 'string' || maxLength < 1) return null;
  const sanitized = sanitizeUntrustedText(value.slice(0, RAW_MAX_LENGTH), RAW_MAX_LENGTH);
  const cleaned = sanitized.replace(EMOJI_LIKE, '').replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) return null;
  const parts = graphemes(cleaned).map(capMarks);
  if (parts.length <= maxLength) return parts.join('');
  return `${parts.slice(0, maxLength - 1).join('').trimEnd()}${HOSTILE_TEXT_ELLIPSIS}`;
}

/**
 * Donnée hostile (nom ou symbole de token, titre de groupe, prénom…) prête pour le HTML Telegram :
 * nettoyée et tronquée **avant** l'échappement, donc aucune entité n'est jamais coupée. Résultat
 * marqué sûr pour `t()`. `null` si rien de lisible ne reste (l'appelant met un libellé de repli).
 */
export function hostileText(value: unknown, maxLength: number = BOT_TOKEN_TEXT_MAX_LENGTH): TrustedHtml | null {
  const cleaned = cleanHostileText(value, maxLength);
  return cleaned === null ? null : trustedHtml(escapeHtml(cleaned));
}
