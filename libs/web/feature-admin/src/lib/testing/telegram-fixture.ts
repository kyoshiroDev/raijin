import type { AdminTelegramStats } from '@raijin/shared-contracts';

/** Carte « Telegram » simulée (agrégats seulement, 30 jours, 3 jours de série). */
export const ADMIN_TELEGRAM_FIXTURE: AdminTelegramStats = {
  days: 30,
  activeUsers: 184,
  activeGroups: 12,
  linkedAccounts: 41,
  privateShare: 0.68,
  perDay: [
    { date: '2026-11-24', privateScans: 40, groupScans: 18 },
    { date: '2026-11-25', privateScans: 52, groupScans: 25 },
    { date: '2026-11-26', privateScans: 31, groupScans: 14 },
  ],
  fullAnalysisClicks: 96,
  proClicks: 23,
  trialsFromBot: 7,
  proFromBot: 2,
  generatedAt: '2026-11-26T10:00:00.000Z',
};
