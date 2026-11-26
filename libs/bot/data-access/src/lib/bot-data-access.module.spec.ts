import { Test } from '@nestjs/testing';
import { HttpRaijinApiClient } from './api/http-raijin-api.client';
import { BOT_STATE_STORE, BotDataAccessModule, RAIJIN_API, TELEGRAM_ALERT_QUEUE, TELEGRAM_RATE_LIMITER } from './bot-data-access.module';
import { loadBotConfig } from './config/bot-config';
import { MemoryTelegramAlertQueue } from './queue/telegram-alert-queue';
import { BotState } from './state/bot-state';
import { MemoryBotStateStore } from './state/bot-state-store';
import { MemoryRateLimiter } from './telegram/rate-limiter';
import { TelegramSender } from './telegram/telegram-sender';
import { FakeRaijinApi } from './testing/fake-raijin-api';

describe('BotDataAccessModule', () => {
  it('mode fake sans Redis ni jeton : implémentations en mémoire', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [BotDataAccessModule.forRoot({ config: loadBotConfig({ BOT_TRANSPORT: 'fake' }) })] }).compile();
    expect(moduleRef.get(RAIJIN_API)).toBeInstanceOf(FakeRaijinApi);
    expect(moduleRef.get(BOT_STATE_STORE)).toBeInstanceOf(MemoryBotStateStore);
    expect(moduleRef.get(TELEGRAM_RATE_LIMITER)).toBeInstanceOf(MemoryRateLimiter);
    expect(moduleRef.get(TELEGRAM_ALERT_QUEUE)).toBeInstanceOf(MemoryTelegramAlertQueue);
    expect(moduleRef.get(BotState)).toBeInstanceOf(BotState);
    expect(moduleRef.get(TelegramSender)).toBeInstanceOf(TelegramSender);
    await moduleRef.close();
  });

  it('jeton de service présent : client HTTP des routes internes', async () => {
    const config = loadBotConfig({ BOT_TRANSPORT: 'fake', BOT_SERVICE_TOKEN: 'x'.repeat(64) });
    const moduleRef = await Test.createTestingModule({ imports: [BotDataAccessModule.forRoot({ config })] }).compile();
    expect(moduleRef.get(RAIJIN_API)).toBeInstanceOf(HttpRaijinApiClient);
    await moduleRef.close();
  });
});
