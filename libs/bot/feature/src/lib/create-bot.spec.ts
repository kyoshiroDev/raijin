import { BotState, MemoryBotStateStore } from '@raijin/bot-data-access';
import { markCommitted, type RaijinContext } from './bot-deps';
import { dedupeMiddleware } from './create-bot';

/** Contexte minimal : `update_id` et, comme le middleware de requête, `ctx.raijin` posé avant la commande. */
function fakeContext(updateId: number): RaijinContext {
  return { update: { update_id: updateId } } as unknown as RaijinContext;
}

function setup() {
  const store = new MemoryBotStateStore();
  const state = new BotState(store);
  const logs: string[] = [];
  const logger = { log: (line: string) => logs.push(line), warn: () => undefined, error: () => undefined };
  return { store, state, logs, middleware: dedupeMiddleware({ state, logger }) };
}

const withRequest = (ctx: RaijinContext): void => {
  ctx.raijin = { committed: false } as RaijinContext['raijin'];
};

describe('dedupeMiddleware', () => {
  it('erreur avant tout effet de bord : réservation annulée, le renvoi est traité', async () => {
    const { store, middleware } = setup();
    const ctx = fakeContext(1);
    await expect(
      middleware(ctx, async () => {
        withRequest(ctx);
        throw new Error('redis');
      }),
    ).rejects.toThrow('redis');
    expect(await store.get('update:1')).toBeNull();
    const next = jest.fn(async () => undefined);
    await middleware(fakeContext(1), next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('erreur avant le middleware de requête (pas de ctx.raijin) : réservation annulée', async () => {
    const { store, middleware } = setup();
    await expect(middleware(fakeContext(2), async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await store.get('update:2')).toBeNull();
  });

  it('erreur après un effet de bord (quota décompté, suivi…) : réservation gardée, le renvoi est un doublon', async () => {
    const { store, logs, middleware } = setup();
    const ctx = fakeContext(3);
    await expect(
      middleware(ctx, async () => {
        withRequest(ctx);
        markCommitted(ctx);
        throw new Error('telegram 500');
      }),
    ).rejects.toThrow('telegram 500');
    expect(await store.get('update:3')).toBe('1');
    const next = jest.fn(async () => undefined);
    await middleware(fakeContext(3), next);
    expect(next).not.toHaveBeenCalled();
    expect(logs).toContain('update kind=duplicate result=ignored');
  });

  it('erreur rattrapée plus loin (errorBoundary) : rien ne remonte, réservation gardée', async () => {
    const { store, middleware } = setup();
    const ctx = fakeContext(4);
    await middleware(ctx, async () => {
      withRequest(ctx);
      try {
        throw new Error('api 500');
      } catch {
        // Réponse neutre envoyée par onError.
      }
    });
    expect(await store.get('update:4')).toBe('1');
  });
});
