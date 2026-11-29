import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Param, Patch, Post, Put, Res, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { WatchesService } from '@raijin/api-alerts';
import { ApiException, SkipCsrf, ZodValidationPipe } from '@raijin/api-core';
import { PrismaService } from '@raijin/api-prisma';
import {
  BOT_INTERNAL_ROUTE_PREFIX,
  WATCH_ERROR_MESSAGES,
  botAccountParamSchema,
  botAccountUpdateRequestSchema,
  botAccountUpsertRequestSchema,
  botAlertClaimRequestSchema,
  botAlertDeliveryParamSchema,
  botAlertResultRequestSchema,
  botChatParamSchema,
  botChatUpsertRequestSchema,
  botLinkRequestSchema,
  botProductEventSchema,
  botScanRequestSchema,
  botWatchParamSchema,
  botWatchRequestSchema,
  type BotAccount,
  type BotLinkPreviewResponse,
  type BotLinkResponse,
  type BotAccountParam,
  type BotAccountUpdateRequest,
  type BotAccountUpsertRequest,
  type BotAlertClaimRequest,
  type BotAlertClaimResponse,
  type BotAlertDeliveryParam,
  type BotAlertResultRequest,
  type BotChat,
  type BotChatParam,
  type BotChatUpsertRequest,
  type BotLinkRequest,
  type BotProductEvent,
  type BotScanRequest,
  type BotScanResponse,
  type BotWatchParam,
  type BotWatchRequest,
  type Watch,
  type WatchListResponse,
} from '@raijin/shared-contracts';
import type { Response } from 'express';
import { BotAccountsService } from '../accounts/bot-accounts.service';
import { BotChatsService } from '../chats/bot-chats.service';
import { BotAlertDeliveriesService } from '../deliveries/bot-alert-deliveries.service';
import { BotEventsService } from '../events/bot-events.service';
import { BotScansService } from '../scans/bot-scans.service';
import { BotServiceGuard } from './bot-service.guard';

/**
 * Routes internes du bot (`/api/v1/internal/bot/*`, contrat `bot/internal.ts`, docs/BOT.md §4). Jeton de service
 * (`BotServiceGuard`), réseau Docker interne seulement ; pas de CSRF (aucun cookie) ; limite globale par IP remplacée
 * par la limite par utilisateur/chat Telegram de la garde. Hors Swagger.
 */
@ApiExcludeController()
@Controller(BOT_INTERNAL_ROUTE_PREFIX)
@SkipCsrf()
@SkipThrottle()
@UseGuards(BotServiceGuard)
export class InternalBotController {
  constructor(
    private readonly accounts: BotAccountsService,
    private readonly scans: BotScansService,
    private readonly chats: BotChatsService,
    private readonly events: BotEventsService,
    private readonly watches: WatchesService,
    private readonly prisma: PrismaService,
    private readonly deliveries: BotAlertDeliveriesService,
  ) {}

  @Put('accounts/:telegramUserId')
  @Header('Cache-Control', 'no-store')
  upsertAccount(
    @Param(new ZodValidationPipe(botAccountParamSchema)) params: BotAccountParam,
    @Body(new ZodValidationPipe(botAccountUpsertRequestSchema)) body: BotAccountUpsertRequest,
  ): Promise<BotAccount> {
    return this.accounts.upsert(params.telegramUserId, body);
  }

  @Patch('accounts/:telegramUserId')
  @Header('Cache-Control', 'no-store')
  updateAccount(
    @Param(new ZodValidationPipe(botAccountParamSchema)) params: BotAccountParam,
    @Body(new ZodValidationPipe(botAccountUpdateRequestSchema)) body: BotAccountUpdateRequest,
  ): Promise<BotAccount> {
    return this.accounts.update(params.telegramUserId, body);
  }

  /** `/forget` : efface les données Telegram de l'utilisateur (idempotent). */
  @Delete('accounts/:telegramUserId')
  @HttpCode(204)
  async forget(@Param(new ZodValidationPipe(botAccountParamSchema)) params: BotAccountParam): Promise<void> {
    await this.accounts.forget(params.telegramUserId);
  }

