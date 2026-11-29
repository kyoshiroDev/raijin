import { Controller, Get, Header, Inject, Optional, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { ClickDeduplicator } from '@raijin/api-analytics';
import { APP_CONFIG, type AppConfig } from '@raijin/api-core';
import { BOT_UTM_MEDIUM, BOT_UTM_SOURCE, botChatKindSchema, type BotChatKind } from '@raijin/shared-contracts';
import type { Request, Response } from 'express';
import { BotEventsService } from '../events/bot-events.service';

/** Destination fixe de `GET go/pro` : page tarifs de la landing avec les UTM du bot (aucune redirection ouverte). */
export function proRedirectUrl(landingUrl: string, chatKind: BotChatKind): string {
  const url = new URL('/tarifs', landingUrl);
  url.searchParams.set('utm_source', BOT_UTM_SOURCE);
  url.searchParams.set('utm_medium', BOT_UTM_MEDIUM);
  url.searchParams.set('utm_campaign', chatKind);
  return url.toString();
}

/**
 * `GET /api/v1/go/pro?c=<private|group>` (bouton `/pro` du bot, docs/BOT.md §9) : 302 + `bot_pro_click`, sauf pour
 * les robots d'aperçu et les clics répétés (même type de chat et même IP hachée sous 10 min, `ClickDeduplicator`
 * fourni par `ApiAnalysisModule` ; à défaut, déduplication en mémoire).
 */
@ApiExcludeController()
@Controller('go')
export class GoProController {
  private readonly clicks: ClickDeduplicator;

  constructor(
    private readonly events: BotEventsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() clicks?: ClickDeduplicator,
  ) {
    this.clicks = clicks ?? new ClickDeduplicator(null, config.analysis.ipHashSecret);
  }

  @Get('pro')
  @Header('Cache-Control', 'no-store')
  async pro(@Query('c') raw: unknown, @Req() req: Request, @Res() res: Response): Promise<void> {
    // Paramètre inconnu ou invalide : `private` (la redirection ne dépend jamais d'une valeur reçue).
    const parsed = botChatKindSchema.safeParse(raw);
    const chatKind: BotChatKind = parsed.success ? parsed.data : 'private';
    const userAgent = req.headers?.['user-agent'];
    const click = { event: 'bot_pro_click', target: chatKind, ip: req.ip ?? null, userAgent: typeof userAgent === 'string' ? userAgent : null };
    if (await this.clicks.shouldRecord(click)) await this.events.proClick(chatKind);
    res.redirect(302, proRedirectUrl(this.config.landingUrl, chatKind));
  }
}
