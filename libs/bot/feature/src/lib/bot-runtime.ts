import type { BotConfig } from '@raijin/bot-data-access';
import type { BeforeApplicationShutdown, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import type { Bot } from 'grammy';
import type { Update } from 'grammy/types';
import type { AlertDeliveryWorker } from './alert-worker';
import type { BotLogger, RaijinContext } from './bot-deps';
import { BOT_ALLOWED_UPDATES, registerBotProfile } from './create-bot';
import { describeError } from './messenger';
import { UpdateDispatcher, type DispatchResult } from './update-dispatcher';

export type BotRuntimeStatus = 'starting' | 'ready' | 'failed' | 'stopped';

export interface BotRuntimeOptions {
  /** Démarrage automatique du transport au démarrage de Nest (désactivé dans certains tests). */
  readonly autoStart?: boolean;
  /** Attente entre deux tentatives d'initialisation (`getMe`) si Telegram est injoignable. */
  readonly retryDelayMs?: number;
}

/** Connexions simultanées du webhook demandées à Telegram (le dispatcher sérialise par chat). */
const WEBHOOK_MAX_CONNECTIONS = 20;

/**
 * Transport du bot (docs/BOT.md §2 et §11) : webhook en production (`setWebhook` avec `secret_token`,
 * mises à jour reçues par `POST /telegram/webhook`), long polling en développement (grammY supprime
 * alors le webhook), et `fake` : polling contre le faux serveur Bot API local, sans compte Telegram.
 * Au démarrage : `getMe` (réessayé), puis commandes et descriptions, puis le travailleur d'alertes
 * s'il est fourni (`BOT_ALERT_WORKER=off` : aucun). Arrêt propre : travailleur d'alertes arrêté avant
 * la fermeture de Redis, fin du polling, mises à jour en cours terminées.
 */
export class BotRuntime implements OnApplicationBootstrap, BeforeApplicationShutdown, OnApplicationShutdown {
  private current: BotRuntimeStatus = 'starting';
  private stopping = false;
  private started: Promise<void> | null = null;
  readonly dispatcher: UpdateDispatcher;

  constructor(
    private readonly bot: Bot<RaijinContext>,
    private readonly config: BotConfig,
    private readonly logger: BotLogger,
    private readonly options: BotRuntimeOptions = {},
    readonly alertWorker: AlertDeliveryWorker | null = null,
  ) {
    this.dispatcher = new UpdateDispatcher((update) => this.bot.handleUpdate(update), {
      onError: (error) => this.logger.error(`mise à jour en échec ${describeError(error)}`),
    });
  }

  get status(): BotRuntimeStatus {
    return this.current;
  }

  get transport(): BotConfig['transport'] {
    return this.config.transport;
  }

  onApplicationBootstrap(): void {
    if (this.options.autoStart === false) return;
    void this.start();
  }

  /** Démarre le transport (une seule fois) ; résolu quand le bot est prêt, a échoué ou est arrêté. */
  start(): Promise<void> {
    this.started ??= this.run();
    return this.started;
  }

  /** Webhook : mise à jour déjà vérifiée (secret) et validée (forme) par le contrôleur. */
  acceptWebhookUpdate(update: Update): DispatchResult {
    if (this.config.transport !== 'webhook' || this.current !== 'ready') return 'busy';
    return this.dispatcher.accept(update);
  }

  /** Avant la fermeture de la file et de Redis (`BotDataAccessLifecycle`). */
  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    await this.alertWorker?.stop();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    await this.alertWorker?.stop();
    if (this.bot.isRunning()) await this.bot.stop().catch(() => undefined);
    await this.dispatcher.drain();
    this.current = 'stopped';
  }

  private startAlerts(): void {
    if (this.stopping || !this.alertWorker) return;
    this.alertWorker.start();
    this.logger.log('travailleur d’alertes démarré');
  }

  private async run(): Promise<void> {
    while (!this.stopping) {
      try {
        await this.bot.init();
        break;
      } catch (error) {
        this.logger.warn(`getMe en échec ${describeError(error)}, nouvel essai`);
        await new Promise((resolve) => setTimeout(resolve, this.options.retryDelayMs ?? 5_000));
      }
    }
    if (this.stopping) return;
    await registerBotProfile(this.bot.api, this.logger);

    if (this.config.transport === 'webhook') {
      const { webhookUrl, webhookSecret } = this.config.telegram;
      if (!webhookUrl || !webhookSecret) {
        this.current = 'failed';
        return;
      }
      try {
        await this.bot.api.setWebhook(webhookUrl, {
          secret_token: webhookSecret.reveal(),
          allowed_updates: [...BOT_ALLOWED_UPDATES],
          max_connections: WEBHOOK_MAX_CONNECTIONS,
        });
        this.current = 'ready';
        this.logger.log('bot prêt (webhook)');
        this.startAlerts();
      } catch (error) {
        this.current = 'failed';
        this.logger.error(`setWebhook en échec ${describeError(error)}`);
      }
      return;
    }

    // Polling et fake : grammY supprime le webhook éventuel puis lit getUpdates en boucle.
    await new Promise<void>((resolve) => {
      this.bot
        .start({
          allowed_updates: [...BOT_ALLOWED_UPDATES],
          onStart: () => {
            this.current = 'ready';
            this.logger.log(`bot prêt (${this.config.transport})`);
            this.startAlerts();
            resolve();
          },
        })
        .catch((error: unknown) => {
          if (!this.stopping) {
            this.current = 'failed';
            this.logger.error(`polling arrêté ${describeError(error)}`);
          }
          resolve();
        });
    });
  }
}
