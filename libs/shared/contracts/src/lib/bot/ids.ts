import * as z from '../zod';
import { BOT_LANGS } from './constants';

/**
 * Identifiants Telegram transmis en texte décimal (jusqu'à 52 bits significatifs : sûrs en JSON,
 * stockés en `BigInt` côté Prisma). Utilisateur : positif. Chat : positif (privé) ou négatif (groupe).
 */
export const telegramUserIdSchema = z.string().regex(/^[1-9]\d{0,15}$/, { message: 'Identifiant Telegram invalide.' });
export type TelegramUserId = z.infer<typeof telegramUserIdSchema>;

export const telegramChatIdSchema = z.string().regex(/^-?[1-9]\d{0,15}$/, { message: 'Chat Telegram invalide.' });
export type TelegramChatId = z.infer<typeof telegramChatIdSchema>;

export const botLangSchema = z.enum(BOT_LANGS);
export type BotLang = z.infer<typeof botLangSchema>;

/** Types de chat pris en charge (les canaux sont ignorés). */
export const botChatTypeSchema = z.enum(['private', 'group', 'supergroup']);
export type BotChatType = z.infer<typeof botChatTypeSchema>;

/** Contexte de mesure et d'UTM : `private` ou `group` (groupe et supergroupe confondus). */
export const botChatKindSchema = z.enum(['private', 'group']);
export type BotChatKind = z.infer<typeof botChatKindSchema>;

/**
 * `language_code` Telegram (balise IETF, facultative) : seul le préfixe compte. `fr…` → `fr`, sinon `en`.
 * Utilisé à la première rencontre ; un choix explicite (`/lang`) l'emporte ensuite.
 */
export function botLangFromLanguageCode(languageCode: string | undefined | null): BotLang {
  return typeof languageCode === 'string' && languageCode.toLowerCase().startsWith('fr') ? 'fr' : 'en';
}
