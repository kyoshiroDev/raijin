import { botAlertDeliverySchema, type BotAlertDelivery } from '@raijin/shared-contracts';
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import * as z from 'zod';

/**
 * File BullMQ dédiée aux alertes Telegram (docs/BOT.md §7), préfixe `raijin-bot` (Redis du bot).
 * Une livraison réclamée auprès de l'API devient un job dont l'identifiant est celui de la livraison
 * (pas de doublon si elle est réclamée deux fois). Les reprises (429, panne) sont décidées par l'API
 * via le résultat `retry` : le job lui-même n'est tenté qu'une fois.
 */
export const TELEGRAM_ALERTS_QUEUE = 'telegram-alerts';
export const TELEGRAM_ALERT_JOB = 'deliver';

export const telegramAlertJobSchema = z.object({ delivery: botAlertDeliverySchema }).strict();
export type TelegramAlertJob = z.infer<typeof telegramAlertJobSchema>;

export const TELEGRAM_ALERT_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 86_400, count: 1_000 },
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

/** File en mémoire (tests, démonstration `fake`) : traite immédiatement si un gestionnaire est posé. */
export class MemoryTelegramAlertQueue implements TelegramAlertQueue {
  readonly jobs: BotAlertDelivery[] = [];
  private readonly seen = new Set<string>();

  constructor(private handler: ((delivery: BotAlertDelivery) => Promise<void>) | null = null) {}

  setHandler(handler: (delivery: BotAlertDelivery) => Promise<void>): void {
    this.handler = handler;
  }

  async enqueue(delivery: BotAlertDelivery): Promise<void> {
    if (this.seen.has(delivery.id)) return;
    this.seen.add(delivery.id);
    const parsed = telegramAlertJobSchema.parse({ delivery }).delivery;
    this.jobs.push(parsed);
    if (this.handler) await this.handler(parsed);
  }

  async close(): Promise<void> {
    this.handler = null;
  }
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
