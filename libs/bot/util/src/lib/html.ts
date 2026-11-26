/**
 * HTML Telegram (`parse_mode: "HTML"`, docs/decisions.md « Format HTML »). Tout `<`, `>`, `&` hors
 * balise doit être échappé ; dans un attribut, `"` aussi. Le bot n'émet que `b`, `i`, `code` et `a`
 * (liens construits par Raijin), jamais du HTML venu d'une source externe.
 */

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Échappe une chaîne pour un nœud texte ou un attribut entre guillemets doubles. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

const TRUSTED = Symbol('raijin.bot.trustedHtml');

/**
 * Fragment HTML produit par Raijin (gabarit i18n, texte hostile déjà échappé). Les paramètres de
 * `t()` sont échappés sauf s'ils sont de ce type : impossible à fabriquer depuis du JSON externe.
 */
export interface TrustedHtml {
  readonly [TRUSTED]: true;
  readonly html: string;
}

/** Marque un fragment comme sûr. À n'appeler que sur du HTML écrit par Raijin ou déjà échappé. */
export function trustedHtml(html: string): TrustedHtml {
  return Object.freeze({ [TRUSTED]: true as const, html });
}

export function isTrustedHtml(value: unknown): value is TrustedHtml {
  return typeof value === 'object' && value !== null && (value as Partial<TrustedHtml>)[TRUSTED] === true;
}

/** Texte brut → HTML sûr. */
export function htmlText(value: string): TrustedHtml {
  return trustedHtml(escapeHtml(value));
}

const ENTITY = /&(?:lt|gt|amp|quot|#\d{1,7}|#x[0-9a-f]{1,6});/gi;
const NAMED: Readonly<Record<string, string>> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"' };

/**
 * Longueur comptée par Telegram après analyse des entités (unités UTF-16 du texte visible) :
 * balises retirées, entités remplacées par un caractère. Sert à borner la légende à 1024.
 */
export function telegramVisibleLength(html: string): number {
  const text = html.replace(/<[^>]*>/g, '').replace(ENTITY, (entity) => {
    const named = NAMED[entity.toLowerCase()];
    if (named !== undefined) return named;
    const hex = entity[2] === 'x' || entity[2] === 'X';
    const codePoint = Number.parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
    return Number.isFinite(codePoint) && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : '?';
  });
  return text.length;
}
