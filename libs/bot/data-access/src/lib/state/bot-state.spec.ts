import { BOT_FIXTURE_MINTS } from '@raijin/bot-util';
import { BOT_LINK_CONFIRM_TTL_SECONDS, BOT_UPDATE_DEDUPE_SECONDS } from '@raijin/shared-contracts';
import { BOT_LINK_CALLBACKS_PER_MINUTE, BOT_UPDATE_MEMORY_IDS, BotState, LINK_CONFIRM_NONCE_PATTERN } from './bot-state';
import {
  ACQUIRE_LEASE_SCRIPT,
  INCREMENT_WITH_TTL_SCRIPT,
  MemoryBotStateStore,
  RELEASE_LEASE_SCRIPT,
  RedisBotStateStore,
  TAKE_SCRIPT,
  type RedisLike,
} from './bot-state-store';

function clock(start = Date.parse('2026-11-26T10:00:00.000Z')) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

const MINT = BOT_FIXTURE_MINTS.warn;

describe('BotState (anti-spam)', () => {
  it('même token dans le groupe : retrouvé pendant 10 min', async () => {
    const time = clock();
    const state = new BotState(new MemoryBotStateStore(time.now), time.now);
    await state.recordGroupScan('-100123', MINT, 77);
    time.advance(9 * 60_000);
    await expect(state.findRecentGroupScan('-100123', MINT)).resolves.toEqual({ messageId: 77, at: Date.parse('2026-11-26T10:00:00.000Z') });
    await expect(state.findRecentGroupScan('-100999', MINT)).resolves.toBeNull();
    time.advance(61_000);
    await expect(state.findRecentGroupScan('-100123', MINT)).resolves.toBeNull();
  });

  it('20 analyses par heure et par groupe, puis nouvelle fenêtre', async () => {
    const time = clock();
    const state = new BotState(new MemoryBotStateStore(time.now), time.now);
    const results: boolean[] = [];
    for (let i = 0; i < 21; i++) results.push(await state.takeGroupAnalysis('-100123', 20));
    expect(results.filter(Boolean)).toHaveLength(20);
    expect(results[20]).toBe(false);
    time.advance(3_600_000);
    await expect(state.takeGroupAnalysis('-100123', 20)).resolves.toBe(true);
  });

  it('utilisateur au-delà de 5 demandes par minute : ignoré 10 min', async () => {
    const time = clock();
    const state = new BotState(new MemoryBotStateStore(time.now), time.now);
    const results: boolean[] = [];
    for (let i = 0; i < 6; i++) results.push(await state.admitUserRequest('42'));
    expect(results).toEqual([true, true, true, true, true, false]);
    time.advance(5 * 60_000);
    await expect(state.admitUserRequest('42')).resolves.toBe(false);
    time.advance(5 * 60_000 + 1);
    await expect(state.admitUserRequest('42')).resolves.toBe(true);
    await expect(state.admitUserRequest('43')).resolves.toBe(true);
  });

  it('boutons de liaison : plafond dédié de 10 appuis par minute et par utilisateur, indépendant du silence', async () => {
    const time = clock();
    const state = new BotState(new MemoryBotStateStore(time.now), time.now);
    const results: boolean[] = [];
    for (let i = 0; i < BOT_LINK_CALLBACKS_PER_MINUTE + 2; i++) results.push(await state.admitLinkCallback('42'));
    expect(results.filter(Boolean)).toHaveLength(BOT_LINK_CALLBACKS_PER_MINUTE);
    expect(results.slice(-2)).toEqual([false, false]);
    // Ni compté dans les 5 demandes par minute, ni source de silence.
    await expect(state.isMuted('42')).resolves.toBe(false);
    await expect(state.admitUserRequest('42')).resolves.toBe(true);
    await expect(state.admitLinkCallback('43')).resolves.toBe(true);
    time.advance(60_000);
    await expect(state.admitLinkCallback('42')).resolves.toBe(true);
  });

  it('Rescan : 1 par minute et par token', async () => {
    const time = clock();
    const state = new BotState(new MemoryBotStateStore(time.now), time.now);
    await expect(state.tryRescan(MINT)).resolves.toBe(true);
    await expect(state.tryRescan(MINT)).resolves.toBe(false);
    time.advance(60_000);
    await expect(state.tryRescan(MINT)).resolves.toBe(true);
  });

  it('caches d’admin (5 min) et de file_id (10 min)', async () => {
    const time = clock();
    const state = new BotState(new MemoryBotStateStore(time.now), time.now);
    await expect(state.getCachedAdmin('-1', '2')).resolves.toBeNull();
    await state.setCachedAdmin('-1', '2', false);
    await expect(state.getCachedAdmin('-1', '2')).resolves.toBe(false);
    await state.setOgFileId(MINT, '"v1"', 'AgACAgQAAxkBAAIB');
    await state.setOgFileId(MINT, '"v2"', 'bad id with spaces');
    await expect(state.getOgFileId(MINT, '"v1"')).resolves.toBe('AgACAgQAAxkBAAIB');
    await expect(state.getOgFileId(MINT, '"v2"')).resolves.toBeNull();
    time.advance(300_000);
    await expect(state.getCachedAdmin('-1', '2')).resolves.toBeNull();
    time.advance(300_000);
    await expect(state.getOgFileId(MINT, '"v1"')).resolves.toBeNull();
  });
});

