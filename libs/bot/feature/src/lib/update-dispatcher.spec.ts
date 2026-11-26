import type { Update } from 'grammy/types';
import { UpdateDispatcher, updateChatKey } from './update-dispatcher';

function update(id: number, chatId: number): Update {
  return { update_id: id, message: { message_id: id, date: 0, chat: { id: chatId, type: 'private', first_name: 'A' }, text: 'x' } } as Update;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('UpdateDispatcher', () => {
  it('sérialise un même chat, parallélise les chats différents', async () => {
    const order: string[] = [];
    const releases = new Map<number, () => void>();
    const dispatcher = new UpdateDispatcher(
      (u) =>
        new Promise<void>((resolve) => {
          order.push(`start ${u.update_id}`);
          releases.set(u.update_id, () => {
            order.push(`end ${u.update_id}`);
            resolve();
          });
        }),
    );
    expect(dispatcher.accept(update(1, 10))).toBe('accepted');
    expect(dispatcher.accept(update(2, 10))).toBe('accepted');
    expect(dispatcher.accept(update(3, 20))).toBe('accepted');
    await tick();
    expect(order).toEqual(['start 1', 'start 3']);
    releases.get(1)?.();
    await tick();
    expect(order).toEqual(['start 1', 'start 3', 'end 1', 'start 2']);
    releases.get(2)?.();
    releases.get(3)?.();
    await dispatcher.drain(100);
    expect(dispatcher.size).toBe(0);
  });

  it('écarte un renvoi (update_id déjà vu) et refuse au-delà de la charge', async () => {
    const dispatcher = new UpdateDispatcher(() => new Promise(() => undefined), { maxPending: 2 });
    expect(dispatcher.accept(update(1, 1))).toBe('accepted');
    expect(dispatcher.accept(update(1, 1))).toBe('duplicate');
    expect(dispatcher.accept(update(2, 2))).toBe('accepted');
    expect(dispatcher.accept(update(3, 3))).toBe('busy');
  });

  it('une erreur de traitement est signalée sans bloquer la suite du chat', async () => {
    const errors: unknown[] = [];
    const handled: number[] = [];
    const dispatcher = new UpdateDispatcher(
      async (u) => {
        if (u.update_id === 1) throw new Error('boom');
        handled.push(u.update_id);
      },
      { onError: (error) => errors.push(error) },
    );
    dispatcher.accept(update(1, 5));
    dispatcher.accept(update(2, 5));
    await dispatcher.drain(100);
    expect(errors).toHaveLength(1);
    expect(handled).toEqual([2]);
    expect(dispatcher.accept(update(3, 5))).toBe('busy');
  });

  it('clé de chat : message, bouton, présence', () => {
    expect(updateChatKey(update(1, -100))).toBe('-100');
    expect(updateChatKey({ update_id: 2, callback_query: { id: 'c', from: { id: 9, is_bot: false, first_name: 'A' }, chat_instance: 'i' } } as Update)).toBe('9');
    expect(updateChatKey({ update_id: 3 } as Update)).toBe('none');
  });
});
