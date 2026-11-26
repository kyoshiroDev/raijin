import { Module } from '@nestjs/common';
import { BotFeatureModule } from '@raijin/bot-feature';
import { HealthController } from './health.controller';

@Module({
  imports: [BotFeatureModule],
  controllers: [HealthController],
})
export class AppModule {}