describe('RedisBotStateStore', () => {
  it('préfixe raijin-bot:, SET EX / NX, INCR atomique avec durée de vie', async () => {
    const data = new Map<string, string>();
    const calls: unknown[][] = [];
    const redis: RedisLike = {
      get: async (key) => data.get(key) ?? null,
      set: async (key: string, value: string, ...args: unknown[]) => {
        calls.push(['set', key, ...args]);
        if (args.includes('NX') && data.has(key)) return null;
        data.set(key, value);
        return 'OK';
      },
      del: async (key) => Number(data.delete(key)),
      eval: async (script, _keys, key, ttl) => {
        calls.push(['eval', key, ttl]);
        expect(script).toBe(INCREMENT_WITH_TTL_SCRIPT);
        const next = Number(data.get(String(key)) ?? 0) + 1;
        data.set(String(key), String(next));
        return next;
      },
    };
    const store = new RedisBotStateStore(redis);
    await store.set('a', '1', 10.2);
    await expect(store.setIfAbsent('a', '2', 5)).resolves.toBe(false);
    await expect(store.setIfAbsent('b', '2', 5)).resolves.toBe(true);
    await expect(store.increment('c', 60)).resolves.toBe(1);
    await expect(store.increment('c', 60)).resolves.toBe(2);
    await expect(store.get('a')).resolves.toBe('1');
    await store.delete('a');
    await expect(store.get('a')).resolves.toBeNull();
    expect(calls).toContainEqual(['set', 'raijin-bot:a', 'EX', 11]);
    expect(calls).toContainEqual(['set', 'raijin-bot:b', 'EX', 5, 'NX']);
    expect(calls).toContainEqual(['eval', 'raijin-bot:c', 60]);
  });
});

describe('bail exclusif (une seule instance active)', () => {
  it('mémoire : pris, prolongé par son détenteur, refusé aux autres, rendu, puis expiré', async () => {
    const time = clock();
    const store = new MemoryBotStateStore(time.now);
    await expect(store.acquireLease('lock:x', 'a', 30)).resolves.toBe(true);
    await expect(store.acquireLease('lock:x', 'b', 30)).resolves.toBe(false);
    time.advance(20_000);
    await expect(store.acquireLease('lock:x', 'a', 30)).resolves.toBe(true);
    time.advance(20_000);
    await expect(store.acquireLease('lock:x', 'b', 30)).resolves.toBe(false);
    await store.releaseLease('lock:x', 'b');
    await expect(store.acquireLease('lock:x', 'b', 30)).resolves.toBe(false);
    await store.releaseLease('lock:x', 'a');
    await expect(store.acquireLease('lock:x', 'b', 30)).resolves.toBe(true);
    time.advance(31_000);
    await expect(store.acquireLease('lock:x', 'a', 30)).resolves.toBe(true);
  });

  it('Redis : scripts atomiques sur la clé préfixée', async () => {
    const calls: unknown[][] = [];
    const redis = {
      get: async () => null,
      set: async () => 'OK',
      del: async () => 1,
      eval: async (script: string, _keys: number, ...args: (string | number)[]) => {
        calls.push([script, ...args]);
        return 1;
      },
    } as unknown as RedisLike;
    const store = new RedisBotStateStore(redis);
    await expect(store.acquireLease('lock:x', 'a', 30)).resolves.toBe(true);
    await store.releaseLease('lock:x', 'a');
    // take : GET + DEL atomique ; une réponse non textuelle vaut « absent ».
    await expect(store.take('link:confirm:x')).resolves.toBeNull();
    expect(calls).toEqual([
      [ACQUIRE_LEASE_SCRIPT, 'raijin-bot:lock:x', 'a', 30],
      [RELEASE_LEASE_SCRIPT, 'raijin-bot:lock:x', 'a'],
      [TAKE_SCRIPT, 'raijin-bot:link:confirm:x'],
    ]);
  });
});

