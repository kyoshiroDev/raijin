import { Controller, Get, Header, Inject, Query, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { APP_CONFIG, type AppConfig } from '@raijin/api-core';
import { BOT_UTM_MEDIUM, BOT_UTM_SOURCE, botChatKindSchema, type BotChatKind } from '@raijin/shared-contracts';
import type { Response } from 'express';
import { BotEventsService } from '../events/bot-events.service';

/** Destination fixe de `GET go/pro` : page tarifs de la landing avec les UTM du bot (aucune redirection ouverte). */
export function proRedirectUrl(landingUrl: string, chatKind: BotChatKind): string {
  const url = new URL('/tarifs', landingUrl);
  url.searchParams.set('utm_source', BOT_UTM_SOURCE);
  url.searchParams.set('utm_medium', BOT_UTM_MEDIUM);
  url.searchParams.set('utm_campaign', chatKind);
  return url.toString();
}

/** `GET /api/v1/go/pro?c=<private|group>` (bouton `/pro` du bot, docs/BOT.md §9) : 302 + `bot_pro_click`. */
@ApiExcludeController()
@Controller('go')
export class GoProController {
  constructor(
    private readonly events: BotEventsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('pro')
  @Header('Cache-Control', 'no-store')
  async pro(@Query('c') raw: unknown, @Res() res: Response): Promise<void> {
    // Paramètre inconnu ou invalide : `private` (la redirection ne dépend jamais d'une valeur reçue).
    const parsed = botChatKindSchema.safeParse(raw);
    const chatKind: BotChatKind = parsed.success ? parsed.data : 'private';
    await this.events.proClick(chatKind);
    res.redirect(302, proRedirectUrl(this.config.landingUrl, chatKind));
  }
}
