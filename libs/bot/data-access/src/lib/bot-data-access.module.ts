import { Inject, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { HttpRaijinApiClient } from './api/http-raijin-api.client';
import type { RaijinApi } from './api/raijin-api';
import type { BotConfig } from './config/bot-config';
import {
  BullTelegramAlertQueue,
  MemoryTelegramAlertQueue,
  telegramAlertConsumerFactory,
  type TelegramAlertConsumerFactory,
  type TelegramAlertQueue,
} from './queue/telegram-alert-queue';
import { BotState } from './state/bot-state';
import { MemoryBotStateStore, RedisBotStateStore, type BotStateStore } from './state/bot-state-store';
import { MemoryRateLimiter, RedisRateLimiter, type RateLimiter } from './telegram/rate-limiter';
import { TelegramSender } from './telegram/telegram-sender';
import { FakeRaijinApi } from './testing/fake-raijin-api';

/** Jetons d'injection des ports du bot. */
export const BOT_CONFIG = Symbol('BOT_CONFIG');
export const RAIJIN_API = Symbol('RAIJIN_API');
export const BOT_STATE_STORE = Symbol('BOT_STATE_STORE');
export const TELEGRAM_RATE_LIMITER = Symbol('TELEGRAM_RATE_LIMITER');
export const TELEGRAM_ALERT_QUEUE = Symbol('TELEGRAM_ALERT_QUEUE');
/** Fabrique du consommateur de la file `telegram-alerts` (travailleur BullMQ ou file en mémoire). */
export const TELEGRAM_ALERT_CONSUMER = Symbol('TELEGRAM_ALERT_CONSUMER');
/** Connexion Redis du bot (`null` sans `BOT_REDIS_URL`) ; un travailleur BullMQ en fait un `duplicate()`. */
export const BOT_REDIS = Symbol('BOT_REDIS');

export interface BotDataAccessOptions {
  readonly config: BotConfig;
  /** Remplace le client HTTP (tests d'intégration, démonstration `fake` sans API). */
  readonly raijinApi?: RaijinApi;
}

/** Ferme la file et la connexion Redis à l'arrêt du processus. */
export class BotDataAccessLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(BOT_REDIS) private readonly redis: Redis | null,
    @Inject(TELEGRAM_ALERT_QUEUE) private readonly queue: TelegramAlertQueue,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close().catch(() => undefined);
    this.redis?.disconnect();
  }
}

/**
 * Accès aux données du bot (docs/BOT.md §3) : client des routes internes de l'API, état Redis du
 * bot, limiteur d'envoi Telegram et file BullMQ `telegram-alerts`. Sans `BOT_REDIS_URL` (hors
 * production ; requis en production par la config) : état, limiteur et file en mémoire. Sans
 * `BOT_SERVICE_TOKEN` (hors production) : faux `RaijinApi` en mémoire.
 */
@Module({})
export class BotDataAccessModule {
  static forRoot(options: BotDataAccessOptions): DynamicModule {
    const { config } = options;
    return {
      module: BotDataAccessModule,
      global: true,
      providers: [
        { provide: BOT_CONFIG, useValue: config },
        {
          provide: BOT_REDIS,
          useFactory: (): Redis | null => {
            if (!config.redisUrl) return null;
            const redis = new Redis(config.redisUrl.reveal(), { maxRetriesPerRequest: 1, connectTimeout: 2_000 });
            // Jamais journalisé ici : le message d'erreur peut contenir l'URL (mot de passe ACL).
            redis.on('error', () => undefined);
            return redis;
          },
        },
        {
          provide: RAIJIN_API,
          useFactory: (): RaijinApi =>
            options.raijinApi ??
            (config.api.serviceToken
              ? new HttpRaijinApiClient({ baseUrl: config.api.internalUrl, serviceToken: config.api.serviceToken, timeoutMs: config.api.timeoutMs })
              : new FakeRaijinApi()),
        },
        {
          provide: BOT_STATE_STORE,
          inject: [BOT_REDIS],
          useFactory: (redis: Redis | null): BotStateStore => (redis ? new RedisBotStateStore(redis) : new MemoryBotStateStore()),
        },
        { provide: BotState, inject: [BOT_STATE_STORE], useFactory: (store: BotStateStore) => new BotState(store) },
        {
          provide: TELEGRAM_RATE_LIMITER,
          inject: [BOT_REDIS],
          useFactory: (redis: Redis | null): RateLimiter => (redis ? new RedisRateLimiter(redis) : new MemoryRateLimiter()),
        },
        { provide: TelegramSender, inject: [TELEGRAM_RATE_LIMITER], useFactory: (limiter: RateLimiter) => new TelegramSender(limiter) },
        {
          provide: TELEGRAM_ALERT_QUEUE,
          inject: [BOT_REDIS],
          useFactory: (redis: Redis | null): TelegramAlertQueue =>
            redis ? BullTelegramAlertQueue.create(redis, config.bullmqPrefix) : new MemoryTelegramAlertQueue(),
        },
        {
          provide: TELEGRAM_ALERT_CONSUMER,
          inject: [TELEGRAM_ALERT_QUEUE, BOT_REDIS],
          useFactory: (queue: TelegramAlertQueue, redis: Redis | null): TelegramAlertConsumerFactory =>
            telegramAlertConsumerFactory(queue, redis, config.bullmqPrefix),
        },
        BotDataAccessLifecycle,
      ],
      exports: [
        BOT_CONFIG,
        BOT_REDIS,
        RAIJIN_API,
        BOT_STATE_STORE,
        BotState,
        TELEGRAM_RATE_LIMITER,
        TelegramSender,
        TELEGRAM_ALERT_QUEUE,
        TELEGRAM_ALERT_CONSUMER,
      ],
    };
  }
}