describe('BotState : mises à jour en double et confirmations de liaison', () => {
  const CODE = 'abcdefghijklmnopqrstuvwxyzABCDEF';
  const who = { telegramUserId: '424242', chatId: '424242' };

  it('update_id : SET NX EX 3600 sous update:<id>, renvoi écarté, libre après 1 h', async () => {
    const clock = { now: 0 };
    const store = new MemoryBotStateStore(() => clock.now);
    const state = new BotState(store, () => clock.now);
    expect(await state.claimUpdate(7)).toBe(true);
    expect(await state.claimUpdate(7)).toBe(false);
    expect(await state.claimUpdate(8)).toBe(true);
    expect(await store.get('update:7')).toBe('1');
    clock.now += BOT_UPDATE_DEDUPE_SECONDS * 1000;
    expect(await state.claimUpdate(7)).toBe(true);
  });

  it('releaseUpdate : réservation annulée (Redis et repli mémoire), le renvoi est de nouveau traité', async () => {
    const store = new MemoryBotStateStore();
    const state = new BotState(store);
    expect(await state.claimUpdate(9)).toBe(true);
    await state.releaseUpdate(9);
    expect(await store.get('update:9')).toBeNull();
    expect(await state.claimUpdate(9)).toBe(true);
    const down = new MemoryBotStateStore();
    down.setIfAbsent = async () => {
      throw new Error('ECONNREFUSED');
    };
    down.delete = async () => {
      throw new Error('ECONNREFUSED');
    };
    const fallback = new BotState(down);
    expect(await fallback.claimUpdate(3)).toBe(true);
    await expect(fallback.releaseUpdate(3)).resolves.toBeUndefined();
    expect(await fallback.claimUpdate(3)).toBe(true);
  });

  it('Redis indisponible : repli en mémoire, toujours dédupliqué', async () => {
    const down = new MemoryBotStateStore();
    down.setIfAbsent = async () => {
      throw new Error('ECONNREFUSED');
    };
    const state = new BotState(down);
    expect(await state.claimUpdate(1)).toBe(true);
    expect(await state.claimUpdate(1)).toBe(false);
    for (let id = 2; id <= BOT_UPDATE_MEMORY_IDS + 2; id += 1) await state.claimUpdate(id);
    // Mémoire bornée : le plus ancien est oublié.
    expect(await state.claimUpdate(1)).toBe(true);
  });

  it('confirmation : usage unique, liée à l’utilisateur et au chat, scellée (ni code ni jeton en clair)', async () => {
    const store = new MemoryBotStateStore();
    const state = new BotState(store);
    const nonce = await state.createLinkConfirmation({ code: CODE, ...who });
    expect(nonce).toMatch(LINK_CONFIRM_NONCE_PATTERN);
    const dump = JSON.stringify([...(store as unknown as { entries: Map<string, unknown> }).entries]);
    expect(dump).not.toContain(CODE);
    expect(dump).not.toContain(nonce);
    expect(await state.takeLinkConfirmation(nonce, { telegramUserId: '515151', chatId: '515151' })).toBeNull();
    expect(await state.takeLinkConfirmation(nonce, { telegramUserId: '424242', chatId: '-100123' })).toBeNull();
    expect(await state.takeLinkConfirmation(nonce, who)).toEqual({ code: CODE, ...who });
    expect(await state.takeLinkConfirmation(nonce, who)).toBeNull();
    expect(await state.takeLinkConfirmation('not-a-nonce', who)).toBeNull();
  });

  it('confirmation : 5 min au plus, jamais au-delà de l’expiration du code ; valeur altérée refusée', async () => {
    const clock = { now: 1_000_000 };
    const store = new MemoryBotStateStore(() => clock.now);
    const state = new BotState(store, () => clock.now);
    const short = await state.createLinkConfirmation({ code: CODE, ...who }, clock.now + 60_000);
    const long = await state.createLinkConfirmation({ code: CODE, ...who }, clock.now + 3_600_000);
    clock.now += 61_000;
    expect(await state.takeLinkConfirmation(short, who)).toBeNull();
    clock.now += BOT_LINK_CONFIRM_TTL_SECONDS * 1000;
    expect(await state.takeLinkConfirmation(long, who)).toBeNull();
    const tampered = await state.createLinkConfirmation({ code: CODE, ...who });
    const entries = (store as unknown as { entries: Map<string, { value: string }> }).entries;
    for (const entry of entries.values()) entry.value = `${entry.value.slice(0, -2)}AA`;
    expect(await state.takeLinkConfirmation(tampered, who)).toBeNull();
  });

  it('take : lit et supprime en une fois', async () => {
    const store = new MemoryBotStateStore();
    await store.set('k', 'v', 60);
    expect(await store.take('k')).toBe('v');
    expect(await store.take('k')).toBeNull();
  });
});
