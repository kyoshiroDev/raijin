import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { JobRegistry, JobRunService } from '@raijin/api-alerts';
import { APP_CONFIG, type AppConfig } from '@raijin/api-core';
import { PrismaService } from '@raijin/api-prisma';
import { BotAlertDeliveriesService, type BotAlertOutboxMetrics } from '../deliveries/bot-alert-deliveries.service';

export const TELEGRAM_DELIVERY_PURGE_JOB = 'telegram-delivery-purge';
/** Livraisons d'alertes Telegram conservées 30 jours (quel que soit leur statut), puis supprimées. */
export const TELEGRAM_DELIVERY_RETENTION_MS = 30 * 86_400_000;

/**
 * Purge de la boîte d'envoi Telegram (file `maintenance`, `PURGE_CRON`, journal `JobRun`) : livraisons de plus de
 * 30 jours. Le résultat du `JobRun` porte aussi les compteurs de la boîte (métriques : retard, envoyées, bloquées).
 */
@Injectable()
export class TelegramDeliveryPurgeService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: JobRegistry,
    private readonly runs: JobRunService,
    private readonly deliveries: BotAlertDeliveriesService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: TELEGRAM_DELIVERY_PURGE_JOB,
      queue: 'maintenance',
      scheduler: { pattern: this.config.jobs.purgeCron, tz: 'UTC' },
      manualRun: true,
      handler: () => this.purge(),
    });
  }

  purge(now: Date = new Date()): Promise<{ purged: number; outbox: BotAlertOutboxMetrics }> {
    return this.runs.track(TELEGRAM_DELIVERY_PURGE_JOB, async () => {
      const { count } = await this.prisma.telegramAlertDelivery.deleteMany({
        where: { createdAt: { lt: new Date(now.getTime() - TELEGRAM_DELIVERY_RETENTION_MS) } },
      });
      return { purged: count, outbox: await this.deliveries.metrics(now) };
    });
  }
}
