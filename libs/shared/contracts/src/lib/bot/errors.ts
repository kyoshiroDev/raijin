import * as z from '../zod';

/**
 * Codes d'erreur du bot Telegram (docs/BOT.md §6). Renvoyés par les routes internes
 * (`/api/v1/internal/bot/*`) et par les routes de liaison de l'app (`/api/v1/telegram/*`).
 * Un jeton de service absent ou faux donne `UNAUTHORIZED` (401), comme le reste de l'API.
 */
export const BOT_ERROR_CODES = [
  /** Code de liaison inconnu, expiré ou déjà utilisé (une seule réponse pour les trois) : 400. */
  'BOT_LINK_CODE_INVALID',
  /** Action réservée à un compte Raijin lié (`/watch`, `/alerts`, bouton « Watch ») : 403 ; `PATCH telegram/link` sans liaison : 409. */
  'BOT_ACCOUNT_NOT_LINKED',
  /** Ce compte Telegram est déjà lié à un autre compte Raijin : 409 (délier d'abord). */
  'BOT_ACCOUNT_ALREADY_LINKED',
] as const;

export const botErrorCodeSchema = z.enum(BOT_ERROR_CODES);
export type BotErrorCode = z.infer<typeof botErrorCodeSchema>;

/** Messages français affichés par l'app (le bot a ses propres textes dans `libs/bot/i18n`). */
export const BOT_ERROR_MESSAGES: Readonly<Record<BotErrorCode, string>> = {
  BOT_LINK_CODE_INVALID: 'Ce lien de connexion Telegram n’est plus valide. Génère-en un nouveau depuis ton compte.',
  BOT_ACCOUNT_NOT_LINKED: 'Connecte d’abord ton compte Raijin à Telegram depuis l’écran Compte.',
  BOT_ACCOUNT_ALREADY_LINKED:
    'Ce compte Telegram est déjà relié à un autre compte Raijin. Délie-le d’abord avec /unlink dans le bot.',
};
