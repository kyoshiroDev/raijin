import { Module } from '@nestjs/common';
import { ApiAlertsModule } from '@raijin/api-alerts';
import { ApiAnalysisModule } from '@raijin/api-analysis';
import { ApiAuthModule } from '@raijin/api-auth';
import { BotAccountsService } from './accounts/bot-accounts.service';
import { BotChatsService } from './chats/bot-chats.service';
import { BotEventsService } from './events/bot-events.service';
import { BotServiceGuard } from './http/bot-service.guard';
import { GoProController } from './http/go-pro.controller';
import { InternalBotController } from './http/internal-bot.controller';
import { TelegramLinkController } from './http/telegram-link.controller';
import { TelegramLinkPurgeService } from './jobs/telegram-link-purge.service';
import { TelegramLinkService } from './link/telegram-link.service';
import { BotScansService } from './scans/bot-scans.service';

/**
 * Côté API du bot Telegram (docs/BOT.md §4, §6, §9) :
 * - routes internes `/api/v1/internal/bot/*` (jeton de service `BOT_SERVICE_TOKEN`, `BotServiceGuard`) ;
 * - liaison depuis l'app `/api/v1/telegram/*` (session) ;
 * - redirection mesurée `GET /api/v1/go/pro` ;
 * - job `telegram-link-purge` (codes expirés ou utilisés).
 * La boîte d'envoi des alertes (`alert-deliveries/*`) est ajoutée par B6. Requiert `ApiCoreModule` et `ApiPrismaModule` (globaux).
 */
@Module({
  imports: [ApiAuthModule, ApiAnalysisModule, ApiAlertsModule],
  controllers: [InternalBotController, TelegramLinkController, GoProController],
  providers: [BotServiceGuard, BotEventsService, BotAccountsService, BotScansService, BotChatsService, TelegramLinkService, TelegramLinkPurgeService],
  exports: [BotAccountsService, BotEventsService, BotServiceGuard, TelegramLinkService],
})
export class ApiBotModule {}
