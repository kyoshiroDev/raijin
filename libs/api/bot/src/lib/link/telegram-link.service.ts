import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AnalysisClock } from '@raijin/api-analysis';
import { AuditService, type ClientInfo } from '@raijin/api-auth';
import { APP_CONFIG, ApiException, randomToken, sha256, type AppConfig } from '@raijin/api-core';
import { PrismaService } from '@raijin/api-prisma';
import {
  BOT_LINK_CODE_TTL_SECONDS,
  BOT_START_LINK_PREFIX,
  botLinkCodeSchema,
  telegramLinkCodeResponseSchema,
  type TelegramLinkCodeResponse,
  type TelegramLinkStatus,
} from '@raijin/shared-contracts';

/** 24 octets aléatoires = 32 caractères base64url (192 bits), `BOT_LINK_CODE_LENGTH`. */
const LINK_CODE_BYTES = 24;

/**
 * Liaison Telegram depuis l'app (écran Compte, docs/BOT.md §6) : état, code de liaison (haché SHA-256, usage unique,
 * 10 min, un seul par utilisateur : un nouveau code remplace le précédent), déliaison. Aucune donnée Telegram renvoyée.
 */
@Injectable()
export class TelegramLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: AnalysisClock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async status(userId: string): Promise<TelegramLinkStatus> {
    const row = await this.prisma.telegramAccount.findUnique({ where: { userId }, select: { linkedAt: true, alertsEnabled: true, blockedAt: true } });
    return {
      available: this.config.bot.available,
      linked: row !== null,
      linkedAt: row?.linkedAt?.toISOString() ?? null,
      alertsEnabled: row !== null && row.alertsEnabled && row.blockedAt === null,
    };
  }

  /** `POST telegram/link-code` : 404 si le bot n'est pas configuré (bouton masqué côté app). Le code n'est jamais journalisé. */
  async issueCode(userId: string, client: ClientInfo | null): Promise<TelegramLinkCodeResponse> {
    const username = this.config.bot.username;
    if (!this.config.bot.available || !username) throw new ApiException('NOT_FOUND', HttpStatus.NOT_FOUND);
    const code = botLinkCodeSchema.parse(randomToken(LINK_CODE_BYTES));
    const now = this.clock.now();
    const expiresAt = new Date(now.getTime() + BOT_LINK_CODE_TTL_SECONDS * 1000);
    const codeHash = sha256(code);
    await this.prisma.telegramLinkCode.upsert({
      where: { userId },
      create: { userId, codeHash, expiresAt, createdAt: now },
      update: { codeHash, expiresAt, usedAt: null, createdAt: now },
    });
    await this.audit.record('telegram.link_code_issued', userId, client);
    return telegramLinkCodeResponseSchema.parse({
      deepLink: `https://t.me/${username}?start=${BOT_START_LINK_PREFIX}${code}`,
      expiresAt: expiresAt.toISOString(),
    });
  }

  /** `DELETE telegram/link` : idempotent ; le code en attente est aussi retiré. */
  async unlink(userId: string, client: ClientInfo | null): Promise<void> {
    const [unlinked] = await this.prisma.$transaction([
      this.prisma.telegramAccount.updateMany({ where: { userId }, data: { userId: null, linkedAt: null } }),
      this.prisma.telegramLinkCode.deleteMany({ where: { userId } }),
    ]);
    if (unlinked.count > 0) await this.audit.record('telegram.unlinked', userId, client, { via: 'app' });
  }
}
