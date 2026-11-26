import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { FakeRaijinApi, SecretValue } from '@raijin/bot-data-access';
import {
  BotRuntime,
  FAKE_BOT_INFO,
  FakeTelegram,
  SILENT_BOT_LOGGER,
  TEST_GROUP,
  TEST_WEBHOOK_SECRET,
  memberUpdate,
  testBotConfig,
  textUpdate,
  type BotFeatureOptions,
} from '@raijin/bot-feature';
import { BOT_FIXTURE_MINTS, HOSTILE_TOKEN_NAMES, makeBotAnalysis } from '@raijin/bot-util';
import request from 'supertest';
import { AppModule } from './app.module';
import { configureBotHttp } from './http';
import { TELEGRAM_SECRET_HEADER, webhookSecretMatches } from './webhook-secret';

const MINT = BOT_FIXTURE_MINTS.danger;

interface Harness {
  readonly app: NestExpressApplication;
  readonly telegram: FakeTelegram;
  readonly api: FakeRaijinApi;
  readonly runtime: BotRuntime;
}

async function boot(overrides: Readonly<Record<string, string>> = {}): Promise<Harness> {
  const telegram = new FakeTelegram();
  const api = new FakeRaijinApi();
  const config = testBotConfig(overrides);
  const options: BotFeatureOptions = {
    config,
    raijinApi: api,
    telegram: { botInfo: FAKE_BOT_INFO, transformers: [telegram.transformer] },
    logger: SILENT_BOT_LOGGER,
  };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(options)] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: false });
  configureBotHttp(app, config);
  await app.init();
  const runtime = app.get(BotRuntime);
  await runtime.start();
  return { app, telegram, api, runtime };
}

/**
 * Attend que la file du webhook ait tout traité (la réponse HTTP part avant l'analyse). Le vrai
 * limiteur d'envoi est en place : en groupe, deux messages sont espacés de 3 s (20 par minute).
 */
async function settle(runtime: BotRuntime): Promise<void> {
  for (let attempt = 0; attempt < 800 && runtime.dispatcher.size > 0; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 10));
}

describe('apps/bot (webhook)', () => {
  let harness: Harness;

  beforeEach(async () => {
    harness = await boot();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  const post = (body: unknown, secret: string | null = TEST_WEBHOOK_SECRET) => {
    const call = request(harness.app.getHttpServer()).post('/telegram/webhook').set('Content-Type', 'application/json');
    return (secret === null ? call : call.set(TELEGRAM_SECRET_HEADER, secret)).send(JSON.stringify(body));
  };

  it('démarrage : setWebhook avec le secret, santé ok', async () => {
    expect(harness.telegram.sent('setWebhook')[0]?.payload['secret_token']).toBe(TEST_WEBHOOK_SECRET);
    const health = await request(harness.app.getHttpServer()).get('/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok', bot: 'ready', transport: 'webhook' });
  });

  it('sans en-tête secret, ou faux : 401, rien n’est traité', async () => {
    const update = textUpdate(`/scan ${MINT}`);
    expect((await post(update, null)).status).toBe(401);
    expect((await post(update, `${TEST_WEBHOOK_SECRET}x`)).status).toBe(401);
    expect((await post(update, 'short')).status).toBe(401);
    await settle(harness.runtime);
    expect(harness.api.calls).toHaveLength(0);
    expect(harness.telegram.outbox()).toHaveLength(0);
  });

  it('corps trop gros refusé (413) ; corps invalide (400) ; GET refusé', async () => {
    const huge = { update_id: 1, message: { text: 'x'.repeat(70 * 1024) } };
    expect((await post(huge)).status).toBe(413);
    expect((await post({ hello: 'world' })).status).toBe(400);
    expect((await post([1, 2])).status).toBe(400);
    expect((await request(harness.app.getHttpServer()).get('/telegram/webhook').set(TELEGRAM_SECRET_HEADER, TEST_WEBHOOK_SECRET)).status).toBe(405);
  });

  it('mise à jour privée : réponse immédiate, puis photo + légende + 3 boutons', async () => {
    const response = await post(textUpdate(`/scan ${MINT}`));
    expect(response.status).toBe(200);
    await settle(harness.runtime);
    const [photo] = harness.telegram.sent('sendPhoto');
    expect(String(photo?.payload['caption'])).toContain('Risk analysis, not investment advice.');
    expect((photo?.payload['reply_markup'] as { inline_keyboard: unknown[][] }).inline_keyboard.flat()).toHaveLength(3);
  });

  it('renvoi d’une même mise à jour par Telegram : traitée une seule fois', async () => {
    const update = textUpdate('/help');
    expect((await post(update)).status).toBe(200);
    expect((await post(update)).status).toBe(200);
    await settle(harness.runtime);
    expect(harness.telegram.sent('sendMessage')).toHaveLength(1);
  });

  it('groupe : ajout, puis nom de token hostile échappé de bout en bout (limiteur de groupe réel)', async () => {
    harness.api.setAnalysis(MINT, makeBotAnalysis({ mint: MINT, verdict: 'danger', name: HOSTILE_TOKEN_NAMES.link, symbol: HOSTILE_TOKEN_NAMES.bold }));
    await post(memberUpdate(TEST_GROUP, 'left', 'member'));
    await post(textUpdate(`@RaijinShieldBot ${MINT}`, { chat: TEST_GROUP }));
    await settle(harness.runtime);
    const caption = String(harness.telegram.sent('sendPhoto')[0]?.payload['caption']);
    expect(caption.split('\n')[0]).toBe('<b>⛔ DANGER</b>');
    expect(caption).not.toMatch(/<a\s|<\/b><b>SAFE/);
    expect(caption).toContain('&lt;a href=&quot;');
    expect(harness.api.events.map((event) => event.type)).toEqual(['bot_group_added']);
  }, 15_000);
});

describe('apps/bot (polling)', () => {
  it('la route du webhook n’existe pas hors mode webhook', async () => {
    const harness = await boot({ BOT_TRANSPORT: 'polling' });
    const response = await request(harness.app.getHttpServer())
      .post('/telegram/webhook')
      .set(TELEGRAM_SECRET_HEADER, TEST_WEBHOOK_SECRET)
      .send({ update_id: 1 });
    expect(response.status).toBe(404);
    expect((await request(harness.app.getHttpServer()).get('/health')).body).toMatchObject({ bot: 'ready', transport: 'polling' });
    await harness.app.close();
  });
});

describe('webhookSecretMatches', () => {
  const secret = new SecretValue(TEST_WEBHOOK_SECRET);
  it('égalité exacte seulement', () => {
    expect(webhookSecretMatches(secret, TEST_WEBHOOK_SECRET)).toBe(true);
    for (const value of [undefined, '', TEST_WEBHOOK_SECRET.toUpperCase(), [TEST_WEBHOOK_SECRET], 'x'.repeat(300)]) {
      expect(webhookSecretMatches(secret, value)).toBe(false);
    }
  });
});
