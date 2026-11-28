import {
  FAKE_ALERT_LEASE_MS,
  FakeRaijinApi,
  MemoryTelegramAlertQueue,
  RaijinApiError,
  telegramAlertConsumerFactory,
  type BotStateStore,
} from '@raijin/bot-data-access';
import { t } from '@raijin/bot-i18n';
import { HOSTILE_TOKEN_NAMES, findForbiddenContent, makeBotAlert } from '@raijin/bot-util';
import type { BotAlertDelivery } from '@raijin/shared-contracts';
import type { InlineKeyboardButton } from 'grammy/types';
import { TEST_USER, type FakeApiCall } from '../testing/fake-telegram';
import { createTestBot, type TestBot } from '../testing/test-bot';
import { ALERT_FULL_BATCH_DELAY_MS, ALERT_WORKER_LOCK_KEY, AlertDeliveryWorker, type AlertWorkerOptions } from './alert-worker';
import { BotRuntime } from './bot-runtime';

const USER_ID = String(TEST_USER.id);
const POLL_MS = 10_000;
let seq = 0;

function delivery(overrides: Partial<BotAlertDelivery> = {}): BotAlertDelivery {
  seq += 1;
  return {
    id: `7d1f7f3a-1c2b-4d5e-8f90-${String(seq).padStart(12, '0')}`,
    telegramUserId: USER_ID,
    lang: 'en',
    delayed: false,
    alert: makeBotAlert('lp_removed'),
    ...overrides,
  };
}

interface Harness {
  readonly tb: TestBot;
  readonly api: FakeRaijinApi;
  readonly queue: MemoryTelegramAlertQueue;
  readonly worker: AlertDeliveryWorker;
  advance(ms: number): void;
}

/** Travailleur relié à la file en mémoire, relèves déclenchées à la main par `tick()`. */
function setup(options: Partial<AlertWorkerOptions> & { tb?: TestBot; store?: BotStateStore } = {}): Harness {
  const { tb: givenBot, store, ...workerOptions } = options;
  const tb = givenBot ?? createTestBot();
  const deps = store ? { ...tb.deps, store } : tb.deps;
  const queue = new MemoryTelegramAlertQueue();
  const worker = new AlertDeliveryWorker(
    { deps, telegram: tb.bot.api, queue, consumer: telegramAlertConsumerFactory(queue, null, 'raijin-bot') },
    { pollMs: POLL_MS, instanceId: 'instance-a', ...workerOptions },
  );
  queue.setHandler((item) => worker.deliver(item));
  return { tb, api: tb.api, queue, worker, advance: (ms) => (tb.clock.now += ms) };
}

async function linkUser(api: FakeRaijinApi, plan: 'FREE' | 'PRO' = 'FREE'): Promise<void> {
  api.issueLinkCode('code-1', { plan, trialActive: false });
  await api.link({ telegramUserId: USER_ID, code: 'code-1' });
}

function buttons(call: FakeApiCall | undefined): InlineKeyboardButton[] {
  const markup = call?.payload['reply_markup'] as { inline_keyboard: InlineKeyboardButton[][] } | undefined;
  return markup?.inline_keyboard.flat() ?? [];
}

