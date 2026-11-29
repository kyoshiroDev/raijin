import { isSolanaAddress } from '@raijin/shared-util';

/** Limite de `callback_data` imposée par la Bot API : 1 à 64 octets. */
export const CALLBACK_DATA_MAX_BYTES = 64;

/** Actions des boutons d'analyse : « Watch » (`w:<mint>`) et « Rescan » (`r:<mint>`). */
export type BotCallbackAction = 'watch' | 'rescan';

export interface BotCallback {
  readonly action: BotCallbackAction;
  readonly mint: string;
}

const PREFIX: Readonly<Record<BotCallbackAction, string>> = { watch: 'w', rescan: 'r' };
const ACTION_BY_PREFIX: Readonly<Record<string, BotCallbackAction>> = { w: 'watch', r: 'rescan' };

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Données de bouton pour un mint déjà validé ; lève une erreur sinon (bug de l'appelant). */
export function encodeCallbackData(callback: BotCallback): string {
  if (!isSolanaAddress(callback.mint)) throw new Error('Mint invalide pour un bouton.');
  const data = `${PREFIX[callback.action]}:${callback.mint}`;
  if (byteLength(data) > CALLBACK_DATA_MAX_BYTES) throw new Error('callback_data trop long.');
  return data;
}

/**
 * Lit les données d'un bouton (venues du client Telegram : non fiables). Préfixe connu et mint valide,
 * sinon `null` (le bot répond par une notification neutre).
 */
export function parseCallbackData(data: unknown): BotCallback | null {
  if (typeof data !== 'string' || data.length < 3 || byteLength(data) > CALLBACK_DATA_MAX_BYTES) return null;
  const separator = data.indexOf(':');
  if (separator !== 1) return null;
  const action = ACTION_BY_PREFIX[data.slice(0, 1)];
  const mint = data.slice(2);
  return action && isSolanaAddress(mint) ? { action, mint } : null;
}

/** Boutons de confirmation de liaison : « Confirmer » (`l:<jeton>`) et « Annuler » (`n:<jeton>`). */
export type LinkCallbackAction = 'link_confirm' | 'link_cancel';

export interface LinkCallback {
  readonly action: LinkCallbackAction;
  /** Jeton aléatoire de 22 caractères base64url (jamais le code de liaison). */
  readonly nonce: string;
}

const LINK_NONCE = /^[A-Za-z0-9_-]{22}$/;
const LINK_PREFIX: Readonly<Record<LinkCallbackAction, string>> = { link_confirm: 'l', link_cancel: 'n' };
const LINK_ACTION_BY_PREFIX: Readonly<Record<string, LinkCallbackAction>> = { l: 'link_confirm', n: 'link_cancel' };

export function encodeLinkCallbackData(callback: LinkCallback): string {
  if (!LINK_NONCE.test(callback.nonce)) throw new Error('Jeton de confirmation invalide.');
  return `${LINK_PREFIX[callback.action]}:${callback.nonce}`;
}

/** Lit un bouton de confirmation de liaison (données non fiables) ; `null` si ce n'en est pas un. */
export function parseLinkCallbackData(data: unknown): LinkCallback | null {
  if (typeof data !== 'string' || data.length !== 24 || data[1] !== ':') return null;
  const action = LINK_ACTION_BY_PREFIX[data.slice(0, 1)];
  const nonce = data.slice(2);
  return action && LINK_NONCE.test(nonce) ? { action, nonce } : null;
}
