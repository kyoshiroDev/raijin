import { extractSolanaAddress, type ExtractedAddress } from '@raijin/shared-util';

/** Longueur maximale d'un message Telegram (texte lu une fois puis jeté, docs/BOT.md §10). */
export const BOT_MESSAGE_MAX_LENGTH = 4096;
/** Mots examinés au plus dans un message (un message de 4096 caractères ne coûte pas plus). */
const MAX_WORDS = 64;
/** Longueur maximale d'un mot candidat (même borne que la saisie de l'app). */
const MAX_WORD_LENGTH = 256;
/** Ponctuation retirée autour d'un mot (« (https://…) », « adresse : 7xKX…, »). */
const EDGE_PUNCTUATION = /^[<>()[\]{}"'«»“”‘’,.;:!?]+|[<>()[\]{}"'«»“”‘’,.;:!?]+$/g;

/**
 * Domaines dont le bot extrait une adresse (liste blanche, sous-domaines piégés refusés) :
 * `dexscreener.com/solana/<adresse>`, `pump.fun/coin/<mint>`, `solscan.io/token/<mint>`,
 * `birdeye.so/token/<mint>`. La règle elle-même est `extractSolanaAddress` (`@raijin/shared-util`),
 * la même que dans l'app : aucun lien n'est suivi, aucune requête n'est faite.
 */
export const BOT_ADDRESS_LINK_HOSTS = ['dexscreener.com', 'pump.fun', 'solscan.io', 'birdeye.so'] as const;

export interface MessageAddress extends ExtractedAddress {
  /** Vrai si le message ne contient que l'adresse ou le lien (« adresse collée seule »). */
  readonly bare: boolean;
}

function candidates(text: string): string[] {
  return text
    .slice(0, BOT_MESSAGE_MAX_LENGTH)
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .slice(0, MAX_WORDS);
}

function fromWord(word: string): ExtractedAddress | null {
  if (word.startsWith('/') || word.startsWith('@')) return null;
  const trimmed = word.replace(EDGE_PUNCTUATION, '');
  if (trimmed.length === 0 || trimmed.length > MAX_WORD_LENGTH) return null;
  return extractSolanaAddress(trimmed);
}

/**
 * Première adresse Solana d'un message : adresse brute ou lien d'un domaine autorisé. Les commandes
 * (`/scan@RaijinShieldBot`) et mentions (`@RaijinShieldBot`) sont ignorées. `linkUrls` : URL des
 * entités `text_link` (lien caché derrière un texte), examinées après le texte visible.
 */
export function extractMintFromMessage(text: string, linkUrls: readonly string[] = []): MessageAddress | null {
  const words = candidates(text);
  for (const word of words) {
    const found = fromWord(word);
    if (found) {
      const others = words.filter((candidate) => candidate !== word && !candidate.startsWith('/') && !candidate.startsWith('@'));
      return { ...found, bare: others.length === 0 };
    }
  }
  for (const url of linkUrls.slice(0, MAX_WORDS)) {
    const found = typeof url === 'string' ? fromWord(url) : null;
    if (found) return { ...found, bare: false };
  }
  return null;
}
