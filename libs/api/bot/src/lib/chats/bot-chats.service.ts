import { HttpStatus, Injectable } from '@nestjs/common';
import { AnalysisClock } from '@raijin/api-analysis';
import { ApiException } from '@raijin/api-core';
import { Prisma, PrismaService } from '@raijin/api-prisma';
import { BOT_GROUP_ANALYSES_PER_HOUR, type BotChat, type BotChatUpsertRequest } from '@raijin/shared-contracts';
import { fromTelegramId, toTelegramId } from '../accounts/telegram-ids';

const chatSelect = { chatId: true, type: true, status: true, lang: true, autoscan: true, analysesPerHour: true } satisfies Prisma.TelegramChatSelect;
type ChatRow = Prisma.TelegramChatGetPayload<{ select: typeof chatSelect }>;

function view(row: ChatRow): BotChat {
  return { chatId: fromTelegramId(row.chatId), type: row.type, status: row.status, lang: row.lang, autoscan: row.autoscan, analysesPerHour: row.analysesPerHour };
}

/**
 * `PUT chats/:chatId` (docs/BOT.md §8) : présence du bot (`my_chat_member`) et réglages d'un groupe (`/lang`, `/autoscan`,
 * droits d'admin vérifiés par le bot). Titre jamais reçu ni stocké. Chat privé ⇔ identifiant positif.
 */
@Injectable()
export class BotChatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: AnalysisClock,
  ) {}

  async upsert(chatId: string, request: BotChatUpsertRequest): Promise<BotChat> {
    if ((request.type === 'private') !== !chatId.startsWith('-')) throw new ApiException('VALIDATION_ERROR', HttpStatus.BAD_REQUEST);
    const now = this.clock.now();
    const id = toTelegramId(chatId);
    const current = await this.prisma.telegramChat.findUnique({ where: { chatId: id }, select: { status: true } });
    const status = request.status ?? (current ? undefined : 'member');
    const presence =
      status === undefined
        ? {}
        : status === 'left'
          ? { status, leftAt: now }
          : { status, leftAt: null, ...(current?.status === 'left' ? { addedAt: now } : {}) };
    const settings = { ...(request.lang !== undefined ? { lang: request.lang } : {}), ...(request.autoscan !== undefined ? { autoscan: request.autoscan } : {}) };
    const row = current
      ? await this.prisma.telegramChat.update({ where: { chatId: id }, data: { type: request.type, ...presence, ...settings }, select: chatSelect })
      : await this.prisma.telegramChat.create({
          data: { chatId: id, type: request.type, analysesPerHour: BOT_GROUP_ANALYSES_PER_HOUR, addedAt: now, ...presence, ...settings },
          select: chatSelect,
        });
    return view(row);
  }
}
