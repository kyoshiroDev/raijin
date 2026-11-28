import { testConfig } from '@raijin/api-core';
import type { JobRegistry, JobRunService } from '@raijin/api-alerts';
import type { PrismaService } from '@raijin/api-prisma';
import { botAlertClaimResponseSchema } from '@raijin/shared-contracts';
import { MemoryBotDb, type MemoryDeliveryRow } from '../../testing/memory-bot-db';
import { TELEGRAM_DELIVERY_PURGE_JOB, TelegramDeliveryPurgeService } from '../jobs/telegram-delivery-purge.service';
import { BOT_ALERT_LEASE_MS, BOT_ALERT_MAX_ATTEMPTS, BotAlertDeliveriesService } from './bot-alert-deliveries.service';

const NOW = new Date('2026-11-26T12:00:00.000Z');
const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const FREE_USER = '0195a0c4-0000-7000-8000-000000000001';
const PRO_USER = '0195a0c4-0000-7000-8000-000000000002';
const FREE_TG = 111n;
const PRO_TG = 222n;
const id = (n: number) => `0195a0c4-0000-7000-8000-0000000001${String(n).padStart(2, '0')}`;
const alertId = (n: number) => `0195a0c4-0000-7000-8000-0000000002${String(n).padStart(2, '0')}`;

function setup() {
  let now = NOW;
  const db = new MemoryBotDb();
  db.addUser({ id: FREE_USER });
  db.addUser({ id: PRO_USER, plan: 'PRO' });
  for (const [telegramUserId, userId] of [
    [FREE_TG, FREE_USER],
    [PRO_TG, PRO_USER],
  ] as const) {
    db.accounts.set(telegramUserId, {
      telegramUserId,
      userId,
      lang: telegramUserId === FREE_TG ? 'fr' : 'en',
      langExplicit: false,
      alertsEnabled: true,
      linkedAt: NOW,
      blockedAt: null,
      refCode: null,
      lastSeenAt: NOW,
    });
  }
  let n = 0;
  /** Alerte + livraison (planification de B5 : Gratuit +600 s et `delayed`, Pro immédiate). */
  const deliver = (telegramUserId: bigint, overrides: Partial<MemoryDeliveryRow> = {}): MemoryDeliveryRow => {
    n += 1;
    const userId = telegramUserId === FREE_TG ? FREE_USER : PRO_USER;
    const free = telegramUserId === FREE_TG;
    db.alerts.push({
      id: alertId(n),
      userId,
      mint: MINT,
      type: 'mint_reactivated',
      severity: 'danger',
      payload: { revokedObservedAt: '2026-11-26T11:00:00.000Z' },
      token: { mint: MINT, name: 'Jeton <b>', symbol: 'JTN', decimals: 6, tokenProgram: 'spl-token', untrusted: true },
      readAt: null,
      createdAt: now,
    });
    const row: MemoryDeliveryRow = {
      id: id(n),
      alertId: alertId(n),
      telegramUserId,
      delayed: free,
      status: 'pending',
      availableAt: new Date(now.getTime() + (free ? 600_000 : 0)),
      leaseUntil: null,
      attempts: 0,
      sentAt: null,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    };
    db.deliveries.push(row);
    return row;
  };
  const service = new BotAlertDeliveriesService(db as unknown as PrismaService, { now: () => now });
  const later = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  return { db, service, deliver, later, now: () => now };
}