  /** `/start link_<code>` : e-mail masqué du compte à relier, code **non consommé** (confirmation dans le bot). */
  @Post('links/preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  previewLink(@Body(new ZodValidationPipe(botLinkRequestSchema)) body: BotLinkRequest): Promise<BotLinkPreviewResponse> {
    return this.accounts.preview(body);
  }

  /** Bouton « Confirmer » : code consommé et liaison, dans la même transaction. */
  @Post('links')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  link(@Body(new ZodValidationPipe(botLinkRequestSchema)) body: BotLinkRequest): Promise<BotLinkResponse> {
    return this.accounts.link(body);
  }

  @Delete('links/:telegramUserId')
  @HttpCode(204)
  async unlink(@Param(new ZodValidationPipe(botAccountParamSchema)) params: BotAccountParam): Promise<void> {
    await this.accounts.unlink(params.telegramUserId);
  }

  @Post('scans')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  scan(@Body(new ZodValidationPipe(botScanRequestSchema)) body: BotScanRequest): Promise<BotScanResponse> {
    return this.scans.scan(body);
  }

  @Get('accounts/:telegramUserId/watches')
  @Header('Cache-Control', 'no-store')
  async listWatches(@Param(new ZodValidationPipe(botAccountParamSchema)) params: BotAccountParam): Promise<WatchListResponse> {
    return this.watches.list(await this.accounts.requireLinkedUser(params.telegramUserId));
  }

  @Post('accounts/:telegramUserId/watches')
  @Header('Cache-Control', 'no-store')
  async createWatch(
    @Param(new ZodValidationPipe(botAccountParamSchema)) params: BotAccountParam,
    @Body(new ZodValidationPipe(botWatchRequestSchema)) body: BotWatchRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Watch> {
    const userId = await this.accounts.requireLinkedUser(params.telegramUserId);
    const { watch, created } = await this.watches.create(userId, body.mint);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return watch;
  }

  @Delete('accounts/:telegramUserId/watches/:mint')
  @HttpCode(204)
  async removeWatch(@Param(new ZodValidationPipe(botWatchParamSchema)) params: BotWatchParam): Promise<void> {
    const userId = await this.accounts.requireLinkedUser(params.telegramUserId);
    const watch = await this.prisma.watch.findUnique({ where: { userId_mint: { userId, mint: params.mint } }, select: { id: true } });
    if (!watch) throw new ApiException('WATCH_NOT_FOUND', HttpStatus.NOT_FOUND, WATCH_ERROR_MESSAGES.WATCH_NOT_FOUND);
    await this.watches.remove(userId, watch.id);
  }

  @Put('chats/:chatId')
  @Header('Cache-Control', 'no-store')
  upsertChat(
    @Param(new ZodValidationPipe(botChatParamSchema)) params: BotChatParam,
    @Body(new ZodValidationPipe(botChatUpsertRequestSchema)) body: BotChatUpsertRequest,
  ): Promise<BotChat> {
    return this.chats.upsert(params.chatId, body);
  }

  @Post('events')
  @HttpCode(204)
  async event(@Body(new ZodValidationPipe(botProductEventSchema)) body: BotProductEvent): Promise<void> {
    await this.events.record(body);
  }

  /** Boîte d'envoi des alertes (docs/BOT.md §7) : livraisons dues, sous bail exclusif de 5 min. */
  @Post('alert-deliveries/claim')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  claimAlerts(@Body(new ZodValidationPipe(botAlertClaimRequestSchema)) body: BotAlertClaimRequest): Promise<BotAlertClaimResponse> {
    return this.deliveries.claim(body.limit);
  }

  /** Résultat d'envoi (idempotent) : `sent`, `retry`, `failed`, `blocked` (403 de Telegram). */
  @Post('alert-deliveries/:id/result')
  @HttpCode(204)
  async alertResult(
    @Param(new ZodValidationPipe(botAlertDeliveryParamSchema)) params: BotAlertDeliveryParam,
    @Body(new ZodValidationPipe(botAlertResultRequestSchema)) body: BotAlertResultRequest,
  ): Promise<void> {
    await this.deliveries.result(params.id, body);
  }
}
