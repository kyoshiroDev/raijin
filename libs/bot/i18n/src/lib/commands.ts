import type { BotLang } from '@raijin/shared-contracts';
import { tPlain, type BotTextKey } from './translate';

/**
 * Commandes enregistrées au démarrage par `setMyCommands` (Bot API), en anglais (portée par défaut)
 * et en français (`language_code: "fr"`), séparément pour les chats privés et les groupes.
 */
export const BOT_PRIVATE_COMMANDS = ['scan', 'watch', 'unwatch', 'watchlist', 'alerts', 'pro', 'lang', 'unlink', 'forget', 'help', 'start'] as const;
export const BOT_GROUP_COMMANDS = ['scan', 'autoscan', 'lang', 'pro', 'help'] as const;
export type BotCommandName = (typeof BOT_PRIVATE_COMMANDS)[number] | (typeof BOT_GROUP_COMMANDS)[number];

export interface BotCommandDescription {
  readonly command: BotCommandName;
  readonly description: string;
}

export function botCommands(lang: BotLang, scope: 'private' | 'group'): BotCommandDescription[] {
  const names: readonly BotCommandName[] = scope === 'private' ? BOT_PRIVATE_COMMANDS : BOT_GROUP_COMMANDS;
  return names.map((command) => ({ command, description: tPlain(lang, `commands.${command}` as BotTextKey) }));
}

/** Textes de `setMyDescription` (≤ 512) et `setMyShortDescription` (≤ 120). */
export function botDescriptions(lang: BotLang): { description: string; shortDescription: string } {
  return { description: tPlain(lang, 'bot.description'), shortDescription: tPlain(lang, 'bot.short_description') };
}

