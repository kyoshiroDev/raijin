import { BOT_FIXTURE_MINTS } from '@raijin/bot-util';
import { BotState } from './bot-state';
import {
  ACQUIRE_LEASE_SCRIPT,
  INCREMENT_WITH_TTL_SCRIPT,
  MemoryBotStateStore,
  RELEASE_LEASE_SCRIPT,
  RedisBotStateStore,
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
    expect(calls).toEqual([
      [ACQUIRE_LEASE_SCRIPT, 'raijin-bot:lock:x', 'a', 30],
      [RELEASE_LEASE_SCRIPT, 'raijin-bot:lock:x', 'a'],
    ]);
  });
});
