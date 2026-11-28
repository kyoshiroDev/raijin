import type { PrismaService } from '@raijin/api-prisma';
import { MemoryAdminStore } from '../common/admin-store';
import { AdminTelegramService } from './admin-telegram.service';
import { computeTelegramStats, telegramPeriodStart, type TelegramStatsInput } from './telegram-stats';

const NOW = new Date('2026-11-26T15:30:00.000Z');
const BASE: TelegramStatsInput = {
  days: 7,
  now: NOW,
  activeUsers: 9,
  groups: 2,
  linkedAccounts: 3,
  fullAnalysisClicks: 6,
  proClicks: 2,
  scans: [],
  trials: [],
  subscriptions: [],
};

describe('computeTelegramStats (fixtures)', () => {
  it('une ligne par jour de la période, zéros compris, aujourd’hui inclus', () => {
    const stats = computeTelegramStats(BASE);
    expect(telegramPeriodStart(7, NOW)).toBe('2026-11-20');
    expect(stats.perDay.map((d) => d.date)).toEqual(['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26']);
    expect(stats.perDay.every((d) => d.privateScans === 0 && d.groupScans === 0)).toBe(true);
    expect(stats.privateShare).toBeNull();
    expect(stats).toMatchObject({ days: 7, activeUsers: 9, activeGroups: 2, linkedAccounts: 3, fullAnalysisClicks: 6, proClicks: 2, generatedAt: NOW.toISOString() });
  });

  it('analyses par jour privé / groupe et part privée ; lignes hors période ou de type inconnu ignorées', () => {
    const stats = computeTelegramStats({
      ...BASE,
      scans: [
        { day: '2026-11-25', chatKind: 'private', count: 6 },
        { day: '2026-11-25', chatKind: 'group', count: 2 },
        { day: '2026-11-26', chatKind: 'group', count: 2 },
        { day: '2026-11-10', chatKind: 'private', count: 50 },
        { day: '2026-11-26', chatKind: 'channel', count: 40 },
        { day: '2026-11-26', chatKind: null, count: 40 },
      ],
    });
    expect(stats.perDay.at(-2)).toEqual({ date: '2026-11-25', privateScans: 6, groupScans: 2 });
    expect(stats.perDay.at(-1)).toEqual({ date: '2026-11-26', privateScans: 0, groupScans: 2 });
    expect(stats.privateShare).toBeCloseTo(0.6);
  });

  it('conversions venues du bot : utm_source=telegram ou compte lié avant la conversion', () => {
    const at = new Date('2026-11-24T10:00:00Z');
    const stats = computeTelegramStats({
      ...BASE,
      trials: [
        { utmSource: 'telegram', telegramLinkedAt: null, convertedAt: at },
        { utmSource: null, telegramLinkedAt: new Date('2026-11-23T10:00:00Z'), convertedAt: at },
        { utmSource: 'google', telegramLinkedAt: new Date('2026-11-25T10:00:00Z'), convertedAt: at },
      ],
      subscriptions: [
        { utmSource: ' Telegram ', telegramLinkedAt: null, convertedAt: at },
        { utmSource: null, telegramLinkedAt: null, convertedAt: at },
      ],
    });
    expect(stats.trialsFromBot).toBe(2);
    expect(stats.proFromBot).toBe(1);
  });

  it('période de 90 jours', () => {
    expect(computeTelegramStats({ ...BASE, days: 90 }).perDay).toHaveLength(90);
  });
});

describe('AdminTelegramService (base simulée)', () => {
  function fakePrisma() {
    const calls = { telegramAccount: [] as unknown[], telegramChat: [] as unknown[], productEvent: [] as unknown[], raw: 0 };
    const raw = [
      [
        { day: '2026-11-26', chatKind: 'private', count: 3 },
        { day: '2026-11-26', chatKind: 'group', count: 1 },
      ],
      [{ utmSource: 'telegram', telegramLinkedAt: null, convertedAt: new Date('2026-11-25T00:00:00Z') }],
      [{ utmSource: null, telegramLinkedAt: new Date('2026-11-01T00:00:00Z'), convertedAt: new Date('2026-11-26T09:00:00Z') }],
    ];
    const prisma = {
      telegramAccount: { count: jest.fn(async (args: { where: Record<string, unknown> }) => (calls.telegramAccount.push(args.where), 'lastSeenAt' in args.where ? 11 : 4)) },
      telegramChat: { count: jest.fn(async (args: { where: unknown }) => (calls.telegramChat.push(args.where), 2)) },
      productEvent: { count: jest.fn(async (args: { where: { type: string } }) => (calls.productEvent.push(args.where), args.where.type === 'bot_pro_click' ? 1 : 5)) },
      $queryRaw: jest.fn(async () => raw[calls.raw++]),
    };
    return { prisma: prisma as unknown as PrismaService, calls, mock: prisma };
  }

  it('assemble la carte depuis la base, sans identifiant, et la met en cache', async () => {
    const { prisma, calls, mock } = fakePrisma();
    const service = new AdminTelegramService(prisma, new MemoryAdminStore());
    const stats = await service.stats({ days: 7 }, NOW);
    expect(stats).toMatchObject({ days: 7, activeUsers: 11, activeGroups: 2, linkedAccounts: 4, fullAnalysisClicks: 5, proClicks: 1, trialsFromBot: 1, proFromBot: 1, privateShare: 0.75 });
    expect(stats.perDay).toHaveLength(7);
    expect(calls.telegramChat[0]).toEqual({ type: { in: ['group', 'supergroup'] }, status: 'member' });
    expect(calls.telegramAccount).toContainEqual({ userId: { not: null } });
    expect(calls.telegramAccount).toContainEqual({ lastSeenAt: { gte: new Date('2026-11-20T00:00:00.000Z'), lte: NOW } });
    expect(JSON.stringify(stats)).not.toMatch(/telegramUserId|chatId|email|userId/);
    await service.stats({ days: 7 }, NOW);
    expect(mock.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it('30 jours par défaut', async () => {
    const { prisma } = fakePrisma();
    expect((await new AdminTelegramService(prisma, new MemoryAdminStore()).stats({}, NOW)).days).toBe(30);
  });
});
