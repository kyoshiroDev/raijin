import { Injectable, Logger } from '@nestjs/common';
import { errorCode } from '@raijin/api-core';
import { Prisma, PrismaService } from '@raijin/api-prisma';
import {
  botScanEventPropertiesSchema,
  type BotChatKind,
  type BotProductEvent,
  type BotScanEventProperties,
} from '@raijin/shared-contracts';

/**
 * Événements produit du bot (table `ProductEvent`, docs/BOT.md §9) : propriétés validées par les contrats, sans
 * donnée personnelle ni contenu de message, jamais l'identifiant Telegram. Ne lèvent jamais (la réponse prime).
 */
@Injectable()
export class BotEventsService {
  private readonly logger = new Logger('BotEvents');

  constructor(private readonly prisma: PrismaService) {}

  /** `POST internal/bot/events` : `bot_start`, `bot_group_added`, `bot_group_removed` (déjà validés par le contrat). */
  record(event: BotProductEvent): Promise<void> {
    return this.write(event.type, null, event.properties);
  }

  /** `bot_scan`, écrit à chaque `POST internal/bot/scans` (réussi ou refusé). */
  scan(properties: BotScanEventProperties, userId: string | null): Promise<void> {
    return this.write('bot_scan', userId, botScanEventPropertiesSchema.parse(properties));
  }

  /** `bot_link` : liaison réussie (compte Raijin connu). */
  link(userId: string): Promise<void> {
    return this.write('bot_link', userId, {});
  }

  /** `bot_pro_click` : redirection `GET go/pro`. */
  proClick(chatKind: BotChatKind): Promise<void> {
    return this.write('bot_pro_click', null, { chatKind });
  }

  private async write(type: string, userId: string | null, properties: Record<string, unknown>): Promise<void> {
    try {
      await this.prisma.productEvent.create({ data: { type, userId, properties: properties as Prisma.InputJsonObject } });
    } catch (error) {
      this.logger.error(`Événement ${type} non enregistré (${errorCode(error)})`);
    }
  }
}
