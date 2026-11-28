import { Module } from '@nestjs/common';
import { ApiAlertsModule } from '@raijin/api-alerts';
import { ApiAnalysisModule } from '@raijin/api-analysis';
import { ApiAuthModule } from '@raijin/api-auth';
import { BotAccountsService } from './accounts/bot-accounts.service';
import { BotChatsService } from './chats/bot-chats.service';
import { BotAlertDeliveriesService } from './deliveries/bot-alert-deliveries.service';
import { BotEventsService } from './events/bot-events.service';
import { BotServiceGuard } from './http/bot-service.guard';
import { GoProController } from './http/go-pro.controller';
import { InternalBotController } from './http/internal-bot.controller';
import { TelegramLinkController } from './http/telegram-link.controller';
import { TelegramAccountPurgeService } from './jobs/telegram-account-purge.service';
import { TelegramDeliveryPurgeService } from './jobs/telegram-delivery-purge.service';
import { TelegramLinkPurgeService } from './jobs/telegram-link-purge.service';
import { TelegramLinkService } from './link/telegram-link.service';
import { BotScansService } from './scans/bot-scans.service';

/**
 * Côté API du bot Telegram (docs/BOT.md §4, §6, §9) :
 * - routes internes `/api/v1/internal/bot/*` (jeton de service `BOT_SERVICE_TOKEN`, `BotServiceGuard`) ;
 * - liaison depuis l'app `/api/v1/telegram/*` (session) ;
 * - redirection mesurée `GET /api/v1/go/pro` ;
 * - boîte d'envoi des alertes `alert-deliveries/*` (livraisons créées par `api-alerts` à la création d'une alerte) ;
 * - jobs `telegram-link-purge` (codes expirés ou utilisés), `telegram-delivery-purge` (livraisons de plus de 30 j) et
 *   `telegram-account-purge` (comptes Telegram non liés inactifs depuis 90 j).
 * Requiert `ApiCoreModule` et `ApiPrismaModule` (globaux).
 */
@Module({
  imports: [ApiAuthModule, ApiAnalysisModule, ApiAlertsModule],
  controllers: [InternalBotController, TelegramLinkController, GoProController],
  providers: [BotServiceGuard, BotEventsService, BotAccountsService, BotScansService, BotChatsService, TelegramLinkService, TelegramLinkPurgeService, BotAlertDeliveriesService, TelegramDeliveryPurgeService, TelegramAccountPurgeService],
  exports: [BotAccountsService, BotEventsService, BotServiceGuard, TelegramLinkService, BotAlertDeliveriesService],
})
export class ApiBotModule {}
