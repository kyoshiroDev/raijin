import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AnalysisClock } from '@raijin/api-analysis';
import { AuditService } from '@raijin/api-auth';
import { APP_CONFIG, ApiException, PLAN_POLICY_USER_SELECT, planPolicyLimits, resolvePlanPolicy, sha256, type AppConfig } from '@raijin/api-core';
import { Prisma, PrismaService } from '@raijin/api-prisma';
import {
  BOT_ERROR_MESSAGES,
  botLangFromLanguageCode,
  type BotAccount,
  type BotAccountUpdateRequest,
  type BotAccountUpsertRequest,
  type BotLinkRequest,
  type BotLinkResponse,
  maskBotEmail,
} from '@raijin/shared-contracts';
import { BotEventsService } from '../events/bot-events.service';
import { fromTelegramId, toTelegramId } from './telegram-ids';

export const accountSelect = {
  telegramUserId: true,
  userId: true,
  lang: true,
  alertsEnabled: true,
  linkedAt: true,
  blockedAt: true,
  user: { select: { ...PLAN_POLICY_USER_SELECT, suspendedAt: true } },
} satisfies Prisma.TelegramAccountSelect;
export type AccountRow = Prisma.TelegramAccountGetPayload<{ select: typeof accountSelect }>;

export const linkCodeInvalid = () => new ApiException('BOT_LINK_CODE_INVALID', HttpStatus.BAD_REQUEST, BOT_ERROR_MESSAGES.BOT_LINK_CODE_INVALID);
export const notLinked = () => new ApiException('BOT_ACCOUNT_NOT_LINKED', HttpStatus.FORBIDDEN, BOT_ERROR_MESSAGES.BOT_ACCOUNT_NOT_LINKED);
export const alreadyLinked = () => new ApiException('BOT_ACCOUNT_ALREADY_LINKED', HttpStatus.CONFLICT, BOT_ERROR_MESSAGES.BOT_ACCOUNT_ALREADY_LINKED);