describe('BotAlertDeliveriesService : réclamation', () => {
  it('Pro immédiate, Gratuit après 600 s avec `delayed` ; vue au contrat (langue du compte, alerte de l’app)', async () => {
    const t = setup();
    const free = t.deliver(FREE_TG);
    const pro = t.deliver(PRO_TG);
    const first = await t.service.claim(10);
    expect(botAlertClaimResponseSchema.parse(first)).toEqual(first);
    expect(first.deliveries).toEqual([
      expect.objectContaining({ id: pro.id, telegramUserId: '222', lang: 'en', delayed: false, alert: expect.objectContaining({ id: pro.alertId, type: 'mint_reactivated', mint: MINT }) }),
    ]);
    await t.service.result(pro.id, { status: 'sent' });
    t.later(599_000);
    expect((await t.service.claim(10)).deliveries).toHaveLength(0);
    t.later(1_000);
    const second = await t.service.claim(10);
    expect(second.deliveries).toEqual([expect.objectContaining({ id: free.id, telegramUserId: '111', lang: 'fr', delayed: true })]);
    expect(free).toMatchObject({ attempts: 1, leaseUntil: new Date(t.now().getTime() + BOT_ALERT_LEASE_MS) });
  });

  it('bail exclusif : deux réclamations simultanées ne reçoivent jamais la même livraison', async () => {
    const t = setup();
    for (let i = 0; i < 6; i += 1) t.deliver(PRO_TG);
    const [a, b] = await Promise.all([t.service.claim(6), t.service.claim(6)]);
    const ids = [...a.deliveries, ...b.deliveries].map((delivery) => delivery.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    expect(t.db.deliveries.every((row) => row.attempts === 1)).toBe(true);
    // Sous bail : rien à redonner.
    expect((await t.service.claim(10)).deliveries).toHaveLength(0);
  });

  it('bail expiré (bot arrêté) : redonnée, puis abandonnée au plafond de tentatives', async () => {
    const t = setup();
    const row = t.deliver(PRO_TG);
    for (let attempt = 1; attempt <= BOT_ALERT_MAX_ATTEMPTS; attempt += 1) {
      expect((await t.service.claim(10)).deliveries.map((d) => d.id)).toEqual([row.id]);
      t.later(BOT_ALERT_LEASE_MS - 1);
      expect((await t.service.claim(10)).deliveries).toHaveLength(0);
      t.later(1);
    }
    expect(row.attempts).toBe(BOT_ALERT_MAX_ATTEMPTS);
    expect((await t.service.claim(10)).deliveries).toHaveLength(0);
    expect(row).toMatchObject({ status: 'failed', leaseUntil: null });
  });

  it('limite respectée, plus anciennes d’abord ; alerte de plus de 24 h abandonnée', async () => {
    const t = setup();
    const stale = t.deliver(PRO_TG, { createdAt: new Date(NOW.getTime() - 25 * 3_600_000), availableAt: new Date(NOW.getTime() - 25 * 3_600_000) });
    const older = t.deliver(PRO_TG, { availableAt: new Date(NOW.getTime() - 60_000) });
    t.deliver(PRO_TG);
    const claimed = await t.service.claim(1);
    expect(claimed.deliveries.map((d) => d.id)).toEqual([older.id]);
    expect(stale.status).toBe('failed');
  });

  it('destinataire plus éligible : alertes coupées, bot bloqué, compte suspendu, délié ou relié à un autre compte → jamais envoyée', async () => {
    const t = setup();
    const rows = [t.deliver(PRO_TG), t.deliver(FREE_TG, { availableAt: NOW })];
    const pro = t.db.accounts.get(PRO_TG);
    const free = t.db.accounts.get(FREE_TG);
    if (!pro || !free) throw new Error('fixture');
    // Le compte Telegram du Pro est relié à l'utilisateur Gratuit : l'alerte du Pro ne doit pas partir chez lui.
    t.db.accounts.set(PRO_TG, { ...pro, userId: FREE_USER });
    t.db.accounts.set(FREE_TG, { ...free, alertsEnabled: false });
    expect((await t.service.claim(10)).deliveries).toHaveLength(0);
    expect(rows.map((row) => row.status)).toEqual(['failed', 'failed']);

    const blocked = setup();
    blocked.db.accounts.set(PRO_TG, { ...(blocked.db.accounts.get(PRO_TG) as NonNullable<ReturnType<typeof blocked.db.accounts.get>>), blockedAt: NOW });
    const suspended = blocked.db.users.get(FREE_USER);
    if (suspended) suspended.suspendedAt = NOW;
    blocked.deliver(PRO_TG);
    blocked.deliver(FREE_TG, { availableAt: NOW });
    expect((await blocked.service.claim(10)).deliveries).toHaveLength(0);
    expect(blocked.db.deliveries.every((row) => row.status === 'failed')).toBe(true);
  });
});

describe('BotAlertDeliveriesService : résultats', () => {
  it('sent : finale et idempotente (un second résultat ne change rien)', async () => {
    const t = setup();
    const row = t.deliver(PRO_TG);
    await t.service.claim(10);
    await t.service.result(row.id, { status: 'sent' });
    expect(row).toMatchObject({ status: 'sent', sentAt: NOW, leaseUntil: null });
    await t.service.result(row.id, { status: 'failed' });
    await t.service.result(row.id, { status: 'blocked' });
    expect(row.status).toBe('sent');
    expect(t.db.accounts.get(PRO_TG)?.blockedAt).toBeNull();
    // Inconnue ou jamais réclamée : sans effet.
    await t.service.result(id(99), { status: 'sent' });
    const unclaimed = t.deliver(PRO_TG);
    await t.service.result(unclaimed.id, { status: 'sent' });
    expect(unclaimed.status).toBe('pending');
  });

  it('retry (429) : redonnée après retry_after, puis envoyée ; au plafond → failed', async () => {
    const t = setup();
    const row = t.deliver(PRO_TG);
    await t.service.claim(10);
    await t.service.result(row.id, { status: 'retry', retryAfterSeconds: 30 });
    expect(row).toMatchObject({ status: 'pending', leaseUntil: null, availableAt: new Date(NOW.getTime() + 30_000) });
    t.later(29_000);
    expect((await t.service.claim(10)).deliveries).toHaveLength(0);
    t.later(1_000);
    expect((await t.service.claim(10)).deliveries.map((d) => d.id)).toEqual([row.id]);
    await t.service.result(row.id, { status: 'sent' });
    expect(row.status).toBe('sent');

    const capped = t.deliver(PRO_TG, { attempts: BOT_ALERT_MAX_ATTEMPTS - 1 });
    await t.service.claim(10);
    await t.service.result(capped.id, { status: 'retry', retryAfterSeconds: 1 });
    expect(capped.status).toBe('failed');
  });

  it('blocked (403) : blockedAt posé, livraisons en attente du compte coupées, autres comptes intacts', async () => {
    const t = setup();
    const row = t.deliver(PRO_TG);
    const waiting = t.deliver(PRO_TG, { availableAt: new Date(NOW.getTime() + 60_000) });
    const other = t.deliver(FREE_TG);
    await t.service.claim(10);
    await t.service.result(row.id, { status: 'blocked' });
    expect(t.db.accounts.get(PRO_TG)?.blockedAt).toEqual(NOW);
    expect([row.status, waiting.status, other.status]).toEqual(['blocked', 'blocked', 'pending']);
    t.later(600_000);
    expect((await t.service.claim(10)).deliveries.map((d) => d.id)).toEqual([other.id]);
  });

  it('failed : abandon définitif', async () => {
    const t = setup();
    const row = t.deliver(PRO_TG);
    await t.service.claim(10);
    await t.service.result(row.id, { status: 'failed' });
    expect(row).toMatchObject({ status: 'failed', leaseUntil: null });
  });
});

describe('Purge et métriques de la boîte d’envoi', () => {
  it('métriques par statut ; purge des livraisons de plus de 30 jours (job maintenance)', async () => {
    const t = setup();
    const sent = t.deliver(PRO_TG);
    t.deliver(PRO_TG, { createdAt: new Date(NOW.getTime() - 31 * 86_400_000), status: 'failed' });
    t.deliver(FREE_TG);
    t.deliver(PRO_TG, { leaseUntil: new Date(NOW.getTime() + 60_000) });
    await t.service.claim(1);
    await t.service.result(sent.id, { status: 'sent' });
    expect(await t.service.metrics(NOW)).toEqual({ pending: 2, due: 0, leased: 1, sent: 1, blocked: 0, failed: 1 });
    expect(await t.service.metrics(new Date(NOW.getTime() + 600_000))).toMatchObject({ due: 2, leased: 0 });

    const registered: { name: string; queue: string }[] = [];
    const registry = { register: (job: { name: string; queue: string }) => registered.push(job) } as unknown as JobRegistry;
    const runs = { track: async (_job: string, task: () => Promise<unknown>) => task() } as unknown as JobRunService;
    const purge = new TelegramDeliveryPurgeService(t.db as unknown as PrismaService, registry, runs, t.service, testConfig());
    purge.onModuleInit();
    expect(registered).toEqual([expect.objectContaining({ name: TELEGRAM_DELIVERY_PURGE_JOB, queue: 'maintenance' })]);
    expect(await purge.purge(NOW)).toMatchObject({ purged: 1, outbox: { failed: 0, sent: 1 } });
    expect(t.db.deliveries).toHaveLength(3);
  });
});
