import { randomBytes } from 'node:crypto';
import {
  isRaijinApiError,
  type TelegramAlertConsumer,
  type TelegramAlertConsumerFactory,
  type TelegramAlertQueue,
} from '@raijin/bot-data-access';
import { tPlain, translator } from '@raijin/bot-i18n';
import { buildAlertMessage, buildFullAnalysisUrl, buildProRedirectUrl } from '@raijin/bot-util';
import { BOT_ALERT_CLAIM_MAX, type BotAlertDelivery, type BotAlertResultRequest } from '@raijin/shared-contracts';
import { InlineKeyboard, type Api } from 'grammy';
import type { BotDeps } from './bot-deps';
import { describeError } from './messenger';

/**
 * Travailleur des alertes Telegram (docs/BOT.md §7). Une seule instance active (bail Redis
 * `lock:alert-worker`) réclame à intervalle régulier les livraisons dues auprès de l'API, les met dans
 * la file `telegram-alerts`, les envoie par `TelegramSender` (limites par chat et globale, 429, 403),
 * puis rend le résultat à l'API. Les journaux ne contiennent que des compteurs et des types d'alerte :
 * jamais d'identifiant d'utilisateur, de livraison ni de mint.
 */

/** Clé du bail d'instance active. */
export const ALERT_WORKER_LOCK_KEY = 'lock:alert-worker';
/** Lot réclamé à chaque relève : au plus le débit global de Telegram (25/s), pas de rafale. */
export const ALERT_CLAIM_BATCH = 25;
/** Lot complet : nouvelle relève après ce délai (il reste sans doute des livraisons dues). */
export const ALERT_FULL_BATCH_DELAY_MS = 2_000;
/** Attente maximale entre deux relèves quand l'API est indisponible (repli exponentiel). */
export const ALERT_MAX_BACKOFF_MS = 5 * 60_000;
/** Tentatives `retry` d'une même livraison avant de la déclarer `failed`. */
export const ALERT_MAX_ATTEMPTS = 5;
/** Livraison envoyée : mémorisée 24 h pour ne jamais l'envoyer deux fois (rapport perdu, bail expiré). */
export const ALERT_SENT_MARKER_SECONDS = 86_400;
/** Résultats en attente de rapport (API indisponible) gardés en mémoire au plus. */
const PENDING_REPORTS_MAX = 1_000;

export interface AlertWorkerStats {
  claimed: number;
  sent: number;
  retry: number;
  blocked: number;
  failed: number;
  /** Livraisons réclamées de nouveau alors qu'elles étaient déjà envoyées (rapport perdu, bail expiré). */
  duplicates: number;
  claimErrors: number;
  reportErrors: number;
}

export interface AlertWorkerOptions {
  /** Intervalle de relève (ms), `BOT_ALERT_POLL_SECONDS`. */
  readonly pollMs: number;
  readonly batchSize?: number;
  readonly maxBackoffMs?: number;
  readonly maxAttempts?: number;
  /** Identifiant de l'instance (bail) ; aléatoire par défaut. */
  readonly instanceId?: string;
  /** Attente entre deux relèves, interrompue par `stop()` (tests : attente pilotée). */
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface AlertWorkerPorts {
  readonly deps: BotDeps;
  /** Bot API (grammY) : seul `sendMessage` est utilisé. */
  readonly telegram: Pick<Api, 'sendMessage'>;
  readonly queue: TelegramAlertQueue;
  readonly consumer: TelegramAlertConsumerFactory;
}

function abortableWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal.addEventListener('abort', done, { once: true });
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}

/**
 * Boutons d'une alerte : « Full analysis » (URL Raijin depuis le mint validé, UTM) et, pour le Gratuit
 * (`delayed`), le bouton Pro (redirection mesurée). Aucun bouton d'achat.
 */
export function alertKeyboard(deps: BotDeps, delivery: BotAlertDelivery): InlineKeyboard {
  const keyboard = new InlineKeyboard();
  try {
    keyboard.url(tPlain(delivery.lang, 'button.full_analysis'), buildFullAnalysisUrl(deps.config.links.appUrl, delivery.alert.mint, 'private'));
  } catch {
    // Mint non conforme (le contrat le valide déjà) : pas de lien plutôt qu'un lien douteux.
  }
  if (delivery.delayed) keyboard.row().url(tPlain(delivery.lang, 'button.pro'), buildProRedirectUrl(deps.config.links.publicApiUrl, 'private'));
  return keyboard;
}

