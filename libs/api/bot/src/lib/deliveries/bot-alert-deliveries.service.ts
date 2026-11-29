import { Injectable, Logger } from '@nestjs/common';
import { alertRowSelect, toAlert } from '@raijin/api-alerts';
import { AnalysisClock } from '@raijin/api-analysis';
import { Prisma, PrismaService } from '@raijin/api-prisma';
import type { BotAlertClaimResponse, BotAlertDelivery, BotAlertResultRequest } from '@raijin/shared-contracts';
import { fromTelegramId } from '../accounts/telegram-ids';

/** Bail d'une livraison réclamée (docs/BOT.md §7) : pas redonnée avant son échéance. */
export const BOT_ALERT_LEASE_MS = 5 * 60_000;
/** Tentatives au plus (chaque réclamation compte) : au-delà, la livraison passe en `failed`. */
export const BOT_ALERT_MAX_ATTEMPTS = 5;
/** Une alerte plus vieille que 24 h n'est plus envoyée dans Telegram (bot arrêté longtemps). */
export const BOT_ALERT_MAX_AGE_MS = 24 * 3_600_000;

const deliverySelect = {
  id: true,
  telegramUserId: true,
  delayed: true,
  leaseUntil: true,
  alert: { select: { ...alertRowSelect, userId: true } },
  account: { select: { userId: true, lang: true, alertsEnabled: true, blockedAt: true, user: { select: { suspendedAt: true } } } },
} satisfies Prisma.TelegramAlertDeliverySelect;
type DeliveryRow = Prisma.TelegramAlertDeliveryGetPayload<{ select: typeof deliverySelect }>;

/** Compteurs de la boîte d'envoi (journal, carte admin). */
export type BotAlertOutboxMetrics = {
  readonly pending: number;
  /** Dues (disponibles, bail libre) mais pas encore réclamées : retard du bot. */
  readonly due: number;
  readonly leased: number;
  readonly sent: number;
  readonly blocked: number;
  readonly failed: number;
};

/**
 * Boîte d'envoi des alertes Telegram (docs/BOT.md §7), côté API : le bot réclame les livraisons dues puis rend
 * le résultat. Exclusivité par bail à comparer-échanger (`UPDATE … WHERE leaseUntil = <valeur lue>`) : deux
 * réclamations simultanées ne reçoivent jamais la même livraison ; un bail expiré (bot arrêté) rend la livraison
 * réclamable, dans la limite de `BOT_ALERT_MAX_ATTEMPTS`. Résultats idempotents (une livraison finale ne change plus).
 * Destinataire revérifié à la réclamation : compte toujours lié **au même utilisateur** que l'alerte, alertes actives,
 * bot non bloqué, compte non suspendu ; sinon la livraison est abandonnée (`failed`), jamais envoyée.
 */
