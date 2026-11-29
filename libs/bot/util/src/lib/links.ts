import {
  BOT_START_PAYLOAD_MAX_LENGTH,
  BOT_UTM_MEDIUM,
  BOT_UTM_SOURCE,
  type BotChatKind,
} from '@raijin/shared-contracts';
import { isSolanaAddress } from '@raijin/shared-util';

/**
 * Liens sortants du bot (docs/BOT.md §5). Toujours construits par Raijin depuis une URL de
 * configuration et un mint **validé** : jamais depuis des métadonnées de token ni un texte reçu.
 */

/** Pages de l'app ouvertes depuis le bot. */
export const BOT_APP_PAGES = {
  home: '/analyse',
  signup: '/compte/inscription',
  login: '/compte/connexion',
  account: '/compte',
} as const;
export type BotAppPage = keyof typeof BOT_APP_PAGES;

/** Identifiant de bot Telegram : 5 à 32 caractères, se termine par « bot ». */
const BOT_USERNAME = /^[A-Za-z][A-Za-z0-9_]{2,29}[Bb][Oo][Tt]$/;
const START_PAYLOAD = new RegExp(`^[A-Za-z0-9_-]{1,${BOT_START_PAYLOAD_MAX_LENGTH}}$`);
const CAMPAIGN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Normalise une URL de base de configuration : `https:` (ou `http:` pour le développement local),
 * sans identifiants, requête ni fragment, sans barre finale. Lève une erreur sinon.
 */
export function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('URL de base invalide.');
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.search || url.hash) {
    throw new Error('URL de base invalide.');
  }
  return url.toString().replace(/\/+$/, '');
}

function withUtm(base: string, path: string, campaign: string): string {
  if (!CAMPAIGN.test(campaign)) throw new Error('Campagne UTM invalide.');
  const url = new URL(`${normalizeBaseUrl(base)}${path}`);
  url.searchParams.set('utm_source', BOT_UTM_SOURCE);
  url.searchParams.set('utm_medium', BOT_UTM_MEDIUM);
  url.searchParams.set('utm_campaign', campaign);
  return url.toString();
}

/** « Full analysis » : `APP_URL/t/<mint>?utm_source=telegram&utm_medium=bot&utm_campaign=<private|group>`. */
export function buildFullAnalysisUrl(appUrl: string, mint: string, chatKind: BotChatKind): string {
  if (!isSolanaAddress(mint)) throw new Error('Mint invalide pour un lien.');
  return withUtm(appUrl, `/t/${mint}`, chatKind);
}

/**
 * Page de l'app avec UTM. `campaign` : type de chat par défaut ; `ref_<code>` pour une inscription
 * venue d'un `/start ref_<code>` (décision D1, aucun programme de parrainage en v1).
 */
export function buildAppPageUrl(appUrl: string, page: BotAppPage, campaign: BotChatKind | `ref_${string}`): string {
  return withUtm(appUrl, BOT_APP_PAGES[page], campaign);
}

/** Bouton « Pro » : redirection fixe mesurée par l'API (`GET /api/v1/go/pro?c=<private|group>`, `bot_pro_click`). */
export function buildProRedirectUrl(publicApiUrl: string, chatKind: BotChatKind): string {
  const url = new URL(`${normalizeBaseUrl(publicApiUrl)}/api/v1/go/pro`);
  url.searchParams.set('c', chatKind);
  return url.toString();
}

export function isValidBotUsername(username: string): boolean {
  return BOT_USERNAME.test(username);
}

/** Deep link `https://t.me/<bot>?start=<payload>` (ou `?startgroup=` pour l'ajout à un groupe). */
export function buildBotDeepLink(username: string, payload?: string, target: 'start' | 'startgroup' = 'start'): string {
  if (!isValidBotUsername(username)) throw new Error('Identifiant de bot invalide.');
  const url = new URL(`https://t.me/${username}`);
  if (payload !== undefined) {
    if (!START_PAYLOAD.test(payload)) throw new Error('Charge utile de deep link invalide.');
    url.searchParams.set(target, payload);
  } else if (target === 'startgroup') {
    url.searchParams.set('startgroup', 'true');
  }
  return url.toString();
}

/**
 * Lien vers un message d'un supergroupe (`https://t.me/c/<id>/<message>`) pour « Déjà analysé » ;
 * `null` pour un groupe simple ou un chat privé (le bot répond alors au message précédent).
 */
export function buildSupergroupMessageLink(chatId: string, messageId: number): string | null {
  if (!/^-100\d{1,13}$/.test(chatId) || !Number.isSafeInteger(messageId) || messageId < 1) return null;
  return `https://t.me/c/${chatId.slice(4)}/${messageId}`;
}
