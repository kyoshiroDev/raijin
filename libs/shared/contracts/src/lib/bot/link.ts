import * as z from '../zod';

/**
 * Liaison Telegram depuis l'app (écran Compte, docs/BOT.md §6). Routes `/api/v1`, session obligatoire,
 * CSRF sur les mutations :
 * - `GET    telegram/link`      → `TelegramLinkStatus`
 * - `POST   telegram/link-code` → `TelegramLinkCodeResponse` (un nouveau code invalide le précédent)
 * - `DELETE telegram/link`      → 204 (délier ; idempotent)
 * - `PATCH  telegram/link`      → `TelegramLinkStatus` (alertes on/off, `TelegramLinkUpdateRequest` ; compte lié requis,
 *   sinon 409 `BOT_ACCOUNT_NOT_LINKED` ; `alertsEnabled: true` efface un blocage du bot, comme `/alerts on`)
 * Aucune donnée Telegram personnelle n'est renvoyée (ni identifiant ni nom d'utilisateur).
 */
export const telegramLinkStatusSchema = z.object({
  /** Bot configuré côté serveur (`TELEGRAM_BOT_USERNAME` et `BOT_SERVICE_TOKEN` présents) ; sinon le bouton est masqué. */
  available: z.boolean(),
  linked: z.boolean(),
  linkedAt: z.iso.datetime().nullable(),
  alertsEnabled: z.boolean(),
});
export type TelegramLinkStatus = z.infer<typeof telegramLinkStatusSchema>;

/** Deep link `https://t.me/<bot>?start=link_<code>`, valable 10 min, usage unique, lié à l'utilisateur. */
export const telegramLinkCodeResponseSchema = z.object({
  deepLink: z.url({ protocol: /^https$/, hostname: /^t\.me$/ }),
  expiresAt: z.iso.datetime(),
});
export type TelegramLinkCodeResponse = z.infer<typeof telegramLinkCodeResponseSchema>;

/** `PATCH telegram/link` : coupe ou rétablit les alertes Telegram depuis l'écran Compte. Aucune autre propriété acceptée. */
export const telegramLinkUpdateRequestSchema = z
  .object({
    alertsEnabled: z.boolean(),
  })
  .strict();
export type TelegramLinkUpdateRequest = z.infer<typeof telegramLinkUpdateRequestSchema>;