export class AlertDeliveryWorker {
  readonly stats: AlertWorkerStats = { claimed: 0, sent: 0, retry: 0, blocked: 0, failed: 0, duplicates: 0, claimErrors: 0, reportErrors: 0 };
  readonly instanceId: string;
  private readonly batchSize: number;
  private readonly maxBackoffMs: number;
  private readonly maxAttempts: number;
  private readonly lockTtlSeconds: number;
  private readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly pendingReports = new Map<string, BotAlertResultRequest>();
  private running = false;
  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;
  private consumer: TelegramAlertConsumer | null = null;
  private apiFailures = 0;
  private active: boolean | null = null;

  constructor(
    private readonly ports: AlertWorkerPorts,
    private readonly options: AlertWorkerOptions,
  ) {
    this.instanceId = options.instanceId ?? randomBytes(12).toString('hex');
    this.batchSize = Math.min(Math.max(1, options.batchSize ?? ALERT_CLAIM_BATCH), BOT_ALERT_CLAIM_MAX);
    this.maxBackoffMs = options.maxBackoffMs ?? ALERT_MAX_BACKOFF_MS;
    this.maxAttempts = options.maxAttempts ?? ALERT_MAX_ATTEMPTS;
    // Le bail survit à deux relèves manquées, puis une autre instance peut prendre le relais.
    this.lockTtlSeconds = Math.max(30, Math.ceil((options.pollMs * 3) / 1_000));
    this.wait = options.wait ?? abortableWait;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Résultats d'envoi pas encore acceptés par l'API (rendus à la relève suivante). */
  get pendingReportCount(): number {
    return this.pendingReports.size;
  }

  /** Démarre le consommateur de la file et la boucle de relève (sans effet si déjà démarré). */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    this.consumer = this.ports.consumer((delivery) => this.deliver(delivery));
    this.loop = this.run(this.abort.signal);
  }

