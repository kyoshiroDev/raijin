import { testConfig } from '@raijin/api-core';
import type { PrismaService } from '@raijin/api-prisma';
import type { WatchEvent, WatchSnapshot } from '@raijin/shared-contracts';
import { MemoryPrisma } from '../../testing/memory-prisma';
import { RecordingJobQueue } from '../jobs/job-queue';
import { EventRecorderService } from '../watch/event-recorder.service';

const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const NOW = new Date('2026-11-26T12:00:00.000Z');
const FREE = '0195a0c4-0000-7000-8000-000000000001';
const PRO = '0195a0c4-0000-7000-8000-000000000002';
const TRIAL = '0195a0c4-0000-7000-8000-000000000003';
const OFF = '0195a0c4-0000-7000-8000-000000000004';
const BLOCKED = '0195a0c4-0000-7000-8000-000000000005';
const SUSPENDED = '0195a0c4-0000-7000-8000-000000000006';
const UNLINKED = '0195a0c4-0000-7000-8000-000000000007';

function user(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    plan: 'FREE',
    emailVerifiedAt: new Date('2026-11-01T00:00:00.000Z'),
    trialStatus: 'NONE',
    trialStartedAt: null,
    trialEndsAt: null,
    trialEndScreenSeenAt: null,
    proGrantedUntil: null,
    suspendedAt: null,
    ...extra,
  };
}

function event(dedupe: string): WatchEvent {
  return {
    type: 'mint_reactivated',
    payload: { revokedObservedAt: '2026-11-26T11:00:00.000Z' },
    severity: 'danger',
    dedupeKey: `mint_reactivated:${dedupe}`,
    detectedAt: NOW.toISOString(),
  } as WatchEvent;
}

function setup(env: Record<string, string> = {}) {
  let now = NOW;
  const prisma = new MemoryPrisma();
  const recorder = new EventRecorderService(prisma as unknown as PrismaService, new RecordingJobQueue(), { now: () => now }, testConfig({ ALERT_COOLDOWN_MINUTES: '0', ...env }));
  prisma.tables['mintWatchState']?.push({ mint: MINT, revision: 0, snapshot: null });
  const users = [
    user(FREE),
    user(PRO, { plan: 'PRO' }),
    user(TRIAL, { trialStatus: 'ACTIVE', trialStartedAt: new Date(NOW.getTime() - 86_400_000), trialEndsAt: new Date(NOW.getTime() + 86_400_000) }),
    user(OFF),
    user(BLOCKED),
    user(SUSPENDED, { suspendedAt: new Date('2026-11-20T00:00:00.000Z') }),
    user(UNLINKED),
  ];
  prisma.tables['user']?.push(...users);
  for (const row of users) prisma.tables['watch']?.push({ id: `w-${row.id}`, userId: row.id, mint: MINT, status: 'active', createdAt: new Date(NOW.getTime() - 3_600_000) });
  const accounts: [bigint, string | null, Record<string, unknown>][] = [
    [1n, FREE, {}],
    [2n, PRO, {}],
    [3n, TRIAL, {}],
    [4n, OFF, { alertsEnabled: false }],
    [5n, BLOCKED, { blockedAt: new Date('2026-11-25T00:00:00.000Z') }],
    [6n, SUSPENDED, {}],
    [7n, null, {}],
  ];
  for (const [telegramUserId, userId, extra] of accounts) prisma.tables['telegramAccount']?.push({ telegramUserId, userId, alertsEnabled: true, blockedAt: null, ...extra });
  const record = (events: WatchEvent[], revision = 0) =>
    recorder.record({ mint: MINT, revision, next: {} as WatchSnapshot, events });
  return { prisma, record, later: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

describe('Boîte d’envoi Telegram à la création des alertes', () => {
  it('une livraison par compte lié éligible : Gratuit retardé (600 s, delayed), Pro et essai immédiats', async () => {
    const t = setup();
    const result = await t.record([event('a')]);
    expect(result).toMatchObject({ alerts: 7, telegramDeliveries: 3 });
    const deliveries = t.prisma.tables['telegramAlertDelivery'] ?? [];
    const alerts = t.prisma.tables['alert'] ?? [];
    const byUser = (userId: string) => deliveries.find((row) => alerts.find((alert) => alert['id'] === row['alertId'])?.['userId'] === userId);
    expect(byUser(FREE)).toMatchObject({ telegramUserId: 1n, delayed: true, availableAt: new Date(NOW.getTime() + 600_000), status: 'pending' });
    expect(byUser(PRO)).toMatchObject({ telegramUserId: 2n, delayed: false, availableAt: NOW });
    expect(byUser(TRIAL)).toMatchObject({ telegramUserId: 3n, delayed: false, availableAt: NOW });
    // Alertes coupées, bot bloqué, compte suspendu, Telegram non lié : rien.
    for (const userId of [OFF, BLOCKED, SUSPENDED, UNLINKED]) expect(byUser(userId)).toBeUndefined();
  });

  it('délai Gratuit configurable (BOT_FREE_ALERT_DELAY_SECONDS=0 : immédiat, pas de mention)', async () => {
    const t = setup({ BOT_FREE_ALERT_DELAY_SECONDS: '0' });
    await t.record([event('a')]);
    const free = (t.prisma.tables['telegramAlertDelivery'] ?? []).find((row) => row['telegramUserId'] === 1n);
    expect(free).toMatchObject({ delayed: false, availableAt: NOW });
  });

  it('reprise de la même passe : aucune livraison de plus ; compte lié après coup : pas d’ancienne alerte', async () => {
    const t = setup();
    await t.record([event('a')]);
    expect(t.prisma.tables['telegramAlertDelivery']).toHaveLength(3);
    // Le compte non lié se lie, puis la passe est rejouée (même événement) : l'alerte existante n'est pas renvoyée.
    const unlinked = t.prisma.tables['telegramAccount']?.find((row) => row['telegramUserId'] === 7n);
    if (unlinked) unlinked['userId'] = UNLINKED;
    t.later(60_000);
    expect(await t.record([event('a')], 1)).toMatchObject({ alerts: 0, telegramDeliveries: 0 });
    expect(t.prisma.tables['telegramAlertDelivery']).toHaveLength(3);
    // Nouvel événement : le compte lié depuis reçoit, lui aussi.
    expect(await t.record([event('b')], 2)).toMatchObject({ telegramDeliveries: 4 });
  });

  it('conflit de révision : rien n’est écrit, aucune livraison', async () => {
    const t = setup();
    expect(await t.record([event('a')], 5)).toEqual({ conflict: true, events: 0, skippedByCooldown: 0, alerts: 0, telegramDeliveries: 0 });
    expect(t.prisma.tables['telegramAlertDelivery']).toHaveLength(0);
  });
});