@Injectable()
export class BotAlertDeliveriesService {
  private readonly logger = new Logger('TelegramAlerts');

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: AnalysisClock,
  ) {}

  /** `POST alert-deliveries/claim` : au plus `limit` livraisons dues, les plus anciennes d'abord, sous bail de 5 min. */
  async claim(limit: number): Promise<BotAlertClaimResponse> {
    const now = this.clock.now();
    const expired = await this.expire(now);
    const candidates = await this.prisma.telegramAlertDelivery.findMany({
      where: {
        status: 'pending',
        availableAt: { lte: now },
        attempts: { lt: BOT_ALERT_MAX_ATTEMPTS },
        OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
      },
      orderBy: [{ availableAt: 'asc' }, { id: 'asc' }],
      take: limit,
      select: deliverySelect,
    });
    const deliveries: BotAlertDelivery[] = [];
    let dropped = 0;
    for (const row of candidates) {
      const view = this.eligible(row);
      if (!view) {
        dropped += await this.finish(row.id, 'failed');
        continue;
      }
      // Comparer-échanger sur le bail lu : une autre réclamation passée entre-temps fait échouer celle-ci.
      const leased = await this.prisma.telegramAlertDelivery.updateMany({
        where: { id: row.id, status: 'pending', leaseUntil: row.leaseUntil },
        data: { leaseUntil: new Date(now.getTime() + BOT_ALERT_LEASE_MS), attempts: { increment: 1 } },
      });
      if (leased.count === 1) deliveries.push(view);
    }
    if (deliveries.length > 0 || dropped > 0 || expired > 0) {
      this.logger.log(`claim claimed=${deliveries.length} dropped=${dropped} expired=${expired}`);
    }
    return { deliveries };
  }

  /**
   * `POST alert-deliveries/:id/result` : `sent` ; `retry` (429, panne : disponible après `retryAfterSeconds`, puis
   * `failed` au plafond) ; `failed` ; `blocked` (403 : `blockedAt` posé, livraisons en attente du compte coupées).
   * Inconnue (purgée, alerte supprimée), jamais réclamée ou déjà finale : sans effet (204).
   */
  async result(id: string, request: BotAlertResultRequest): Promise<void> {
    const now = this.clock.now();
    const row = await this.prisma.telegramAlertDelivery.findUnique({
      where: { id },
      select: { id: true, status: true, leaseUntil: true, attempts: true, telegramUserId: true },
    });
    if (!row || row.status !== 'pending' || row.leaseUntil === null) return;
    switch (request.status) {
      case 'sent':
        await this.prisma.telegramAlertDelivery.updateMany({
          where: { id, status: 'pending' },
          data: { status: 'sent', sentAt: now, leaseUntil: null },
        });
        return;
      case 'failed':
        await this.finish(id, 'failed');
        return;
      case 'retry':
        if (row.attempts >= BOT_ALERT_MAX_ATTEMPTS) {
          await this.finish(id, 'failed');
          return;
        }
        await this.prisma.telegramAlertDelivery.updateMany({
          where: { id, status: 'pending' },
          data: { availableAt: new Date(now.getTime() + request.retryAfterSeconds * 1_000), leaseUntil: null },
        });
        return;
      case 'blocked':
        await this.prisma.$transaction(async (tx) => {
          await tx.telegramAccount.updateMany({ where: { telegramUserId: row.telegramUserId, blockedAt: null }, data: { blockedAt: now } });
          await tx.telegramAlertDelivery.updateMany({
            where: { telegramUserId: row.telegramUserId, status: 'pending' },
            data: { status: 'blocked', leaseUntil: null },
          });
        });
        this.logger.log('result blocked: alertes Telegram du compte coupées');
        return;
    }
  }

  /** Compteurs par statut ; `due` = en attente, disponibles et sans bail actif. */
  async metrics(now: Date = this.clock.now()): Promise<BotAlertOutboxMetrics> {
    const count = (where: Prisma.TelegramAlertDeliveryWhereInput) => this.prisma.telegramAlertDelivery.count({ where });
    const [pending, due, leased, sent, blocked, failed] = await Promise.all([
      count({ status: 'pending' }),
      count({ status: 'pending', availableAt: { lte: now }, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] }),
      count({ status: 'pending', leaseUntil: { gt: now } }),
      count({ status: 'sent' }),
      count({ status: 'blocked' }),
      count({ status: 'failed' }),
    ]);
    return { pending, due, leased, sent, blocked, failed };
  }

  /** En attente trop vieilles ou au plafond de tentatives (bail échu) : abandonnées. */
  private async expire(now: Date): Promise<number> {
    const { count } = await this.prisma.telegramAlertDelivery.updateMany({
      where: {
        status: 'pending',
        OR: [
          { createdAt: { lt: new Date(now.getTime() - BOT_ALERT_MAX_AGE_MS) } },
          { attempts: { gte: BOT_ALERT_MAX_ATTEMPTS }, leaseUntil: { lte: now } },
        ],
      },
      data: { status: 'failed', leaseUntil: null },
    });
    return count;
  }

  private async finish(id: string, status: 'failed'): Promise<number> {
    const { count } = await this.prisma.telegramAlertDelivery.updateMany({
      where: { id, status: 'pending' },
      data: { status, leaseUntil: null },
    });
    return count;
  }

  /** Vue contractuelle si le destinataire est toujours éligible, sinon `null`. */
  private eligible(row: DeliveryRow): BotAlertDelivery | null {
    const account = row.account;
    if (!account.userId || account.userId !== row.alert.userId) return null;
    if (!account.alertsEnabled || account.blockedAt || !account.user || account.user.suspendedAt) return null;
    const alert = toAlert(row.alert);
    if (!alert) return null;
    return { id: row.id, telegramUserId: fromTelegramId(row.telegramUserId), lang: account.lang, delayed: row.delayed, alert };
  }
}