  /**
   * Arrêt propre : plus de relève, job en cours terminé, résultats en attente rendus si possible,
   * bail libéré. Les livraisons réclamées non envoyées redeviennent disponibles à la fin du bail.
   */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.abort?.abort();
    await this.loop;
    await this.consumer?.close().catch(() => undefined);
    this.consumer = null;
    await this.flushReports();
    await this.ports.deps.store.releaseLease(ALERT_WORKER_LOCK_KEY, this.instanceId).catch(() => undefined);
    this.active = null;
  }

  /**
   * Une relève : bail, résultats en attente, réclamation d'un lot, mise en file. Renvoie l'attente
   * avant la relève suivante (ms). Ne lève jamais.
   */
  async tick(): Promise<number> {
    if (!(await this.holdLease())) return this.options.pollMs;
    if (!(await this.flushReports())) return this.backoff(null);
    let deliveries: readonly BotAlertDelivery[];
    try {
      deliveries = (await this.ports.deps.api.claimAlertDeliveries({ limit: this.batchSize })).deliveries;
    } catch (error) {
      this.stats.claimErrors += 1;
      return this.backoff(error);
    }
    if (this.apiFailures > 0) this.ports.deps.logger.log('alertes : API de nouveau joignable');
    this.apiFailures = 0;
    if (deliveries.length === 0) return this.options.pollMs;
    this.stats.claimed += deliveries.length;
    this.ports.deps.logger.log(`alertes réclamées n=${deliveries.length}`);
    for (const delivery of deliveries) {
      // Arrêt demandé : le reste du lot sera réclamé de nouveau à la fin du bail.
      if (!this.running && this.loop !== null) break;
      try {
        await this.ports.queue.enqueue(delivery);
      } catch (error) {
        this.ports.deps.logger.warn(`alerte non mise en file ${describeError(error)}`);
      }
    }
    return deliveries.length >= this.batchSize ? ALERT_FULL_BATCH_DELAY_MS : this.options.pollMs;
  }

  /** Envoi d'une livraison (gestionnaire de la file) puis rapport à l'API. Ne lève jamais. */
  async deliver(delivery: BotAlertDelivery): Promise<void> {
    const { store, logger } = this.ports.deps;
    const sentKey = `alert:sent:${delivery.id}`;
    if ((await store.get(sentKey).catch(() => null)) !== null) {
      this.stats.duplicates += 1;
      await this.report(delivery.id, { status: 'sent' });
      return;
    }
    let result: BotAlertResultRequest;
    try {
      result = await this.send(delivery);
    } catch (error) {
      logger.warn(`alerte non construite ${describeError(error)}`);
      result = { status: 'failed' };
    }
    if (result.status === 'sent') await store.set(sentKey, '1', ALERT_SENT_MARKER_SECONDS).catch(() => undefined);
    this.stats[result.status] += 1;
    logger.log(`alerte type=${delivery.alert.type} plan=${delivery.delayed ? 'free' : 'pro'} résultat=${result.status}`);
    await this.report(delivery.id, result);
  }

  private async send(delivery: BotAlertDelivery): Promise<BotAlertResultRequest> {
    const { deps, telegram } = this.ports;
    const html = buildAlertMessage({ alert: delivery.alert, delayed: delivery.delayed, lang: delivery.lang, t: translator(delivery.lang) });
    const keyboard = alertKeyboard(deps, delivery);
    const sent = await deps.sender.send({ chatId: delivery.telegramUserId, chatType: 'private' }, () =>
      telegram.sendMessage(delivery.telegramUserId, html, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: keyboard,
      }),
    );
    const attemptsKey = `alert:attempts:${delivery.id}`;
    if (sent.ok) {
      await deps.store.delete(attemptsKey).catch(() => undefined);
      return { status: 'sent' };
    }
    if (sent.reason === 'blocked') return { status: 'blocked' };
    if (sent.reason === 'failed') return { status: 'failed' };
    const attempts = await deps.store.increment(attemptsKey, ALERT_SENT_MARKER_SECONDS).catch(() => 1);
    if (attempts >= this.maxAttempts) return { status: 'failed' };
    return { status: 'retry', retryAfterSeconds: Math.min(Math.max(1, Math.ceil(sent.retryAfterSeconds)), 3_600) };
  }

  private async report(deliveryId: string, result: BotAlertResultRequest): Promise<void> {
    try {
      await this.ports.deps.api.reportAlertResult(deliveryId, result);
      this.pendingReports.delete(deliveryId);
    } catch (error) {
      // Livraison inconnue ou bail repris : rien à rendre. Sinon (API indisponible) : rendu plus tard.
      if (isRaijinApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
        this.pendingReports.delete(deliveryId);
        return;
      }
      this.stats.reportErrors += 1;
      if (this.pendingReports.size < PENDING_REPORTS_MAX || this.pendingReports.has(deliveryId)) this.pendingReports.set(deliveryId, result);
    }
  }

  /** Rend les résultats en attente ; `false` si l'API est encore indisponible. */
  private async flushReports(): Promise<boolean> {
    for (const [deliveryId, result] of [...this.pendingReports]) {
      const before = this.stats.reportErrors;
      await this.report(deliveryId, result);
      if (this.stats.reportErrors > before) return false;
    }
    return true;
  }

  private async holdLease(): Promise<boolean> {
    let active: boolean;
    try {
      active = await this.ports.deps.store.acquireLease(ALERT_WORKER_LOCK_KEY, this.instanceId, this.lockTtlSeconds);
    } catch {
      // Redis indisponible : sans bail, aucune relève (jamais deux instances actives).
      active = false;
    }
    if (active !== this.active) {
      this.ports.deps.logger.log(active ? 'alertes : instance active' : 'alertes : en attente (autre instance active ou Redis indisponible)');
      this.active = active;
    }
    return active;
  }

  private backoff(error: unknown): number {
    this.apiFailures += 1;
    if (this.apiFailures === 1) this.ports.deps.logger.warn(`alertes : API indisponible ${error === null ? 'rapport' : describeError(error)}, nouvel essai`);
    const exponential = Math.min(this.options.pollMs * 2 ** (this.apiFailures - 1), this.maxBackoffMs);
    const hinted = isRaijinApiError(error) && error.retryAfterSeconds ? error.retryAfterSeconds * 1_000 : 0;
    return Math.min(Math.max(exponential, hinted), this.maxBackoffMs);
  }

  private async run(signal: AbortSignal): Promise<void> {
    while (this.running) {
      let delay: number;
      try {
        delay = await this.tick();
      } catch (error) {
        this.ports.deps.logger.error(`alertes : relève en échec ${describeError(error)}`);
        delay = this.options.pollMs;
      }
      if (!this.running) break;
      await this.wait(delay, signal);
    }
  }
}
