import { makeBotAlert } from '@raijin/bot-util';
import type { BotAlertDelivery } from '@raijin/shared-contracts';
import { BullTelegramAlertQueue, MemoryTelegramAlertQueue, TELEGRAM_ALERT_JOB, type AlertQueueLike } from './telegram-alert-queue';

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

  it('mémoire : traite une fois chaque livraison', async () => {
    const handler = jest.fn().mockResolvedValue(undefined);
    const queue = new MemoryTelegramAlertQueue(handler);
    await queue.enqueue(DELIVERY);
    await queue.enqueue(DELIVERY);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(queue.jobs).toHaveLength(1);
  });
});
