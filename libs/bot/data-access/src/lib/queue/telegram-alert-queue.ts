import { botAlertDeliverySchema, type BotAlertDelivery } from '@raijin/shared-contracts';
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import * as z from 'zod';

/**
 * File BullMQ dédiée aux alertes Telegram (docs/BOT.md §7), préfixe `raijin-bot` (Redis du bot).
 * Une livraison réclamée auprès de l'API devient un job dont l'identifiant est celui de la livraison
 * (pas de doublon tant qu'elle attend dans la file, par exemple réclamée de nouveau après un bail
 * expiré). Le job terminé est retiré aussitôt : une livraison rendue `retry` puis réclamée de nouveau
 * redevient un job. Les reprises (429, panne) sont décidées par l'API via le résultat `retry` : le
 * job lui-même n'est tenté qu'une fois.
 */
export const TELEGRAM_ALERTS_QUEUE = 'telegram-alerts';
export const TELEGRAM_ALERT_JOB = 'deliver';

export const telegramAlertJobSchema = z.object({ delivery: botAlertDeliverySchema }).strict();
export type TelegramAlertJob = z.infer<typeof telegramAlertJobSchema>;

export const TELEGRAM_ALERT_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: { age: 3_600, count: 1_000 },
} as const;

export interface TelegramAlertQueue {
  enqueue(delivery: BotAlertDelivery): Promise<void>;
  close(): Promise<void>;
}

/** Sous-ensemble de `Queue` utilisé (double de test sans Redis). */
export type AlertQueueLike = Pick<Queue<TelegramAlertJob>, 'add' | 'close'>;

export class BullTelegramAlertQueue implements TelegramAlertQueue {
  constructor(private readonly queue: AlertQueueLike) {}

  static create(connection: ConnectionOptions, prefix: string): BullTelegramAlertQueue {
    return new BullTelegramAlertQueue(new Queue<TelegramAlertJob>(TELEGRAM_ALERTS_QUEUE, { connection, prefix }));
  }

  async enqueue(delivery: BotAlertDelivery): Promise<void> {
    const data = telegramAlertJobSchema.parse({ delivery });
    await this.queue.add(TELEGRAM_ALERT_JOB, data, { ...TELEGRAM_ALERT_JOB_OPTIONS, jobId: delivery.id });
  }

  close(): Promise<void> {
    return this.queue.close();
  }
}

/**
 * File en mémoire (tests, démonstration `fake`) : traite immédiatement si un gestionnaire est posé.
 * Comme BullMQ, une livraison déjà en attente ou en cours n'est pas ajoutée deux fois ; une fois
 * traitée, elle peut l'être de nouveau (nouvelle réclamation après `retry`).
 */
export class MemoryTelegramAlertQueue implements TelegramAlertQueue {
  readonly jobs: BotAlertDelivery[] = [];
  private readonly pending = new Set<string>();

  constructor(private handler: ((delivery: BotAlertDelivery) => Promise<void>) | null = null) {}

  setHandler(handler: ((delivery: BotAlertDelivery) => Promise<void>) | null): void {
    this.handler = handler;
  }

  async enqueue(delivery: BotAlertDelivery): Promise<void> {
    if (this.pending.has(delivery.id)) return;
    const parsed = telegramAlertJobSchema.parse({ delivery }).delivery;
    this.jobs.push(parsed);
    if (!this.handler) {
      this.pending.add(parsed.id);
      return;
    }
    this.pending.add(parsed.id);
    try {
      await this.handler(parsed);
    } finally {
      this.pending.delete(parsed.id);
    }
  }

  async close(): Promise<void> {
    this.handler = null;
  }
}

/** Consommateur actif de la file (travailleur BullMQ ou gestionnaire de la file en mémoire). */
export interface TelegramAlertConsumer {
  /** Termine le job en cours puis s'arrête. */
  close(): Promise<void>;
}

export type TelegramAlertConsumerFactory = (handler: (delivery: BotAlertDelivery) => Promise<void>) => TelegramAlertConsumer;

/**
 * Fabrique du consommateur : file en mémoire → gestionnaire posé directement ; BullMQ → travailleur
 * sur une connexion dédiée (`duplicate()`, `maxRetriesPerRequest: null` exigé par BullMQ pour les
 * commandes bloquantes), fermée avec lui. Erreurs Redis jamais journalisées (l'URL contient le mot de passe).
 */
export function telegramAlertConsumerFactory(queue: TelegramAlertQueue, redis: Redis | null, prefix: string): TelegramAlertConsumerFactory {
  return (handler) => {
    if (queue instanceof MemoryTelegramAlertQueue) {
      queue.setHandler(handler);
      return { close: async () => queue.setHandler(null) };
    }
    // File BullMQ sans connexion fournie : rien à consommer ici (cas non câblé par le module).
    if (!redis) return { close: async () => undefined };
    const connection = redis.duplicate({ maxRetriesPerRequest: null });
    connection.on('error', () => undefined);
    const worker = createTelegramAlertWorker(connection, prefix, handler);
    worker.on('error', () => undefined);
    return {
      close: async () => {
        await worker.close().catch(() => undefined);
        connection.disconnect();
      },
    };
  };
}

/**
 * Travailleur de la file : les données du job sont revalidées par le contrat avant d'être traitées
 * (un job corrompu est abandonné sans être envoyé). Concurrence 1 : le limiteur fait le reste.
 */
export function createTelegramAlertWorker(
  connection: ConnectionOptions,
  prefix: string,
  handler: (delivery: BotAlertDelivery) => Promise<void>,
): Worker<TelegramAlertJob> {
  return new Worker<TelegramAlertJob>(
    TELEGRAM_ALERTS_QUEUE,
    async (job: Job<TelegramAlertJob>) => {
      const parsed = telegramAlertJobSchema.safeParse(job.data);
      if (!parsed.success) return;
      await handler(parsed.data.delivery);
    },
    { connection, prefix, concurrency: 1 },
  );
}