/** Compte Raijin lié et utilisable (un compte suspendu est traité comme non lié). */
export function linkedUserId(row: Pick<AccountRow, 'userId' | 'user'>): string | null {
  return row.userId && row.user && !row.user.suspendedAt ? row.userId : null;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Comptes Telegram vus par le bot (docs/BOT.md §5, §6) : création à la première rencontre, langue, alertes, liaison
 * par code à usage unique et déliaison. Le plan d'un compte lié est relu en base à chaque requête (`resolvePlanPolicy`).
 */
@Injectable()
export class BotAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: BotEventsService,
    private readonly audit: AuditService,
    private readonly clock: AnalysisClock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** `PUT accounts/:telegramUserId` : création (langue déduite, parrainage) ou rafraîchissement. */
  async upsert(telegramUserId: string, request: BotAccountUpsertRequest): Promise<BotAccount> {
    const now = this.clock.now();
    const row = await this.prisma.telegramAccount.upsert({
      where: { telegramUserId: toTelegramId(telegramUserId) },
      create: {
        telegramUserId: toTelegramId(telegramUserId),
        lang: botLangFromLanguageCode(request.languageCode),
        refCode: request.refCode ?? null,
        lastSeenAt: now,
      },
      update: { lastSeenAt: now },
      select: accountSelect,
    });
    return this.view(row);
  }

  /** Compte de l'utilisateur Telegram, créé au besoin (langue anglaise par défaut), `lastSeenAt` rafraîchi. */
  async touch(telegramUserId: string): Promise<AccountRow> {
    const now = this.clock.now();
    return this.prisma.telegramAccount.upsert({
      where: { telegramUserId: toTelegramId(telegramUserId) },
      create: { telegramUserId: toTelegramId(telegramUserId), lastSeenAt: now },
      update: { lastSeenAt: now },
      select: accountSelect,
    });
  }

  /** `PATCH accounts/:telegramUserId` : `/lang` (choix explicite) et `/alerts on|off` (compte lié requis). */
  async update(telegramUserId: string, request: BotAccountUpdateRequest): Promise<BotAccount> {
    const current = await this.touch(telegramUserId);
    if (request.alertsEnabled !== undefined && !linkedUserId(current)) throw notLinked();
    const data: Prisma.TelegramAccountUpdateInput = {};
    if (request.lang !== undefined) Object.assign(data, { lang: request.lang, langExplicit: true });
    // `/alerts on` après un blocage du bot : l'utilisateur est revenu, les alertes reprennent.
    if (request.alertsEnabled !== undefined) Object.assign(data, { alertsEnabled: request.alertsEnabled, ...(request.alertsEnabled ? { blockedAt: null } : {}) });
    const row = await this.prisma.telegramAccount.update({ where: { telegramUserId: toTelegramId(telegramUserId) }, data, select: accountSelect });
    return this.view(row);
  }

  /**
   * `POST links` (`/start link_<code>`) : code haché retrouvé, non expiré, non utilisé, puis consommé (`UPDATE … WHERE
   * usedAt IS NULL`) dans la même transaction que la liaison. Inconnu, expiré, utilisé ou compte suspendu : même erreur.
   * Telegram déjà lié à un autre compte Raijin : 409 et code non consommé. Un compte Raijin déjà lié à un autre
   * Telegram passe au nouveau (un ↔ un). Alertes activées à la liaison (décision D3).
   */
  async link(request: BotLinkRequest): Promise<BotLinkResponse> {
    const now = this.clock.now();
    const telegramId = toTelegramId(request.telegramUserId);
    let row: AccountRow;
    // E-mail du compte Raijin lié, masqué dans la réponse : le bot l'affiche pour qu'une liaison forcée se voie.
    let email = '';
    try {
      row = await this.prisma.$transaction(async (tx) => {
        const code = await tx.telegramLinkCode.findUnique({
          where: { codeHash: sha256(request.code) },
          select: { id: true, userId: true, expiresAt: true, usedAt: true, user: { select: { suspendedAt: true, email: true } } },
        });
        if (!code || code.usedAt || code.expiresAt.getTime() <= now.getTime() || code.user.suspendedAt) throw linkCodeInvalid();
        const consumed = await tx.telegramLinkCode.updateMany({ where: { id: code.id, usedAt: null }, data: { usedAt: now } });
        if (consumed.count !== 1) throw linkCodeInvalid();
        email = code.user.email;
        const existing = await tx.telegramAccount.findUnique({ where: { telegramUserId: telegramId }, select: { userId: true, linkedAt: true } });
        if (existing?.userId && existing.userId !== code.userId) throw alreadyLinked();
        await tx.telegramAccount.updateMany({ where: { userId: code.userId, NOT: { telegramUserId: telegramId } }, data: { userId: null, linkedAt: null } });
        const linkedAt = existing?.userId === code.userId && existing.linkedAt ? existing.linkedAt : now;
        return tx.telegramAccount.upsert({
          where: { telegramUserId: telegramId },
          create: { telegramUserId: telegramId, userId: code.userId, linkedAt, alertsEnabled: true, lastSeenAt: now },
          update: { userId: code.userId, linkedAt, alertsEnabled: true, blockedAt: null, lastSeenAt: now },
          select: accountSelect,
        });
      });
    } catch (error) {
      // Liaison simultanée du même compte Telegram ou du même compte Raijin : l'une gagne, l'autre est refusée.
      if (isUniqueViolation(error)) throw alreadyLinked();
      throw error;
    }
    if (row.userId) {
      await this.events.link(row.userId);
      await this.audit.record('telegram.linked', row.userId, null, { via: 'bot' });
    }
    return { ...this.view(row), maskedEmail: maskBotEmail(email) };
  }

  /** `DELETE links/:telegramUserId` (`/unlink`) : idempotent. */
  async unlink(telegramUserId: string): Promise<void> {
    const row = await this.prisma.telegramAccount.findUnique({ where: { telegramUserId: toTelegramId(telegramUserId) }, select: { userId: true } });
    if (!row?.userId) return;
    await this.prisma.telegramAccount.update({ where: { telegramUserId: toTelegramId(telegramUserId) }, data: { userId: null, linkedAt: null } });
    await this.audit.record('telegram.unlinked', row.userId, null, { via: 'bot' });
  }

  /** Compte Raijin lié (routes de suivi), sinon 403 `BOT_ACCOUNT_NOT_LINKED`. */
  async requireLinkedUser(telegramUserId: string): Promise<string> {
    const userId = linkedUserId(await this.touch(telegramUserId));
    if (!userId) throw notLinked();
    return userId;
  }

  /** Vue contractuelle : aucune donnée personnelle du compte Raijin. */
  view(row: AccountRow): BotAccount {
    const userId = linkedUserId(row);
    const policy = userId && row.user ? resolvePlanPolicy(row.user, planPolicyLimits(this.config), this.clock.now()) : null;
    return {
      telegramUserId: fromTelegramId(row.telegramUserId),
      lang: row.lang,
      linked: userId !== null,
      plan: policy?.effectivePlan ?? null,
      trialActive: policy?.trialActive ?? false,
      alertsEnabled: userId !== null && row.alertsEnabled && row.blockedAt === null,
    };
  }
}
