import { GrammyError, HttpError } from 'grammy';
import { MemoryRateLimiter } from './rate-limiter';
import { TelegramSender, classifyTelegramError } from './telegram-sender';

function apiError(code: number, description: string, parameters: Record<string, number> = {}) {
  return new GrammyError(`Call to 'sendMessage' failed! (${code}: ${description})`, { ok: false, error_code: code, description, parameters }, 'sendMessage', {});
}

/** Horloge virtuelle : `sleep` avance le temps au lieu d'attendre. */
function harness(options: { maxWaitMs?: number } = {}) {
  let now = 1_000_000;
  const sleeps: number[] = [];
  const limiter = new MemoryRateLimiter(() => now);
  const sender = new TelegramSender(limiter, {
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    ...options,
  });
  return { sender, sleeps, advance: (ms: number) => (now += ms) };
}

const PRIVATE = { chatId: '42', chatType: 'private' as const };
const GROUP = { chatId: '-100123', chatType: 'supergroup' as const };

describe('TelegramSender', () => {
  it('chat privé : 1 message par seconde', async () => {
    const { sender, sleeps } = harness();
    for (let i = 0; i < 3; i++) await expect(sender.send(PRIVATE, async () => i)).resolves.toEqual({ ok: true, value: i });
    expect(sleeps).toEqual([1_000, 1_000]);
  });

  it('groupe : 20 messages par minute (un toutes les 3 s)', async () => {
    const { sender, sleeps } = harness();
    await sender.send(GROUP, async () => 'a');
    await sender.send(GROUP, async () => 'b');
    expect(sleeps).toEqual([3_000]);
  });

  it('global : 25 messages par seconde tous chats confondus', async () => {
    const { sender, sleeps } = harness();
    await sender.send({ chatId: '1', chatType: 'private' }, async () => 1);
    await sender.send({ chatId: '2', chatType: 'private' }, async () => 2);
    expect(sleeps).toEqual([40]);
  });

  it('429 court : attend retry_after puis réussit', async () => {
    const { sender, sleeps } = harness();
    let calls = 0;
    const result = await sender.send(PRIVATE, async () => {
      calls++;
      if (calls === 1) throw apiError(429, 'Too Many Requests: retry after 2', { retry_after: 2 });
      return 'ok';
    });
    expect(result).toEqual({ ok: true, value: 'ok' });
    expect(calls).toBe(2);
    expect(sleeps[0]).toBe(2_000);
  });

  it('429 long : rend retry et bloque le chat jusqu’à retry_after', async () => {
    const { sender, sleeps } = harness({ maxWaitMs: 60_000 });
    const result = await sender.send(PRIVATE, async () => {
      throw apiError(429, 'Too Many Requests: retry after 30', { retry_after: 30 });
    });
    expect(result).toEqual({ ok: false, reason: 'retry', retryAfterSeconds: 30 });
    await sender.send(PRIVATE, async () => 'later');
    expect(sleeps.at(-1)).toBeGreaterThanOrEqual(30_000);
  });

  it('attente trop longue : retry sans appeler Telegram', async () => {
    const { sender } = harness({ maxWaitMs: 500 });
    await sender.send(PRIVATE, async () => 'first');
    const call = jest.fn(async () => 'second');
    await expect(sender.send(PRIVATE, call)).resolves.toEqual({ ok: false, reason: 'retry', retryAfterSeconds: 1 });
    expect(call).not.toHaveBeenCalled();
  });

  it('403 : bloqué (utilisateur qui a bloqué le bot, bot retiré du groupe)', async () => {
    const { sender } = harness();
    await expect(sender.send(PRIVATE, async () => Promise.reject(apiError(403, 'Forbidden: bot was blocked by the user')))).resolves.toEqual({
      ok: false,
      reason: 'blocked',
    });
  });

  it('400 : échec sans nouvelle tentative ; réseau : retry', async () => {
    const { sender } = harness();
    await expect(sender.send(PRIVATE, async () => Promise.reject(apiError(400, 'Bad Request: message is not modified')))).resolves.toEqual({
      ok: false,
      reason: 'failed',
      errorCode: 400,
    });
    await expect(sender.send(PRIVATE, async () => Promise.reject(new HttpError('Network request failed', new Error('x'))))).resolves.toEqual({
      ok: false,
      reason: 'retry',
      retryAfterSeconds: 5,
    });
  });

  it('actions (typing) : pas de créneau consommé', async () => {
    const { sender, sleeps } = harness();
    await sender.send(PRIVATE, async () => true, 'action');
    await sender.send(PRIVATE, async () => true, 'action');
    await sender.send(PRIVATE, async () => 'msg');
    expect(sleeps).toEqual([]);
  });
});

describe('classifyTelegramError', () => {
  it('lit error_code et retry_after sans le message', () => {
    expect(classifyTelegramError(apiError(429, 'x', { retry_after: 7 }))).toEqual({ reason: 'retry', errorCode: 429, retryAfterSeconds: 7 });
    expect(classifyTelegramError(apiError(502, 'Bad Gateway'))).toEqual({ reason: 'retry', errorCode: 502, retryAfterSeconds: 5 });
    expect(classifyTelegramError(new Error('boom'))).toEqual({ reason: 'failed', errorCode: null, retryAfterSeconds: null });
  });
});
