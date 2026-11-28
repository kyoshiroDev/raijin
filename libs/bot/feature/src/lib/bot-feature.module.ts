import { Logger, Module, type DynamicModule } from '@nestjs/common';
import {
  BOT_CONFIG,
  BOT_STATE_STORE,
  BotDataAccessModule,
  BotState,
  RAIJIN_API,
  TELEGRAM_ALERT_CONSUMER,
  TELEGRAM_ALERT_QUEUE,
  TelegramSender,
  type BotConfig,
  type BotStateStore,
  type RaijinApi,
  type TelegramAlertConsumerFactory,
  type TelegramAlertQueue,
} from '@raijin/bot-data-access';
import type { Bot } from 'grammy';
import { AlertDeliveryWorker, type AlertWorkerOptions } from './alert-worker';
import type { BotDeps, BotLogger, RaijinContext } from './bot-deps';
import { BotRuntime, type BotRuntimeOptions } from './bot-runtime';
import { createRaijinBot, type CreateBotOptions } from './create-bot';

export const BOT_DEPS = Symbol('BOT_DEPS');
export const BOT_LOGGER = Symbol('BOT_LOGGER');
/** Instance grammY du bot. */
export const RAIJIN_BOT = Symbol('RAIJIN_BOT');
/** Travailleur d'alertes (`null` si `BOT_ALERT_WORKER=off` ou désactivé par les options). */
export const ALERT_WORKER = Symbol('ALERT_WORKER');

/** Délai par défaut avant le message « Analyse en cours… ». */
export const BOT_PROGRESS_DELAY_MS = 1_000;

export interface BotFeatureOptions {
  readonly config: BotConfig;
  /** Remplace le client HTTP de l'API (tests d'intégration, démonstration). */
  readonly raijinApi?: RaijinApi;
  /** Faux Telegram (identité connue, transformateurs de la Bot API). */
  readonly telegram?: CreateBotOptions;
  readonly runtime?: BotRuntimeOptions;
  readonly logger?: BotLogger;
  readonly progressDelayMs?: number;
  readonly now?: () => number;
  /** Travailleur d'alertes : `false` le désactive (tests), un objet en ajuste les réglages. */
  readonly alertWorker?: false | Partial<AlertWorkerOptions>;
}

/** Journal Nest du bot (messages déjà sans contenu ni secret). */
function nestLogger(): BotLogger {
  const logger = new Logger('Bot');
  return { log: (message) => logger.log(message), warn: (message) => logger.warn(message), error: (message) => logger.error(message) };
}

/**
 * Module du bot (docs/BOT.md §3) : commandes, analyses privé/groupe, liaison, réglages de groupe et
 * transport (`BotRuntime`). Les accès (API interne, Redis du bot, envoi limité) viennent de
 * `BotDataAccessModule`.
 */
@Module({})
export class BotFeatureModule {
  static forRoot(options: BotFeatureOptions): DynamicModule {
    return {
      module: BotFeatureModule,
      imports: [BotDataAccessModule.forRoot({ config: options.config, ...(options.raijinApi ? { raijinApi: options.raijinApi } : {}) })],
      providers: [
        { provide: BOT_LOGGER, useFactory: (): BotLogger => options.logger ?? nestLogger() },
        {
          provide: BOT_DEPS,
          inject: [BOT_CONFIG, RAIJIN_API, BotState, BOT_STATE_STORE, TelegramSender, BOT_LOGGER],
          useFactory: (config: BotConfig, api: RaijinApi, state: BotState, store: BotStateStore, sender: TelegramSender, logger: BotLogger): BotDeps => ({
            config,
            api,
            state,
            store,
            sender,
            logger,
            now: options.now ?? (() => Date.now()),
            progressDelayMs: options.progressDelayMs ?? BOT_PROGRESS_DELAY_MS,
          }),
        },
        { provide: RAIJIN_BOT, inject: [BOT_DEPS], useFactory: (deps: BotDeps) => createRaijinBot(deps, options.telegram) },
        {
          provide: ALERT_WORKER,
          inject: [BOT_DEPS, RAIJIN_BOT, TELEGRAM_ALERT_QUEUE, TELEGRAM_ALERT_CONSUMER],
          useFactory: (deps: BotDeps, bot: Bot<RaijinContext>, queue: TelegramAlertQueue, consumer: TelegramAlertConsumerFactory): AlertDeliveryWorker | null =>
            options.alertWorker === false || !deps.config.alertWorkerEnabled
              ? null
              : new AlertDeliveryWorker(
                  { deps, telegram: bot.api, queue, consumer },
                  { pollMs: deps.config.alertPollSeconds * 1_000, ...(options.alertWorker ?? {}) },
                ),
        },
        {
          provide: BotRuntime,
          inject: [RAIJIN_BOT, BOT_CONFIG, BOT_LOGGER, ALERT_WORKER],
          useFactory: (bot: Bot<RaijinContext>, config: BotConfig, logger: BotLogger, worker: AlertDeliveryWorker | null) =>
            new BotRuntime(bot, config, logger, options.runtime, worker),
        },
      ],
      exports: [RAIJIN_BOT, BotRuntime, BOT_DEPS, ALERT_WORKER],
    };
  }
}
