import { makeBotAlert } from '@raijin/bot-util';
import type { BotAlertDelivery } from '@raijin/shared-contracts';
import {
  BullTelegramAlertQueue,
  MemoryTelegramAlertQueue,
  TELEGRAM_ALERT_JOB,
  TELEGRAM_ALERT_JOB_OPTIONS,
  telegramAlertConsumerFactory,
  type AlertQueueLike,
} from './telegram-alert-queue';

const DELIVERY: BotAlertDelivery = {
  id: '7d1f7f3a-1c2b-4d5e-8f90-a1b2c3d4e5f6',
  telegramUserId: '424242',
  lang: 'fr',
  delayed: true,
  alert: makeBotAlert('lp_removed'),
};

describe('file telegram-alerts', () => {
  it('BullMQ : identifiant de job = livraison, une seule tentative', async () => {
    const add = jest.fn().mockResolvedValue(undefined);
    const queue = new BullTelegramAlertQueue({ add, close: jest.fn() } as unknown as AlertQueueLike);
    await queue.enqueue(DELIVERY);
    expect(add).toHaveBeenCalledWith(TELEGRAM_ALERT_JOB, { delivery: DELIVERY }, expect.objectContaining({ jobId: DELIVERY.id, attempts: 1 }));
  });

  it('refuse une livraison non conforme', async () => {
    const add = jest.fn();
    const queue = new BullTelegramAlertQueue({ add, close: jest.fn() } as unknown as AlertQueueLike);
    await expect(queue.enqueue({ ...DELIVERY, telegramUserId: 'abc' })).rejects.toThrow();
    expect(add).not.toHaveBeenCalled();
  });

  it('BullMQ : job terminé retiré aussitôt (une livraison rendue `retry` redevient un job)', () => {
    expect(TELEGRAM_ALERT_JOB_OPTIONS.removeOnComplete).toBe(true);
  });

  it('mémoire : pas de doublon tant que la livraison est en cours, de nouveau traitable ensuite', async () => {
    let release: () => void = () => undefined;
    const handler = jest.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const queue = new MemoryTelegramAlertQueue(handler);
    const first = queue.enqueue(DELIVERY);
    await queue.enqueue(DELIVERY);
    expect(handler).toHaveBeenCalledTimes(1);
    release();
    await first;
    const second = queue.enqueue(DELIVERY);
    release();
    await second;
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('mémoire sans gestionnaire : livraisons gardées, doublon ignoré', async () => {
    const queue = new MemoryTelegramAlertQueue();
    await queue.enqueue(DELIVERY);
    await queue.enqueue(DELIVERY);
    expect(queue.jobs).toHaveLength(1);
  });

  it('consommateur en mémoire : gestionnaire posé puis retiré à la fermeture', async () => {
    const queue = new MemoryTelegramAlertQueue();
    const handler = jest.fn().mockResolvedValue(undefined);
    const consumer = telegramAlertConsumerFactory(queue, null, 'raijin-bot')(handler);
    await queue.enqueue(DELIVERY);
    expect(handler).toHaveBeenCalledTimes(1);
    await consumer.close();
    await queue.enqueue({ ...DELIVERY, id: '7d1f7f3a-1c2b-4d5e-8f90-a1b2c3d4e5f7' });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
