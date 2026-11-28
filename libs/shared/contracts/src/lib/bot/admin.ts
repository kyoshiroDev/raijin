import * as z from '../zod';

/**
 * Carte « Telegram » de l'admin (docs/BOT.md §9) : `GET /api/v1/admin/telegram?days=<7|30|90>`
 * (session admin + 2FA, comme les autres routes admin). Agrégats seulement, aucune donnée personnelle.
 * « Venu du bot » : inscription attribuée `utm_source=telegram` ou compte lié à Telegram avant
 * l'événement (`trial_started`, `subscription_activated`).
 */
export const ADMIN_TELEGRAM_PERIODS = [7, 30, 90] as const;
export const adminTelegramQuerySchema = z
  .object({ days: z.coerce.number().pipe(z.union(ADMIN_TELEGRAM_PERIODS.map((d) => z.literal(d)))).optional() })
  .strict();
export type AdminTelegramQuery = z.infer<typeof adminTelegramQuerySchema>;

const count = z.number().int().min(0);

export const adminTelegramDaySchema = z.object({
  date: z.iso.date(),
  privateScans: count,
  groupScans: count,
});
export type AdminTelegramDay = z.infer<typeof adminTelegramDaySchema>;

export const adminTelegramStatsSchema = z.object({
  days: z.number().int().min(1).max(90),
  /** Utilisateurs Telegram ayant utilisé le bot sur la période. */
  activeUsers: count,
  /**
   * Groupes (et supergroupes) où le bot est présent (`TelegramChat.status = member`, instantané). Les analyses ne
   * portent pas l'identifiant du chat (`botScanRequestSchema` sans `chatId`) : « a servi une analyse sur la période »
   * n'est pas mesurable, l'admin affiche donc les groupes connus.
   */
  activeGroups: count,
  /** Comptes Raijin liés à Telegram (instantané). */
  linkedAccounts: count,
  /** Part des analyses faites en privé (0 à 1) ; `null` sans analyse. */
  privateShare: z.number().min(0).max(1).nullable(),
  perDay: z.array(adminTelegramDaySchema).max(90),
  /** Clics « Analyse complète » (`bot_click_full_analysis`) sur la période. */
  fullAnalysisClicks: count,
  /** Clics « Passer Pro » (`bot_pro_click`) sur la période. */
  proClicks: count,
  /** Essais Pro commencés sur la période par un compte venu du bot (`isBotAttributedConversion`). */
  trialsFromBot: count,
  /** Premiers abonnements Pro souscrits sur la période par un compte venu du bot. */
  proFromBot: count,
  generatedAt: z.iso.datetime(),
});
export type AdminTelegramStats = z.infer<typeof adminTelegramStatsSchema>;