describe('AlertDeliveryWorker', () => {
  it('Gratuit : rien avant 10 min, puis message avec mention « Pro plus tôt », Full analysis et bouton Pro', async () => {
    const h = setup();
    const item = delivery({ delayed: true, lang: 'fr' });
    h.api.enqueueDelivery(item, h.tb.clock.now + 600_000);

    await expect(h.worker.tick()).resolves.toBe(POLL_MS);
    expect(h.tb.telegram.sent('sendMessage')).toHaveLength(0);

    h.advance(600_000);
    await h.worker.tick();
    const [sent] = h.tb.telegram.sent('sendMessage');
    expect(sent?.payload).toMatchObject({ chat_id: USER_ID, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    const text = String(sent?.payload['text']);
    expect(text).toContain(t('fr', 'alert.delayed_notice'));
    expect(text).toContain(t('fr', 'caption.disclaimer'));
    expect(findForbiddenContent(text)).toEqual({ emojis: [], words: [] });

    const keys = buttons(sent);
    expect(keys).toHaveLength(2);
    expect(keys.every((key) => 'url' in key)).toBe(true);
    const [full, pro] = keys as { text: string; url: string }[];
    expect(full?.url).toBe(`https://app.raijin.test/t/${item.alert.mint}?utm_source=telegram&utm_medium=bot&utm_campaign=private`);
    expect(pro?.url).toBe('https://api.raijin.test/api/v1/go/pro?c=private');
    for (const key of keys) expect(findForbiddenContent(key.text)).toEqual({ emojis: [], words: [] });

    expect(h.api.alertResults).toEqual([{ id: item.id, result: { status: 'sent' } }]);
    expect(h.api.openDeliveries()).toBe(0);
    expect(h.worker.stats).toMatchObject({ claimed: 1, sent: 1 });
  });

  it('Pro : envoi immédiat, sans mention de délai ni bouton Pro', async () => {
    const h = setup();
    h.api.enqueueDelivery(delivery({ delayed: false }));
    await h.worker.tick();
    const [sent] = h.tb.telegram.sent('sendMessage');
    expect(String(sent?.payload['text'])).not.toContain(t('en', 'alert.delayed_notice'));
    expect(buttons(sent).map((key) => key.text)).toEqual([t('en', 'button.full_analysis')]);
  });

  it.each(Object.entries(HOSTILE_TOKEN_NAMES))('nom de token malveillant (%s) : échappé, aucun lien ni balise injectés', async (_name, hostile) => {
    const h = setup();
    const alert = makeBotAlert('verdict_degraded');
    h.api.enqueueDelivery(delivery({ alert: { ...alert, token: alert.token ? { ...alert.token, name: hostile, symbol: hostile } : null } }));
    await h.worker.tick();
    const text = String(h.tb.telegram.sent('sendMessage')[0]?.payload['text']);
    // Seules les balises de Raijin subsistent (gras du titre, adresse en <code>, avertissement en italique).
    const tags = [...text.matchAll(/<\/?([a-z-]+)[^>]*>/gi)].map((match) => match[0]);
    expect(tags).toEqual(['<b>', '</b>', '<code>', '</code>', '<i>', '</i>']);
    expect(text.length).toBeLessThanOrEqual(4096);
    expect(buttons(h.tb.telegram.sent('sendMessage')[0]).every((key) => 'url' in key && !key.url.includes('evil'))).toBe(true);
  });

  it('429 : résultat retry avec retry_after, puis succès à la relève suivante', async () => {
    const h = setup();
    const item = delivery();
    h.api.enqueueDelivery(item);
    h.tb.telegram.failNext('sendMessage', { error_code: 429, description: 'Too Many Requests: retry after 30', parameters: { retry_after: 30 } });
    await h.worker.tick();
    expect(h.api.alertResults).toEqual([{ id: item.id, result: { status: 'retry', retryAfterSeconds: 30 } }]);

    await h.worker.tick();
    expect(h.tb.telegram.sent('sendMessage')).toHaveLength(1);

    h.advance(30_000);
    await h.worker.tick();
    expect(h.tb.telegram.sent('sendMessage')).toHaveLength(2);
    expect(h.api.alertResults.at(-1)).toEqual({ id: item.id, result: { status: 'sent' } });
    expect(h.worker.stats).toMatchObject({ retry: 1, sent: 1 });
  });

  it('403 : blocked, l’API coupe les alertes du compte', async () => {
    const h = setup();
    await linkUser(h.api);
    expect(h.api.accounts.get(USER_ID)?.alertsEnabled).toBe(true);
    const item = delivery();
    h.api.enqueueDelivery(item);
    h.tb.telegram.failNext('sendMessage', { error_code: 403, description: 'Forbidden: bot was blocked by the user' });
    await h.worker.tick();
    expect(h.api.alertResults).toEqual([{ id: item.id, result: { status: 'blocked' } }]);
    expect(h.api.accounts.get(USER_ID)?.alertsEnabled).toBe(false);
    expect(h.api.openDeliveries()).toBe(0);
  });

  it('400 : failed sans nouvel essai ; retry répétés : failed après 5 tentatives', async () => {
    const h = setup();
    const bad = delivery();
    h.api.enqueueDelivery(bad);
    h.tb.telegram.failNext('sendMessage', { error_code: 400, description: 'Bad Request: chat not found' });
    await h.worker.tick();
    expect(h.api.alertResults).toEqual([{ id: bad.id, result: { status: 'failed' } }]);

    const flaky = delivery();
    h.api.enqueueDelivery(flaky);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      h.tb.telegram.failNext('sendMessage', { error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 60 } });
      await h.worker.tick();
      h.advance(60_000);
    }
    const statuses = h.api.alertResults.filter((entry) => entry.id === flaky.id).map((entry) => entry.result.status);
    expect(statuses).toEqual(['retry', 'retry', 'retry', 'retry', 'failed']);
    expect(h.api.openDeliveries()).toBe(0);
  });

  it('rapport perdu (API en panne) : rendu à la relève suivante, jamais renvoyé', async () => {
    const h = setup();
    const item = delivery();
    h.api.enqueueDelivery(item);
    h.api.failNext('reportAlertResult', new RaijinApiError(0, 'NETWORK_ERROR'));
    await h.worker.tick();
    expect(h.worker.pendingReportCount).toBe(1);
    expect(h.api.openDeliveries()).toBe(1);

    await h.worker.tick();
    expect(h.worker.pendingReportCount).toBe(0);
    expect(h.api.alertResults.at(-1)).toEqual({ id: item.id, result: { status: 'sent' } });
    expect(h.tb.telegram.sent('sendMessage')).toHaveLength(1);
  });

  it('bail expiré après redémarrage : livraison réclamée de nouveau, marquée envoyée sans second message', async () => {
    const first = setup();
    const item = delivery();
    first.api.enqueueDelivery(item);
    first.api.failNext('reportAlertResult', new RaijinApiError(503, 'NETWORK_ERROR'));
    await first.worker.tick();
    expect(first.tb.telegram.sent('sendMessage')).toHaveLength(1);

    // Redémarrage : la mémoire des rapports en attente est perdue, l'état Redis (marqueur) reste.
    await first.tb.store.releaseLease(ALERT_WORKER_LOCK_KEY, 'instance-a');
    const second = setup({ tb: first.tb, instanceId: 'instance-b' });
    await second.worker.tick();
    expect(first.api.alertResults).toHaveLength(0);

    first.advance(FAKE_ALERT_LEASE_MS);
    await second.worker.tick();
    expect(first.tb.telegram.sent('sendMessage')).toHaveLength(1);
    expect(first.api.alertResults.at(-1)).toEqual({ id: item.id, result: { status: 'sent' } });
    expect(second.worker.stats.duplicates).toBe(1);
    expect(first.api.openDeliveries()).toBe(0);
  });

  it('API indisponible : repli exponentiel borné, aucune exception, reprise quand elle revient', async () => {
    const h = setup({ maxBackoffMs: 30_000 });
    for (let i = 0; i < 4; i += 1) h.api.failNext('claimAlertDeliveries', new RaijinApiError(0, 'NETWORK_ERROR'));
    const delays: number[] = [];
    for (let i = 0; i < 4; i += 1) delays.push(await h.worker.tick());
    expect(delays).toEqual([10_000, 20_000, 30_000, 30_000]);
    expect(h.worker.stats.claimErrors).toBe(4);

    h.api.enqueueDelivery(delivery());
    await expect(h.worker.tick()).resolves.toBe(POLL_MS);
    expect(h.tb.telegram.sent('sendMessage')).toHaveLength(1);
    expect(h.tb.logs.filter((line) => line.includes('API indisponible'))).toHaveLength(1);
  });

  it('API qui limite (429 + Retry-After) : attente respectée', async () => {
    const h = setup();
    h.api.failNext('claimAlertDeliveries', new RaijinApiError(429, 'RATE_LIMITED', 90));
    await expect(h.worker.tick()).resolves.toBe(90_000);
  });

  it('lot complet : relève rapprochée, sans dépasser la taille du lot', async () => {
    const h = setup({ batchSize: 3 });
    for (let i = 0; i < 5; i += 1) h.api.enqueueDelivery(delivery());
    await expect(h.worker.tick()).resolves.toBe(ALERT_FULL_BATCH_DELAY_MS);
    expect(h.api.calls.find((call) => call.method === 'claimAlertDeliveries')?.args).toEqual([{ limit: 3 }]);
    await expect(h.worker.tick()).resolves.toBe(POLL_MS);
    expect(h.tb.telegram.sent('sendMessage')).toHaveLength(5);
  });

  it('une seule instance active : la seconde attend, puis prend le relais quand le bail est rendu', async () => {
    const a = setup({ instanceId: 'instance-a' });
    const b = setup({ tb: a.tb, instanceId: 'instance-b' });
    await a.worker.tick();
    await b.worker.tick();
    expect(a.api.calls.filter((call) => call.method === 'claimAlertDeliveries')).toHaveLength(1);

    a.worker.start();
    await a.worker.stop();
    const before = a.api.calls.filter((call) => call.method === 'claimAlertDeliveries').length;
    await b.worker.tick();
    expect(a.api.calls.filter((call) => call.method === 'claimAlertDeliveries')).toHaveLength(before + 1);
  });

  it('Redis indisponible : aucune relève (jamais deux instances actives)', async () => {
    const tb = createTestBot();
    const broken: BotStateStore = {
      get: (key) => tb.store.get(key),
      set: (key, value, ttl) => tb.store.set(key, value, ttl),
      setIfAbsent: (key, value, ttl) => tb.store.setIfAbsent(key, value, ttl),
      increment: (key, ttl) => tb.store.increment(key, ttl),
      delete: (key) => tb.store.delete(key),
      take: (key) => tb.store.take(key),
      releaseLease: async () => undefined,
      acquireLease: async () => {
        throw new Error('ECONNREFUSED');
      },
    };
    const h = setup({ tb, store: broken });
    h.api.enqueueDelivery(delivery());
    await expect(h.worker.tick()).resolves.toBe(POLL_MS);
    expect(h.api.calls.filter((call) => call.method === 'claimAlertDeliveries')).toHaveLength(0);
  });

  it('journaux : compteurs et types seulement, ni identifiant, ni livraison, ni mint', async () => {
    const h = setup();
    const item = delivery({ delayed: true });
    h.api.enqueueDelivery(item);
    h.api.failNext('reportAlertResult', new RaijinApiError(0, 'NETWORK_ERROR'));
    await h.worker.tick();
    await h.worker.tick();
    const logs = h.tb.logs.join('\n');
    expect(logs).toContain('alerte type=lp_removed plan=free résultat=sent');
    for (const secret of [USER_ID, item.id, item.alert.mint, 'Bonk Test']) expect(logs).not.toContain(secret);
  });

  it('start/stop : première relève immédiate, arrêt propre pendant l’attente, bail rendu', async () => {
    const h = setup({ pollMs: 60_000 });
    h.api.enqueueDelivery(delivery());
    h.worker.start();
    expect(h.worker.isRunning).toBe(true);
    for (let i = 0; i < 100 && h.tb.telegram.sent('sendMessage').length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(h.tb.telegram.sent('sendMessage')).toHaveLength(1);

    const started = Date.now();
    await h.worker.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(h.worker.isRunning).toBe(false);
    await expect(h.tb.store.get(ALERT_WORKER_LOCK_KEY)).resolves.toBeNull();

    // Consommateur détaché : une livraison mise en file après l'arrêt n'est plus envoyée.
    await h.queue.enqueue(delivery());
    expect(h.tb.telegram.sent('sendMessage')).toHaveLength(1);
  });

  it('BotRuntime : démarre le travailleur quand le bot est prêt, l’arrête avant la fermeture', async () => {
    const h = setup({ pollMs: 60_000 });
    const runtime = new BotRuntime(h.tb.bot, h.tb.deps.config, h.tb.deps.logger, {}, h.worker);
    await runtime.start();
    expect(runtime.status).toBe('ready');
    expect(h.worker.isRunning).toBe(true);
    await runtime.beforeApplicationShutdown();
    expect(h.worker.isRunning).toBe(false);
    await runtime.onApplicationShutdown();
    expect(runtime.status).toBe('stopped');
  });
});
