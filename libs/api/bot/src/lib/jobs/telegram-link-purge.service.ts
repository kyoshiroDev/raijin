import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { JobRegistry, JobRunService } from '@raijin/api-alerts';
import { APP_CONFIG, type AppConfig } from '@raijin/api-core';
import { PrismaService } from '@raijin/api-prisma';

export const TELEGRAM_LINK_PURGE_JOB = 'telegram-link-purge';
/** Un code expiré ou utilisé est gardé 24 h (diagnostic), puis supprimé. */
export const TELEGRAM_LINK_CODE_GRACE_MS = 24 * 3_600_000;

/** Purge des codes de liaison expirés ou utilisés (file `maintenance`, `PURGE_CRON`, journal `JobRun`). */
@Injectable()
export class TelegramLinkPurgeService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: JobRegistry,
    private readonly runs: JobRunService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: TELEGRAM_LINK_PURGE_JOB,
      queue: 'maintenance',
      scheduler: { pattern: this.config.jobs.purgeCron, tz: 'UTC' },
      manualRun: true,
      handler: () => this.purge(),
    });
  }

  purge(now: Date = new Date()): Promise<{ purged: number }> {
    return this.runs.track(TELEGRAM_LINK_PURGE_JOB, async () => {
      const cutoff = new Date(now.getTime() - TELEGRAM_LINK_CODE_GRACE_MS);
      const { count } = await this.prisma.telegramLinkCode.deleteMany({
        where: { OR: [{ expiresAt: { lt: cutoff } }, { usedAt: { lt: cutoff } }] },
      });
      return { purged: count };
    });
  }
}
