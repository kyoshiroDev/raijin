import { BOT_UTM_SOURCE } from '@raijin/shared-contracts';

/**
 * Conversion « venue du bot » (docs/BOT.md §9, carte admin « Telegram » : essais et Pro venus du bot).
 * Fonction **pure** : l'appelant relit `User.utmSource` (attribution de première visite) et la date de
 * liaison du compte Telegram (`TelegramAccount`), puis passe la date de la conversion (début d'essai ou
 * premier abonnement Pro).
 */
export interface BotAttributionInput {
  /** `User.utmSource` (première visite, donnée externe bornée). */
  readonly utmSource: string | null | undefined;
  /** Date de liaison du compte Telegram, `null` si jamais lié. */
  readonly telegramLinkedAt: Date | null | undefined;
  /** Date de la conversion évaluée (début d'essai, activation Pro). */
  readonly convertedAt: Date;
}

/** Vrai si l'inscription vient du bot (`utm_source=telegram`) ou si le compte était lié **avant** la conversion. */
export function isBotAttributedConversion(input: BotAttributionInput): boolean {
  if (input.utmSource?.trim().toLowerCase() === BOT_UTM_SOURCE) return true;
  return !!input.telegramLinkedAt && input.telegramLinkedAt.getTime() <= input.convertedAt.getTime();
}
