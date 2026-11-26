import { TEST_WEBHOOK_SECRET, createTestBot, testBotConfig } from '../testing/test-bot';
import { textUpdate } from '../testing/fake-telegram';
import { BotRuntime } from './bot-runtime';
import { createRaijinBot } from './create-bot';
import { SILENT_BOT_LOGGER } from './bot-deps';

describe('BotRuntime', () => {
  it('webhook : getMe, profil, setWebhook avec secret_token et allowed_updates restreints', async () => {
    const tb = createTestBot();
    const runtime = new BotRuntime(tb.bot, tb.deps.config, SILENT_BOT_LOGGER);
    expect(runtime.acceptWebhookUpdate(textUpdate('/help'))).toBe('busy');
    await runtime.start();
    expect(runtime.status).toBe('ready');
    const [webhook] = tb.telegram.sent('setWebhook');
    expect(webhook?.payload).toMatchObject({
      url: 'https://api.raijin.test/telegram/webhook',
      secret_token: TEST_WEBHOOK_SECRET,
      allowed_updates: ['message', 'callback_query', 'my_chat_member'],
    });
    expect(tb.telegram.sent('setMyCommands')).toHaveLength(4);
    expect(runtime.acceptWebhookUpdate(textUpdate('/help'))).toBe('accepted');
    await runtime.onApplicationShutdown();
    expect(tb.telegram.sent('sendMessage')).toHaveLength(1);
    expect(runtime.status).toBe('stopped');
  });

  it('setWebhook refusé : statut failed', async () => {
    const tb = createTestBot();
    tb.telegram.failNext('setWebhook', { error_code: 400, description: 'Bad Request: bad webhook' });
    const runtime = new BotRuntime(tb.bot, tb.deps.config, SILENT_BOT_LOGGER);
    await runtime.start();
    expect(runtime.status).toBe('failed');
  });

  it('polling (dev) et fake : getUpdates en boucle, arrêt propre', async () => {
    const tb = createTestBot({ config: testBotConfig({ BOT_TRANSPORT: 'polling' }) });
    const runtime = new BotRuntime(tb.bot, tb.deps.config, SILENT_BOT_LOGGER);
    await runtime.start();
    expect(runtime.status).toBe('ready');
    expect(runtime.acceptWebhookUpdate(textUpdate('/help'))).toBe('busy');
    await runtime.onApplicationShutdown();
    expect(tb.telegram.sent('deleteWebhook').length).toBeGreaterThanOrEqual(1);
    expect(tb.telegram.sent('getUpdates').length).toBeGreaterThanOrEqual(1);
    expect(tb.telegram.sent('setWebhook')).toHaveLength(0);
  });

  it('Telegram injoignable au démarrage : nouvel essai de getMe', async () => {
    const tb = createTestBot();
    const bot = createRaijinBot(tb.deps, { transformers: [tb.telegram.transformer] });
    tb.telegram.failNext('getMe', { error_code: 502, description: 'Bad Gateway' });
    const runtime = new BotRuntime(bot, tb.deps.config, SILENT_BOT_LOGGER, { retryDelayMs: 1 });
    await runtime.start();
    expect(tb.telegram.sent('getMe')).toHaveLength(2);
    expect(runtime.status).toBe('ready');
  });
});
