import { Module, type DynamicModule } from '@nestjs/common';
import { BotFeatureModule, type BotFeatureOptions } from '@raijin/bot-feature';
import { HealthController } from './health.controller';
import { WebhookController } from './webhook.controller';

/**
 * Application du bot (docs/BOT.md §3) : santé, webhook, et le module du bot. Aucune logique métier
 * ici : tout vit dans `libs/bot/*`.
 */
@Module({})
export class AppModule {
  static forRoot(options: BotFeatureOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [BotFeatureModule.forRoot(options)],
      controllers: [HealthController, WebhookController],
    };
  }
}
