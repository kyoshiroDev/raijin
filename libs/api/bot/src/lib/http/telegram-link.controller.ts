import { Body, Controller, Delete, Get, Header, HttpCode, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard, Client, CurrentAuth, type AuthContext, type ClientInfo } from '@raijin/api-auth';
import { ApiZodBody, ZodValidationPipe } from '@raijin/api-core';
import {
  telegramLinkUpdateRequestSchema,
  type TelegramLinkCodeResponse,
  type TelegramLinkStatus,
  type TelegramLinkUpdateRequest,
} from '@raijin/shared-contracts';
import { TelegramLinkService } from '../link/telegram-link.service';

/** Liaison Telegram depuis l'écran Compte (`/api/v1/telegram/*`), session obligatoire, CSRF global sur les mutations. */
@ApiTags('telegram')
@Controller('telegram')
@UseGuards(AuthGuard)
export class TelegramLinkController {
  constructor(private readonly links: TelegramLinkService) {}

  @Get('link')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'État de la liaison Telegram (bot configuré, lié, alertes).' })
  status(@CurrentAuth() auth: AuthContext): Promise<TelegramLinkStatus> {
    return this.links.status(auth.userId);
  }

  @Patch('link')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiZodBody(telegramLinkUpdateRequestSchema)
  @ApiOperation({ summary: 'Alertes Telegram on/off (compte lié requis ; réactiver efface un blocage du bot).' })
  update(
    @CurrentAuth() auth: AuthContext,
    @Client() client: ClientInfo,
    @Body(new ZodValidationPipe(telegramLinkUpdateRequestSchema)) body: TelegramLinkUpdateRequest,
  ): Promise<TelegramLinkStatus> {
    return this.links.update(auth.userId, body, client);
  }

  @Post('link-code')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Deep link de liaison https://t.me/<bot>?start=link_<code> (10 min, usage unique).' })
  issueCode(@CurrentAuth() auth: AuthContext, @Client() client: ClientInfo): Promise<TelegramLinkCodeResponse> {
    return this.links.issueCode(auth.userId, client);
  }

  @Delete('link')
  @HttpCode(204)
  @ApiOperation({ summary: 'Délie le compte Telegram (idempotent).' })
  async unlink(@CurrentAuth() auth: AuthContext, @Client() client: ClientInfo): Promise<void> {
    await this.links.unlink(auth.userId, client);
  }
}
