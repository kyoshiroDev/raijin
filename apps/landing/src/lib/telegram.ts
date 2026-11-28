// Module virtuel d'Astro (variables publiques du build), inconnu de la règle des frontières Nx.
// eslint-disable-next-line @nx/enforce-module-boundaries
import { TELEGRAM_BOT_USERNAME } from 'astro:env/server';
import { buildTelegramBotUrl, type TelegramPlacement } from './telegram-links';

/** Lien du bot fixé au build (`TELEGRAM_BOT_USERNAME`), ou `null` tant que le bot n'existe pas. */
export function telegramBotHref(placement: TelegramPlacement): string | null {
  return buildTelegramBotUrl(TELEGRAM_BOT_USERNAME, placement);
}
