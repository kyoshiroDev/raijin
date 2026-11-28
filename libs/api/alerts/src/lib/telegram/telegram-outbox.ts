import { PLAN_POLICY_USER_SELECT, resolvePlanPolicy, telegramAlertSchedule, type PlanPolicyLimits } from '@raijin/api-core';
import type { Prisma } from '@raijin/api-prisma';

/** Alerte tout juste créée, à recopier dans la boîte d'envoi Telegram. */
export interface TelegramOutboxAlert {
  readonly id: string;
  readonly userId: string;
  readonly createdAt: Date;
}

/**
 * Comptes Telegram destinataires (docs/BOT.md §7) : lié à l'utilisateur de l'alerte, alertes actives, bot non bloqué,
 * compte Raijin non suspendu. Le plan est relu ici, au moment de la création de l'alerte (B5).
 */
export const TELEGRAM_RECIPIENT_SELECT = {
  telegramUserId: true,
  userId: true,
  user: { select: { ...PLAN_POLICY_USER_SELECT, suspendedAt: true } },
} as const;

/**
 * Crée une `TelegramAlertDelivery` par alerte et compte Telegram lié éligible, dans la transaction qui a créé les
 * alertes (une alerte validée a toujours sa livraison, une transaction annulée n'en laisse aucune). Gratuit :
 * disponible à `createdAt + BOT_FREE_ALERT_DELAY_SECONDS` et `delayed` ; Pro, essai, Pro offert : immédiate.
 * Idempotent (`@@unique([alertId, telegramUserId])`, `skipDuplicates`). Renvoie le nombre de livraisons créées.
 */
export async function scheduleTelegramDeliveries(
  tx: Prisma.TransactionClient,
  alerts: readonly TelegramOutboxAlert[],
  limits: PlanPolicyLimits,
): Promise<number> {
  if (alerts.length === 0) return 0;
  const userIds = [...new Set(alerts.map((alert) => alert.userId))];
  const recipients = await tx.telegramAccount.findMany({
    where: { userId: { in: userIds }, alertsEnabled: true, blockedAt: null },
    select: TELEGRAM_RECIPIENT_SELECT,
  });
  const data: Prisma.TelegramAlertDeliveryCreateManyInput[] = [];
  for (const recipient of recipients) {
    if (!recipient.userId || !recipient.user || recipient.user.suspendedAt) continue;
    for (const alert of alerts) {
      if (alert.userId !== recipient.userId) continue;
      const schedule = telegramAlertSchedule(resolvePlanPolicy(recipient.user, limits, alert.createdAt), alert.createdAt);
      data.push({ alertId: alert.id, telegramUserId: recipient.telegramUserId, availableAt: schedule.availableAt, delayed: schedule.delayed });
    }
  }
  if (data.length === 0) return 0;
  const { count } = await tx.telegramAlertDelivery.createMany({ data, skipDuplicates: true });
  return count;
}
