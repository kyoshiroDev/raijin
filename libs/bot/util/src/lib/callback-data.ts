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
