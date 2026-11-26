import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '@raijin/api-prisma';
import { BOT_UTM_SOURCE, type AdminTelegramQuery, type AdminTelegramStats } from '@raijin/shared-contracts';
import { AdminStore, cached } from '../common/admin-store';
import { dayStart, utcDay } from '../common/range';
import {
  ADMIN_TELEGRAM_DEFAULT_DAYS,
  computeTelegramStats,
  telegramPeriodStart,
  type TelegramConversionRow,
  type TelegramScanCount,
} from './telegram-stats';

/** Cache de la carte « Telegram » (calcul en direct, comme l'écran Acquisition). */
export const TELEGRAM_STATS_CACHE_TTL_S = 300;

/**
 * Carte « Telegram » de l'admin (`GET admin/telegram`, docs/BOT.md §9) : agrégats `TelegramAccount`, `TelegramChat`,
 * `ProductEvent` (`bot_*`) et conversions attribuées au bot. Aucun identifiant Telegram, aucun utilisateur ne sort
 * de la base : seuls des comptes et des dates de conversion sont lus.
 */
@Injectable()
export class AdminTelegramService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(AdminStore) private readonly store: AdminStore,
  ) {}

  stats(query: AdminTelegramQuery, now: Date): Promise<AdminTelegramStats> {
    const days = query.days ?? ADMIN_TELEGRAM_DEFAULT_DAYS;
    return cached(this.store, `admin:telegram:${days}:${utcDay(now)}`, TELEGRAM_STATS_CACHE_TTL_S, () => this.compute(days, now));
  }

  private async compute(days: number, now: Date): Promise<AdminTelegramStats> {
    const start = dayStart(telegramPeriodStart(days, now));
    const inPeriod = { gte: start, lte: now };
    const [activeUsers, groups, linkedAccounts, fullAnalysisClicks, proClicks, scans, trials, subscriptions] = await Promise.all([
      this.prisma.telegramAccount.count({ where: { lastSeenAt: inPeriod } }),
      this.prisma.telegramChat.count({ where: { type: { in: ['group', 'supergroup'] }, status: 'member' } }),
      this.prisma.telegramAccount.count({ where: { userId: { not: null } } }),
      this.prisma.productEvent.count({ where: { type: 'bot_click_full_analysis', createdAt: inPeriod } }),
      this.prisma.productEvent.count({ where: { type: 'bot_pro_click', createdAt: inPeriod } }),
      this.prisma.$queryRaw<TelegramScanCount[]>`
        SELECT to_char(e."createdAt", 'YYYY-MM-DD') AS "day",
          e."properties"->>'chatKind' AS "chatKind",
          count(*)::int AS "count"
        FROM "ProductEvent" e
        WHERE e."type" = 'bot_scan' AND e."createdAt" >= ${start} AND e."createdAt" <= ${now}
          AND e."properties"->>'outcome' IN ('ok', 'degraded')
        GROUP BY 1, 2`,
      this.prisma.$queryRaw<TelegramConversionRow[]>`
        SELECT u."utmSource" AS "utmSource", t."linkedAt" AS "telegramLinkedAt", u."trialStartedAt" AS "convertedAt"
        FROM "User" u
        LEFT JOIN "TelegramAccount" t ON t."userId" = u."id"
        WHERE u."trialStartedAt" >= ${start} AND u."trialStartedAt" <= ${now}
          AND (t."userId" IS NOT NULL OR lower(trim(u."utmSource")) = ${BOT_UTM_SOURCE})`,
      this.prisma.$queryRaw<TelegramConversionRow[]>`
        SELECT u."utmSource" AS "utmSource", t."linkedAt" AS "telegramLinkedAt", f."firstAt" AS "convertedAt"
        FROM (SELECT s."userId", min(s."createdAt") AS "firstAt" FROM "Subscription" s GROUP BY 1) f
        JOIN "User" u ON u."id" = f."userId"
        LEFT JOIN "TelegramAccount" t ON t."userId" = u."id"
        WHERE f."firstAt" >= ${start} AND f."firstAt" <= ${now}
          AND (t."userId" IS NOT NULL OR lower(trim(u."utmSource")) = ${BOT_UTM_SOURCE})`,
    ]);
    return computeTelegramStats({ days, now, activeUsers, groups, linkedAccounts, fullAnalysisClicks, proClicks, scans, trials, subscriptions });
  }
}
