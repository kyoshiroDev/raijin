import { isBotAttributedConversion } from '@raijin/api-core';
import { adminTelegramStatsSchema, type AdminTelegramStats } from '@raijin/shared-contracts';
import { addDays, utcDay } from '../common/range';

/** Période par défaut de la carte « Telegram » (jours, aujourd'hui inclus). */
export const ADMIN_TELEGRAM_DEFAULT_DAYS = 30;

/** Analyses servies par le bot, agrégées par jour UTC et type de chat (`bot_scan`, issue `ok` ou `degraded`). */
export interface TelegramScanCount {
  readonly day: string;
  readonly chatKind: string | null;
  readonly count: number;
}

/** Conversion candidate (essai commencé ou premier abonnement Pro) : attribution seulement, aucun identifiant. */
export interface TelegramConversionRow {
  readonly utmSource: string | null;
  readonly telegramLinkedAt: Date | null;
  readonly convertedAt: Date;
}

export interface TelegramStatsInput {
  readonly days: number;
  readonly now: Date;
  readonly activeUsers: number;
  readonly groups: number;
  readonly linkedAccounts: number;
  readonly fullAnalysisClicks: number;
  readonly proClicks: number;
  readonly scans: readonly TelegramScanCount[];
  readonly trials: readonly TelegramConversionRow[];
  readonly subscriptions: readonly TelegramConversionRow[];
}

/** Premier jour UTC (inclus) d'une période de `days` jours finissant aujourd'hui. */
export function telegramPeriodStart(days: number, now: Date): string {
  return addDays(utcDay(now), -(days - 1));
}

const fromBot = (rows: readonly TelegramConversionRow[]) => rows.filter((row) => isBotAttributedConversion(row)).length;

/**
 * Carte « Telegram » de l'admin (docs/BOT.md §9) à partir d'agrégats déjà lus. Fonction **pure** : une ligne par jour
 * de la période (zéros compris), part des analyses privées (`null` sans analyse), conversions attribuées au bot.
 */
export function computeTelegramStats(input: TelegramStatsInput): AdminTelegramStats {
  const from = telegramPeriodStart(input.days, input.now);
  const today = utcDay(input.now);
  const perDay = new Map<string, { privateScans: number; groupScans: number }>();
  for (let day = from; day <= today; day = addDays(day, 1)) perDay.set(day, { privateScans: 0, groupScans: 0 });
  let privateTotal = 0;
  let total = 0;
  for (const row of input.scans) {
    const bucket = perDay.get(row.day);
    const count = Math.max(0, Math.round(Number(row.count) || 0));
    if (!bucket || count === 0) continue;
    if (row.chatKind === 'private') {
      bucket.privateScans += count;
      privateTotal += count;
    } else if (row.chatKind === 'group') {
      bucket.groupScans += count;
    } else {
      continue;
    }
    total += count;
  }
  return adminTelegramStatsSchema.parse({
    days: input.days,
    activeUsers: input.activeUsers,
    activeGroups: input.groups,
    linkedAccounts: input.linkedAccounts,
    privateShare: total === 0 ? null : privateTotal / total,
    perDay: [...perDay].map(([date, counts]) => ({ date, ...counts })),
    fullAnalysisClicks: input.fullAnalysisClicks,
    proClicks: input.proClicks,
    trialsFromBot: fromBot(input.trials),
    proFromBot: fromBot(input.subscriptions),
    generatedAt: input.now.toISOString(),
  });
}
