import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { JobRegistry, JobRunService } from '@raijin/api-alerts';
import { APP_CONFIG, type AppConfig } from '@raijin/api-core';
import { PrismaService } from '@raijin/api-prisma';
import { BOT_UNLINKED_ACCOUNT_RETENTION_DAYS } from '@raijin/shared-contracts';

export const TELEGRAM_ACCOUNT_PURGE_JOB = 'telegram-account-purge';
/** Compte Telegram non lié sans activité (`lastSeenAt`) depuis 90 jours : supprimé. */
export const TELEGRAM_UNLINKED_ACCOUNT_RETENTION_MS = BOT_UNLINKED_ACCOUNT_RETENTION_DAYS * 86_400_000;

/**
 * Purge des comptes Telegram non liés inactifs depuis 90 jours (file `maintenance`, `PURGE_CRON`, journal `JobRun`) :
 * langue, parrainage et livraisons d'alertes (cascade). Un compte lié n'est jamais purgé ici (déliaison, `/forget`
 * ou suppression du compte Raijin).
 */
@Injectable()
export class TelegramAccountPurgeService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: JobRegistry,
    private readonly runs: JobRunService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: TELEGRAM_ACCOUNT_PURGE_JOB,
      queue: 'maintenance',
      scheduler: { pattern: this.config.jobs.purgeCron, tz: 'UTC' },
      manualRun: true,
      handler: () => this.purge(),
    });
  }

  purge(now: Date = new Date()): Promise<{ purged: number }> {
    return this.runs.track(TELEGRAM_ACCOUNT_PURGE_JOB, async () => {
      const { count } = await this.prisma.telegramAccount.deleteMany({
        where: { userId: null, lastSeenAt: { lt: new Date(now.getTime() - TELEGRAM_UNLINKED_ACCOUNT_RETENTION_MS) } },
      });
      return { purged: count };
    });
  }
}
