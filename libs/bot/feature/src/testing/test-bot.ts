import {
  BotState,
  FakeRaijinApi,
  MemoryBotStateStore,
  TELEGRAM_FAKE_BOT_TOKEN,
  TelegramSender,
  loadBotConfig,
  type BotConfig,
  type RateLimiter,
} from '@raijin/bot-data-access';
import type { Bot } from 'grammy';
import { type BotDeps, type BotLogger, type RaijinContext } from '../lib/bot-deps';
import { createRaijinBot } from '../lib/create-bot';
import { FAKE_BOT_INFO, FakeTelegram } from './fake-telegram';

/** Secret de webhook de test (format accepté par la config, sans valeur réelle). */
export const TEST_WEBHOOK_SECRET = 'test-webhook-secret-0123456789abcdef-raijin';

/** Configuration de test : webhook, faux token, aucun secret réel, aucun Redis. */
export function testBotConfig(overrides: Readonly<Record<string, string>> = {}): BotConfig {
  return loadBotConfig({
    NODE_ENV: 'test',
    BOT_TRANSPORT: 'webhook',
    TELEGRAM_BOT_TOKEN: TELEGRAM_FAKE_BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    BOT_WEBHOOK_URL: 'https://api.raijin.test/telegram/webhook',
    TELEGRAM_BOT_USERNAME: FAKE_BOT_INFO.username ?? 'RaijinShieldBot',
    APP_URL: 'https://app.raijin.test',
    API_URL: 'https://api.raijin.test',
    LANDING_URL: 'https://raijin.test',
    ...overrides,
  });
}

/** Limiteur sans attente : les limites sont testées dans `bot-data-access`. */
export const NO_WAIT_LIMITER: RateLimiter = { reserve: async () => 0, blockUntil: async () => undefined };

export interface TestBot {
  readonly bot: Bot<RaijinContext>;
  readonly telegram: FakeTelegram;
  readonly api: FakeRaijinApi;
  readonly state: BotState;
  readonly store: MemoryBotStateStore;
  readonly deps: BotDeps;
  readonly clock: { now: number };
  readonly logs: string[];
}

export interface TestBotOptions {
  readonly api?: FakeRaijinApi;
  readonly progressDelayMs?: number;
  readonly config?: BotConfig;
  readonly limiter?: RateLimiter;
}

/** Bot complet contre un faux Telegram et un faux `RaijinApi`, horloge pilotée par le test. */
export function createTestBot(options: TestBotOptions = {}): TestBot {
  const clock = { now: Date.parse('2026-11-26T10:00:00.000Z') };
  const now = () => clock.now;
  const telegram = new FakeTelegram();
  const api = options.api ?? new FakeRaijinApi(now);
  const store = new MemoryBotStateStore(now);
  const state = new BotState(store, now);
  const logs: string[] = [];
  const logger: BotLogger = {
    log: (message) => logs.push(`log ${message}`),
    warn: (message) => logs.push(`warn ${message}`),
    error: (message) => logs.push(`error ${message}`),
  };
  const deps: BotDeps = {
    config: options.config ?? testBotConfig(),
    api,
    state,
    store,
    sender: new TelegramSender(options.limiter ?? NO_WAIT_LIMITER, { now, sleep: async () => undefined }),
    logger,
    now,
    progressDelayMs: options.progressDelayMs ?? 60_000,
  };
  const bot = createRaijinBot(deps, { botInfo: FAKE_BOT_INFO, transformers: [telegram.transformer] });
  return { bot, telegram, api, state, store, deps, clock, logs };
}
