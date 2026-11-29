import { BOT_ALLOWED_EMOJIS } from '@raijin/shared-contracts';

/**
 * Politique de contenu du bot (BRAND.md « Ton », docs/BOT.md §1) : seuls 🛡 ⚠️ ⛔ et • sont permis,
 * jamais de fusée, d'argent ni de vocabulaire de hype ou d'incitation à l'achat. Appliquée par test
 * à tous les textes de `libs/bot/i18n` ; les données hostiles (noms de token) sont, elles, débarrassées
 * de tout emoji par `hostileText`.
 */

/** Points de code des emojis autorisés (sélecteur de variante U+FE0F ignoré). */
const ALLOWED_PICTOGRAPHS: ReadonlySet<number> = new Set(
  BOT_ALLOWED_EMOJIS.flatMap((emoji) => Array.from(emoji))
    .map((char) => char.codePointAt(0) ?? 0)
    .filter((codePoint) => codePoint !== 0xfe0f),
);

const PICTOGRAPH = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

/** Mots et expressions interdits dans les textes du bot (comparaison sans casse, mots entiers). */
export const BOT_FORBIDDEN_WORDS: readonly string[] = [
  'gem',
  'gems',
  'moon',
  'mooning',
  'to the moon',
  'x10',
  '10x',
  'x100',
  '100x',
  '1000x',
  'lambo',
  'buy',
  'buy now',
  'achète',
  'achetez',
  'acheter',
  'opportunité',
  'opportunity',
  'signal d’achat',
  "signal d'achat",
  'buy signal',
  'dépêche-toi',
  'dernière chance',
  'last chance',
  'hurry',
  'pump it',
  'garanti',
  'guaranteed',
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const FORBIDDEN_WORD_PATTERNS = BOT_FORBIDDEN_WORDS.map(
  (word) => [word, new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(word)}(?![\\p{L}\\p{N}])`, 'iu')] as const,
);

export interface ContentPolicyViolations {
  readonly emojis: readonly string[];
  readonly words: readonly string[];
}

/** Liste les emojis hors liste blanche et les mots interdits d'un texte. */
export function findForbiddenContent(text: string): ContentPolicyViolations {
  const emojis = new Set<string>();
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (PICTOGRAPH.test(char) && !ALLOWED_PICTOGRAPHS.has(codePoint)) emojis.add(char);
  }
  const words = FORBIDDEN_WORD_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([word]) => word);
  return { emojis: [...emojis], words };
}

export function isAllowedBotText(text: string): boolean {
  const { emojis, words } = findForbiddenContent(text);
  return emojis.length === 0 && words.length === 0;
}
