import { adminTelegramStatsSchema } from './admin';

const STATS = {
  days: 7,
  activeUsers: 12,
  activeGroups: 3,
  linkedAccounts: 4,
  privateShare: 0.75,
  perDay: [{ date: '2026-11-26', privateScans: 3, groupScans: 1 }],
  fullAnalysisClicks: 5,
  proClicks: 2,
  trialsFromBot: 1,
  proFromBot: 0,
  generatedAt: '2026-11-26T10:00:00.000Z',
};

describe('carte admin « Telegram »', () => {
  it('valide des agrégats sans donnée personnelle', () => {
    expect(adminTelegramStatsSchema.parse(STATS)).toEqual(STATS);
  });

  it('refuse un compteur négatif, une part hors bornes ou plus de 90 jours', () => {
    expect(adminTelegramStatsSchema.safeParse({ ...STATS, proClicks: -1 }).success).toBe(false);
    expect(adminTelegramStatsSchema.safeParse({ ...STATS, privateShare: 1.2 }).success).toBe(false);
    expect(adminTelegramStatsSchema.safeParse({ ...STATS, days: 91 }).success).toBe(false);
  });

  it('accepte une part privée nulle sans analyse', () => {
    expect(adminTelegramStatsSchema.parse({ ...STATS, privateShare: null, perDay: [] }).privateShare).toBeNull();
  });
});
