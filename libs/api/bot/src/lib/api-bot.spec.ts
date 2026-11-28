import { HttpStatus, Injectable, type CanActivate, type ExecutionContext, type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { JobRegistry, JobRunService, WatchesService } from '@raijin/api-alerts';
import { AnalysisClock, AnalysisService } from '@raijin/api-analysis';
import { AuditService, AuthGuard } from '@raijin/api-auth';
import { ApiCoreModule, ApiException, CsrfService, setupApp, sha256, testConfig } from '@raijin/api-core';
import { PrismaService } from '@raijin/api-prisma';
import {
  ANALYSIS_ERROR_MESSAGES,
  BOT_LINK_CODE_LENGTH,
  botAccountSchema,
  botLinkPreviewResponseSchema,
  botLinkResponseSchema,
  botAlertClaimResponseSchema,
  botChatSchema,
  quotaInfoSchema,
  telegramLinkCodeResponseSchema,
  telegramLinkStatusSchema,
  type AnalysisResult,
  type QuotaInfo,
} from '@raijin/shared-contracts';
import request from 'supertest';
import { MemoryBotDb } from '../testing/memory-bot-db';
import { BotAccountsService } from './accounts/bot-accounts.service';
import { BotChatsService } from './chats/bot-chats.service';
import { BotAlertDeliveriesService } from './deliveries/bot-alert-deliveries.service';
import { BotEventsService } from './events/bot-events.service';
import { BOT_AUTH_FAILURES_PER_MINUTE, BotServiceGuard, botThrottleSubject } from './http/bot-service.guard';
import { GoProController, proRedirectUrl } from './http/go-pro.controller';
import { InternalBotController } from './http/internal-bot.controller';
import { TelegramLinkController } from './http/telegram-link.controller';
import { TELEGRAM_ACCOUNT_PURGE_JOB, TelegramAccountPurgeService } from './jobs/telegram-account-purge.service';
import { TELEGRAM_LINK_PURGE_JOB, TelegramLinkPurgeService } from './jobs/telegram-link-purge.service';
import { TelegramLinkService } from './link/telegram-link.service';
import { BotScansService, scanOutcomeOf } from './scans/bot-scans.service';

const NOW = new Date('2026-11-26T12:00:00.000Z');
const TOKEN = 't'.repeat(64);
const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const USER_ID = '0195a0c4-0000-7000-8000-000000000001';
const OTHER_ID = '0195a0c4-0000-7000-8000-000000000002';
const TG = '123456789';
const AUTH = { Authorization: `Bearer ${TOKEN}` };

/** Session simulée : en-tête `x-test-user` (les vraies gardes sont testées dans `api-auth`). */
@Injectable()
class HeaderAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ headers: Record<string, string>; auth?: unknown }>();
    const userId = req.headers['x-test-user'];
    if (!userId) throw new ApiException('UNAUTHORIZED', HttpStatus.UNAUTHORIZED);
    req.auth = { userId, sessionId: 's', role: 'USER', accessTokenExpiresAt: new Date(NOW.getTime() + 3_600_000) };
    return true;
  }
}

function analysis(): AnalysisResult {
  return {
    mint: MINT,
    token: { name: 'Jeton', symbol: 'JTN', decimals: 6 },
    verdict: 'warn',
    explanation: 'Prudence.',
    checks: [],
    engineVersion: '1.0.0',
    analyzedAt: NOW.toISOString(),
    cached: false,
    degraded: false,
  } as unknown as AnalysisResult;
}

function quota(subject: 'user' | 'telegram', limit: number | null): QuotaInfo {
  return { kind: 'analysis', subject, plan: subject === 'user' ? 'FREE' : null, limit, used: 1, remaining: limit === null ? null : limit - 1, resetsAt: '2026-11-27T00:00:00.000Z' };
}

async function createApp(env: Record<string, string> = { BOT_SERVICE_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: 'RaijinShieldBot' }) {
  const config = testConfig({ LANDING_URL: 'https://raijinshield.com', ...env });
  const db = new MemoryBotDb();
  const analyses = {
    analyze: jest.fn(async (_input: string, actor: { kind: string }) => ({
      response: { analysis: analysis(), quota: actor.kind === 'user' ? quota('user', 5) : quota('telegram', 5) },
      durationMs: 1,
    })),
  };
  const watches = {
    list: jest.fn(async () => ({ items: [], limits: {}, activeCount: 0, pausedCount: 0 })),
    create: jest.fn(async () => ({ watch: { id: 'w1', mint: MINT }, created: true })),
    remove: jest.fn(async () => undefined),
  };
  const audit = { record: jest.fn(async (action: string, userId: string | null, _client: unknown, metadata?: unknown) => void db.audits.push({ action, userId, metadata })) };
  const runs = { track: jest.fn(async (_job: string, task: () => Promise<unknown>) => task()) };
  const moduleRef = await Test.createTestingModule({
    imports: [ApiCoreModule.forRoot(config)],
    controllers: [InternalBotController, TelegramLinkController, GoProController],
    providers: [
      { provide: PrismaService, useValue: db },
      { provide: AnalysisClock, useValue: { now: () => NOW } },
      { provide: AnalysisService, useValue: analyses },
      { provide: WatchesService, useValue: watches },
      { provide: AuditService, useValue: audit },
      { provide: JobRunService, useValue: runs },
      JobRegistry,
      BotServiceGuard,
      BotEventsService,
      BotAccountsService,
      BotScansService,
      BotChatsService,
      TelegramLinkService,
      TelegramLinkPurgeService,
      TelegramAccountPurgeService,
      BotAlertDeliveriesService,
    ],
  })
    .overrideGuard(AuthGuard)
    .useClass(HeaderAuthGuard)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: false });
  setupApp(app, config);
  await app.init();
  return { app, db, analyses, watches, registry: moduleRef.get(JobRegistry), purge: moduleRef.get(TelegramLinkPurgeService) };
}

const http = (app: INestApplication) => request(app.getHttpServer());
const botLinkCode = (link: { deepLink: string }) => new URL(link.deepLink).searchParams.get('start')?.slice('link_'.length) ?? '';
const internal = (path: string) => `/api/v1/internal/bot/${path}`;

describe('BotServiceGuard (routes internes)', () => {
  let app: INestApplication;
  afterEach(async () => app?.close());

  it('sans BOT_SERVICE_TOKEN : 404 NOT_FOUND, même avec un jeton', async () => {
    ({ app } = await createApp({ TELEGRAM_BOT_USERNAME: 'RaijinShieldBot' }));
    const res = await http(app).put(internal(`accounts/${TG}`)).set(AUTH).send({});
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ code: 'NOT_FOUND', message: expect.any(String) });
  });

  it('jeton absent, faux, mal formé ou d’une autre longueur : 401 UNAUTHORIZED, sans stack', async () => {
    ({ app } = await createApp());
    for (const header of [undefined, `Bearer ${'x'.repeat(64)}`, `Bearer ${TOKEN}x`, `Basic ${TOKEN}`, TOKEN, 'Bearer ']) {
      const req = http(app).put(internal(`accounts/${TG}`)).send({});
      const res = await (header === undefined ? req : req.set('Authorization', header));
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ code: 'UNAUTHORIZED', message: expect.any(String) });
    }
  });

  it('en-tête de proxy (X-Forwarded-For, X-Forwarded-Host, Forwarded) : 403 FORBIDDEN, même avec le bon jeton', async () => {
    ({ app } = await createApp());
    for (const [name, value] of [['X-Forwarded-For', '203.0.113.7'], ['X-Forwarded-Host', 'api.raijinshield.com'], ['Forwarded', 'for=203.0.113.7']]) {
      const res = await http(app).put(internal(`accounts/${TG}`)).set(AUTH).set(name as string, value as string).send({});
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FORBIDDEN');
    }
  });

  it('bon jeton : accepté sans Origin ni CSRF ; rafale d’échecs : 429 RATE_LIMITED', async () => {
    ({ app } = await createApp());
    expect((await http(app).put(internal(`accounts/${TG}`)).set(AUTH).send({ languageCode: 'fr-FR' })).status).toBe(200);
    let last = 0;
    for (let i = 0; i <= BOT_AUTH_FAILURES_PER_MINUTE; i += 1) last = (await http(app).put(internal(`accounts/${TG}`)).set('Authorization', 'Bearer faux').send({})).status;
    expect(last).toBe(429);
  });

  it('limite par utilisateur Telegram (BOT_RATE_LIMIT_PER_SUBJECT_PER_MINUTE), indépendante de l’IP', async () => {
    ({ app } = await createApp({ BOT_SERVICE_TOKEN: TOKEN, BOT_RATE_LIMIT_PER_SUBJECT_PER_MINUTE: '2' }));
    const call = (id: string) => http(app).put(internal(`accounts/${id}`)).set(AUTH).send({});
    expect((await call(TG)).status).toBe(200);
    expect((await call(TG)).status).toBe(200);
    expect((await call(TG)).status).toBe(429);
    expect((await call('42')).status).toBe(200);
  });

  it('sujet de limitation : paramètre, puis corps, puis chat, sinon le service (valeurs validées)', () => {
    expect(botThrottleSubject({ params: { telegramUserId: '7' }, body: {} } as never)).toBe('u:7');
    expect(botThrottleSubject({ params: {}, body: { telegramUserId: '8' } } as never)).toBe('u:8');
    expect(botThrottleSubject({ params: { chatId: '-100123' }, body: {} } as never)).toBe('c:-100123');
    expect(botThrottleSubject({ params: { telegramUserId: 'x:y' }, body: null } as never)).toBe('service');
  });
});

describe('comptes, liaison et suivis (routes internes)', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  beforeEach(async () => {
    ctx = await createApp();
    ctx.db.addUser({ id: USER_ID });
    ctx.db.addUser({ id: OTHER_ID });
  });
  afterEach(async () => ctx.app.close());

  async function issue(userId: string): Promise<string> {
    const res = await http(ctx.app).post('/api/v1/telegram/link-code').set('x-test-user', userId).set('Origin', 'http://localhost:4200').set('X-CSRF-Token', 'x');
    // CSRF global : sans cookie, refusé ; le service est donc appelé directement pour obtenir un code en clair.
    expect(res.status).toBe(403);
    const service = ctx.app.get(TelegramLinkService);
    const link = await service.issueCode(userId, null);
    return new URL(link.deepLink).searchParams.get('start')?.slice('link_'.length) ?? '';
  }

  it('PUT accounts : création (langue déduite, parrainage), puis rafraîchissement sans changer la langue', async () => {
    const res = await http(ctx.app).put(internal(`accounts/${TG}`)).set(AUTH).send({ languageCode: 'fr-CA', refCode: 'promo_2026' });
    expect(botAccountSchema.parse(res.body)).toEqual({ telegramUserId: TG, lang: 'fr', linked: false, plan: null, trialActive: false, alertsEnabled: false });
    expect(ctx.db.accounts.get(BigInt(TG))?.refCode).toBe('promo_2026');
    const again = await http(ctx.app).put(internal(`accounts/${TG}`)).set(AUTH).send({ languageCode: 'en' });
    expect(again.body.lang).toBe('fr');
    expect((await http(ctx.app).put(internal('accounts/-5')).set(AUTH).send({})).status).toBe(400);
    expect((await http(ctx.app).put(internal(`accounts/${TG}`)).set(AUTH).send({ refCode: '<script>' })).status).toBe(400);
  });

  it('PATCH accounts : /lang explicite ; /alerts refusé tant que non lié (403 BOT_ACCOUNT_NOT_LINKED)', async () => {
    const lang = await http(ctx.app).patch(internal(`accounts/${TG}`)).set(AUTH).send({ lang: 'fr' });
    expect(lang.body.lang).toBe('fr');
    expect(ctx.db.accounts.get(BigInt(TG))?.langExplicit).toBe(true);
    const alerts = await http(ctx.app).patch(internal(`accounts/${TG}`)).set(AUTH).send({ alertsEnabled: false });
    expect(alerts.status).toBe(403);
    expect(alerts.body.code).toBe('BOT_ACCOUNT_NOT_LINKED');
    expect((await http(ctx.app).patch(internal(`accounts/${TG}`)).set(AUTH).send({})).status).toBe(400);
  });

  it('liaison complète : code haché à usage unique, alertes actives (D3), bot_link et audit, plan effectif', async () => {
    const code = await issue(USER_ID);
    expect(code).toHaveLength(BOT_LINK_CODE_LENGTH);
    expect(ctx.db.codes[0]?.codeHash).toBe(sha256(code));
    expect(JSON.stringify(ctx.db.codes)).not.toContain(code);
    const res = await http(ctx.app).post(internal('links')).set(AUTH).send({ code, telegramUserId: TG });
    expect(res.status).toBe(200);
    expect(botAccountSchema.parse(res.body)).toMatchObject({ linked: true, plan: 'FREE', alertsEnabled: true });
    // E-mail du compte lié, masqué (repérer une liaison forcée) ; jamais l'adresse complète.
    expect(botLinkResponseSchema.parse(res.body).maskedEmail).toBe(`${USER_ID.slice(-4)[0]}***@exemple.fr`);
    expect(JSON.stringify(res.body)).not.toContain(`${USER_ID.slice(-4)}@`);
    expect(ctx.db.events.map((event) => event.type)).toContain('bot_link');
    expect(ctx.db.audits.map((entry) => entry.action)).toContain('telegram.linked');
    // Réutilisation : même erreur qu'un code inconnu.
    const reused = await http(ctx.app).post(internal('links')).set(AUTH).send({ code, telegramUserId: TG });
    expect(reused.status).toBe(400);
    expect(reused.body.code).toBe('BOT_LINK_CODE_INVALID');
    const status = await http(ctx.app).get('/api/v1/telegram/link').set('x-test-user', USER_ID);
    expect(telegramLinkStatusSchema.parse(status.body)).toEqual({ available: true, linked: true, linkedAt: NOW.toISOString(), alertsEnabled: true });
  });

  it('code expiré, inconnu ou d’un compte suspendu : BOT_LINK_CODE_INVALID ; nouveau code = l’ancien invalide', async () => {
    const first = await issue(USER_ID);
    const second = await issue(USER_ID);
    expect(ctx.db.codes).toHaveLength(1);
    expect((await http(ctx.app).post(internal('links')).set(AUTH).send({ code: first, telegramUserId: TG })).body.code).toBe('BOT_LINK_CODE_INVALID');
    (ctx.db.codes[0] as { expiresAt: Date }).expiresAt = new Date(NOW.getTime() - 1);
    expect((await http(ctx.app).post(internal('links')).set(AUTH).send({ code: second, telegramUserId: TG })).body.code).toBe('BOT_LINK_CODE_INVALID');
    const third = await issue(USER_ID);
    (ctx.db.users.get(USER_ID) as { suspendedAt: Date | null }).suspendedAt = NOW;
    expect((await http(ctx.app).post(internal('links')).set(AUTH).send({ code: third, telegramUserId: TG })).body.code).toBe('BOT_LINK_CODE_INVALID');
    expect((await http(ctx.app).post(internal('links')).set(AUTH).send({ code: 'court', telegramUserId: TG })).status).toBe(400);
  });

  it('Telegram déjà lié à un autre compte : 409, code non consommé ; compte Raijin relié ailleurs : l’ancien est délié', async () => {
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: await issue(OTHER_ID), telegramUserId: TG });
    const code = await issue(USER_ID);
    const conflict = await http(ctx.app).post(internal('links')).set(AUTH).send({ code, telegramUserId: TG });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('BOT_ACCOUNT_ALREADY_LINKED');
    expect(ctx.db.codes.find((row) => row.userId === USER_ID)?.usedAt).toBeNull();
    // Le même code sert pour un autre compte Telegram.
    expect((await http(ctx.app).post(internal('links')).set(AUTH).send({ code, telegramUserId: '555' })).status).toBe(200);
    const again = await issue(USER_ID);
    expect((await http(ctx.app).post(internal('links')).set(AUTH).send({ code: again, telegramUserId: '777' })).status).toBe(200);
    expect(ctx.db.accounts.get(555n)?.userId).toBeNull();
    expect(ctx.db.accounts.get(777n)?.userId).toBe(USER_ID);
  });

  it('déliaison par le bot puis par l’app : idempotente, auditée ; ligne supprimée sans langue explicite', async () => {
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: await issue(USER_ID), telegramUserId: TG });
    expect((await http(ctx.app).delete(internal(`links/${TG}`)).set(AUTH)).status).toBe(204);
    expect((await http(ctx.app).delete(internal(`links/${TG}`)).set(AUTH)).status).toBe(204);
    // Rien d'utile ne reste (langue déduite) : plus aucune donnée Telegram.
    expect(ctx.db.accounts.has(BigInt(TG))).toBe(false);
    expect(ctx.db.audits.filter((entry) => entry.action === 'telegram.unlinked')).toHaveLength(1);
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: await issue(USER_ID), telegramUserId: TG });
    await ctx.app.get(TelegramLinkService).unlink(USER_ID, null);
    expect(ctx.db.accounts.has(BigInt(TG))).toBe(false);
    expect(ctx.db.audits.filter((entry) => entry.action === 'telegram.unlinked')).toHaveLength(2);
  });

  it('déliaison avec /lang explicite : la ligne reste (langue gardée), liaison retirée', async () => {
    await http(ctx.app).patch(internal(`accounts/${TG}`)).set(AUTH).send({ lang: 'fr' });
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: await issue(USER_ID), telegramUserId: TG });
    expect((await http(ctx.app).delete(internal(`links/${TG}`)).set(AUTH)).status).toBe(204);
    expect(ctx.db.accounts.get(BigInt(TG))).toMatchObject({ userId: null, linkedAt: null, lang: 'fr', langExplicit: true });
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: await issue(USER_ID), telegramUserId: TG });
    await ctx.app.get(TelegramLinkService).unlink(USER_ID, null);
    expect(ctx.db.accounts.get(BigInt(TG))).toMatchObject({ userId: null, lang: 'fr' });
  });

  it('aperçu de liaison : e-mail masqué, code non consommé, mêmes refus que la liaison', async () => {
    const code = await issue(USER_ID);
    const res = await http(ctx.app).post(internal('links/preview')).set(AUTH).send({ code, telegramUserId: TG });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(botLinkPreviewResponseSchema.parse(res.body)).toEqual({ maskedEmail: `${USER_ID.slice(-4)[0]}***@exemple.fr`, expiresAt: new Date(NOW.getTime() + 600_000).toISOString() });
    expect(ctx.db.codes[0]?.usedAt).toBeNull();
    expect(ctx.db.accounts.has(BigInt(TG))).toBe(false);
    expect(ctx.db.audits.map((entry) => entry.action)).not.toContain('telegram.linked');
    // Confirmé ensuite : la liaison consomme le code ; un nouvel aperçu est refusé.
    expect((await http(ctx.app).post(internal('links')).set(AUTH).send({ code, telegramUserId: TG })).status).toBe(200);
    expect((await http(ctx.app).post(internal('links/preview')).set(AUTH).send({ code, telegramUserId: TG })).body.code).toBe('BOT_LINK_CODE_INVALID');
    // Telegram lié à USER_ID : un code d'un autre compte → 409 dès l'aperçu.
    const other = await issue(OTHER_ID);
    expect((await http(ctx.app).post(internal('links/preview')).set(AUTH).send({ code: other, telegramUserId: TG })).status).toBe(409);
    expect((await http(ctx.app).post(internal('links/preview')).set(AUTH).send({ code: 'court', telegramUserId: TG })).status).toBe(400);
    expect((await http(ctx.app).post(internal('links/preview')).send({ code: other, telegramUserId: '42' })).status).toBe(401);
  });

  it('/forget : jeton de service requis ; données Telegram effacées (livraisons en cascade), auditée, idempotente', async () => {
    expect((await http(ctx.app).delete(internal(`accounts/${TG}`))).status).toBe(401);
    expect((await http(ctx.app).delete(internal(`accounts/${TG}`)).set('Authorization', `Bearer ${'x'.repeat(64)}`)).status).toBe(401);
    expect((await http(ctx.app).delete(internal('accounts/pas-un-id')).set(AUTH)).status).toBe(400);
    await http(ctx.app).patch(internal(`accounts/${TG}`)).set(AUTH).send({ lang: 'fr' });
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: await issue(USER_ID), telegramUserId: TG });
    ctx.db.deliveries.push({ id: 'd-forget', telegramUserId: BigInt(TG) } as never);
    expect((await http(ctx.app).delete(internal(`accounts/${TG}`)).set(AUTH)).status).toBe(204);
    expect(ctx.db.accounts.has(BigInt(TG))).toBe(false);
    expect(ctx.db.deliveries.some((row) => row.id === 'd-forget')).toBe(false);
    expect(ctx.db.audits.filter((entry) => entry.action === 'telegram.unlinked').at(-1)).toMatchObject({ userId: USER_ID, metadata: { via: 'bot_forget' } });
    expect((await http(ctx.app).delete(internal(`accounts/${TG}`)).set(AUTH)).status).toBe(204);
    // Non lié : effacé sans audit.
    await http(ctx.app).put(internal('accounts/42')).set(AUTH).send({});
    const audits = ctx.db.audits.length;
    expect((await http(ctx.app).delete(internal('accounts/42')).set(AUTH)).status).toBe(204);
    expect(ctx.db.accounts.has(42n)).toBe(false);
    expect(ctx.db.audits).toHaveLength(audits);
  });

  it('suppression du compte Raijin : forgetRaijinUser efface le compte Telegram lié', async () => {
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: await issue(USER_ID), telegramUserId: TG });
    await http(ctx.app).put(internal('accounts/42')).set(AUTH).send({});
    expect(await ctx.app.get(BotAccountsService).forgetRaijinUser(USER_ID)).toBe(1);
    expect(ctx.db.accounts.has(BigInt(TG))).toBe(false);
    expect(ctx.db.accounts.has(42n)).toBe(true);
  });

  it('alertes : off puis on après un blocage (blockedAt effacé)', async () => {
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: await issue(USER_ID), telegramUserId: TG });
    const off = await http(ctx.app).patch(internal(`accounts/${TG}`)).set(AUTH).send({ alertsEnabled: false });
    expect(off.body.alertsEnabled).toBe(false);
    (ctx.db.accounts.get(BigInt(TG)) as { blockedAt: Date | null }).blockedAt = NOW;
    const on = await http(ctx.app).patch(internal(`accounts/${TG}`)).set(AUTH).send({ alertsEnabled: true });
    expect(on.body.alertsEnabled).toBe(true);
    expect(ctx.db.accounts.get(BigInt(TG))?.blockedAt).toBeNull();
  });

  it('suivis : compte lié requis ; création 201, suppression par mint (404 si non suivi)', async () => {
    expect((await http(ctx.app).get(internal(`accounts/${TG}/watches`)).set(AUTH)).body.code).toBe('BOT_ACCOUNT_NOT_LINKED');
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: await issue(USER_ID), telegramUserId: TG });
    expect((await http(ctx.app).get(internal(`accounts/${TG}/watches`)).set(AUTH)).status).toBe(200);
    expect(ctx.watches.list).toHaveBeenCalledWith(USER_ID);
    expect((await http(ctx.app).post(internal(`accounts/${TG}/watches`)).set(AUTH).send({ mint: MINT })).status).toBe(201);
    expect(ctx.watches.create).toHaveBeenCalledWith(USER_ID, MINT);
    expect((await http(ctx.app).delete(internal(`accounts/${TG}/watches/${MINT}`)).set(AUTH)).body.code).toBe('WATCH_NOT_FOUND');
    ctx.db.watches.push({ id: 'w1', userId: USER_ID, mint: MINT });
    expect((await http(ctx.app).delete(internal(`accounts/${TG}/watches/${MINT}`)).set(AUTH)).status).toBe(204);
    expect(ctx.watches.remove).toHaveBeenCalledWith(USER_ID, 'w1');
    expect((await http(ctx.app).post(internal(`accounts/${TG}/watches`)).set(AUTH).send({ mint: 'pas-un-mint' })).status).toBe(400);
  });
});

describe('analyses, chats, événements, go/pro', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  beforeEach(async () => {
    ctx = await createApp();
    ctx.db.addUser({ id: USER_ID, plan: 'PRO' });
  });
  afterEach(async () => ctx.app.close());

  it('non lié : sujet telegram ; lié : quotas du plan ; bot_scan écrit sans contenu ni identifiant Telegram', async () => {
    const res = await http(ctx.app).post(internal('scans')).set(AUTH).send({ mint: MINT, telegramUserId: TG, chatKind: 'group', trigger: 'command' });
    expect(res.status).toBe(200);
    expect(quotaInfoSchema.parse(res.body.quota).subject).toBe('telegram');
    expect(botAccountSchema.parse(res.body.account).linked).toBe(false);
    expect(ctx.analyses.analyze).toHaveBeenLastCalledWith(MINT, { kind: 'telegram', telegramUserId: TG });
    expect(ctx.db.events.at(-1)).toEqual({ type: 'bot_scan', userId: null, properties: { chatKind: 'group', trigger: 'command', linked: false, verdict: 'warn', outcome: 'ok' } });
    expect(JSON.stringify(ctx.db.events)).not.toContain(TG);

    const code = await ctx.app.get(TelegramLinkService).issueCode(USER_ID, null);
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: new URL(code.deepLink).searchParams.get('start')?.slice(5), telegramUserId: TG });
    const linked = await http(ctx.app).post(internal('scans')).set(AUTH).send({ mint: MINT, telegramUserId: TG, chatKind: 'private', trigger: 'paste' });
    expect(linked.body.account).toMatchObject({ linked: true, plan: 'PRO' });
    expect(ctx.analyses.analyze).toHaveBeenLastCalledWith(MINT, { kind: 'user', userId: USER_ID });
  });

  it('analyse refusée : erreur {code,message} rendue au bot et bot_scan avec verdict null', async () => {
    ctx.analyses.analyze.mockRejectedValueOnce(new ApiException('QUOTA_EXCEEDED', HttpStatus.TOO_MANY_REQUESTS, ANALYSIS_ERROR_MESSAGES.QUOTA_EXCEEDED));
    const res = await http(ctx.app).post(internal('scans')).set(AUTH).send({ mint: MINT, telegramUserId: TG, chatKind: 'private', trigger: 'command' });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('QUOTA_EXCEEDED');
    expect(ctx.db.events.at(-1)?.properties).toMatchObject({ verdict: null, outcome: 'quota' });
    expect(scanOutcomeOf(new ApiException('TOKEN_NOT_FOUND', HttpStatus.NOT_FOUND))).toBe('not_found');
    expect(scanOutcomeOf(new ApiException('MINT_INVALID', HttpStatus.BAD_REQUEST))).toBe('invalid');
    expect(scanOutcomeOf(new Error('x'))).toBe('error');
    expect((await http(ctx.app).post(internal('scans')).set(AUTH).send({ mint: MINT, telegramUserId: TG, chatKind: 'private', trigger: 'command', text: 'secret' })).status).toBe(400);
  });

  it('chats : ajout, réglages, départ puis retour ; type et signe de l’identifiant cohérents', async () => {
    const added = await http(ctx.app).put(internal('chats/-1001234567890')).set(AUTH).send({ type: 'supergroup' });
    expect(botChatSchema.parse(added.body)).toEqual({ chatId: '-1001234567890', type: 'supergroup', status: 'member', lang: 'en', autoscan: false, analysesPerHour: 20 });
    const set = await http(ctx.app).put(internal('chats/-1001234567890')).set(AUTH).send({ type: 'supergroup', autoscan: true, lang: 'fr' });
    expect(set.body).toMatchObject({ autoscan: true, lang: 'fr', status: 'member' });
    await http(ctx.app).put(internal('chats/-1001234567890')).set(AUTH).send({ type: 'supergroup', status: 'left' });
    expect(ctx.db.chats.get(-1001234567890n)?.leftAt).toEqual(NOW);
    const back = await http(ctx.app).put(internal('chats/-1001234567890')).set(AUTH).send({ type: 'supergroup', status: 'member' });
    expect(back.body.status).toBe('member');
    expect(ctx.db.chats.get(-1001234567890n)?.leftAt).toBeNull();
    expect((await http(ctx.app).put(internal('chats/-100')).set(AUTH).send({ type: 'private' })).status).toBe(400);
    expect((await http(ctx.app).put(internal('chats/100')).set(AUTH).send({ type: 'group' })).status).toBe(400);
    expect((await http(ctx.app).put(internal('chats/-100')).set(AUTH).send({ type: 'group', title: 'Mon groupe' })).status).toBe(400);
  });

  it('événements : contrat strict (aucune propriété inattendue), 204', async () => {
    expect((await http(ctx.app).post(internal('events')).set(AUTH).send({ type: 'bot_start', properties: { payload: 'ref', lang: 'fr' } })).status).toBe(204);
    expect(ctx.db.events.at(-1)).toEqual({ type: 'bot_start', userId: null, properties: { payload: 'ref', lang: 'fr' } });
    expect((await http(ctx.app).post(internal('events')).set(AUTH).send({ type: 'bot_group_added', properties: { title: 'x' } })).status).toBe(400);
    expect((await http(ctx.app).post(internal('events')).set(AUTH).send({ type: 'bot_scan', properties: {} })).status).toBe(400);
  });

  it('go/pro : 302 vers la page tarifs (destination fixe, UTM), bot_pro_click ; paramètre invalide → private', async () => {
    const res = await http(ctx.app).get('/api/v1/go/pro?c=group');
    expect(res.status).toBe(302);
    expect(res.headers['location']).toBe('https://raijinshield.com/tarifs?utm_source=telegram&utm_medium=bot&utm_campaign=group');
    expect(ctx.db.events.at(-1)).toEqual({ type: 'bot_pro_click', userId: null, properties: { chatKind: 'group' } });
    const odd = await http(ctx.app).get('/api/v1/go/pro?c=https://evil.example&next=//evil.example');
    expect(odd.headers['location']).toBe(proRedirectUrl('https://raijinshield.com', 'private'));
  });
});

describe('liaison depuis l’app', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  afterEach(async () => ctx.app.close());

  it('bot non configuré : available false et link-code 404', async () => {
    ctx = await createApp({ TELEGRAM_BOT_USERNAME: 'RaijinShieldBot' });
    ctx.db.addUser({ id: USER_ID });
    const status = await http(ctx.app).get('/api/v1/telegram/link').set('x-test-user', USER_ID);
    expect(status.body).toEqual({ available: false, linked: false, linkedAt: null, alertsEnabled: false });
    await expect(ctx.app.get(TelegramLinkService).issueCode(USER_ID, null)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('deep link https://t.me/<bot>?start=link_<code>, expire dans 10 min ; session requise', async () => {
    ctx = await createApp();
    ctx.db.addUser({ id: USER_ID });
    const link = telegramLinkCodeResponseSchema.parse(await ctx.app.get(TelegramLinkService).issueCode(USER_ID, null));
    expect(link.deepLink).toMatch(/^https:\/\/t\.me\/RaijinShieldBot\?start=link_[A-Za-z0-9_-]{32}$/);
    expect(link.expiresAt).toBe(new Date(NOW.getTime() + 600_000).toISOString());
    expect((await http(ctx.app).get('/api/v1/telegram/link')).status).toBe(401);
  });

  describe('PATCH telegram/link (alertes depuis le Compte)', () => {
    const ORIGIN = 'http://localhost:4200';
    /** Double-submit CSRF valide (session anonyme dans ce banc : aucun lecteur de sid enregistré). */
    const patch = (userId: string | null, body: unknown, csrf = true) => {
      let req = http(ctx.app).patch('/api/v1/telegram/link').set('Origin', ORIGIN);
      if (userId) req = req.set('x-test-user', userId);
      if (csrf) {
        const token = ctx.app.get(CsrfService).issue(null);
        req = req.set('X-CSRF-Token', token).set('Cookie', `rj_csrf=${token}`);
      }
      return req.send(body as object);
    };
    const link = async () => {
      const code = new URL((await ctx.app.get(TelegramLinkService).issueCode(USER_ID, null)).deepLink).searchParams.get('start')?.slice('link_'.length);
      expect((await http(ctx.app).post(internal('links')).set(AUTH).send({ code, telegramUserId: TG })).status).toBe(200);
    };

    beforeEach(async () => {
      ctx = await createApp();
      ctx.db.addUser({ id: USER_ID });
    });

    it('désactiver puis réactiver : TelegramLinkStatus au contrat, no-store, audité', async () => {
      await link();
      const off = await patch(USER_ID, { alertsEnabled: false });
      expect(off.status).toBe(200);
      expect(off.headers['cache-control']).toBe('no-store');
      expect(telegramLinkStatusSchema.parse(off.body)).toMatchObject({ linked: true, alertsEnabled: false });
      expect(ctx.db.accounts.get(BigInt(TG))?.alertsEnabled).toBe(false);
      const on = await patch(USER_ID, { alertsEnabled: true });
      expect(on.status).toBe(200);
      expect(telegramLinkStatusSchema.parse(on.body)).toMatchObject({ linked: true, alertsEnabled: true });
      const audits = ctx.db.audits.filter((entry) => entry.action === 'telegram.alerts_updated');
      expect(audits.map((entry) => entry.metadata)).toEqual([
        { alertsEnabled: false, via: 'app' },
        { alertsEnabled: true, via: 'app' },
      ]);
    });

    it('réactiver après un blocage du bot : blockedAt effacé ; désactiver ne l’efface pas', async () => {
      await link();
      const account = ctx.db.accounts.get(BigInt(TG)) as { blockedAt: Date | null };
      account.blockedAt = NOW;
      expect((await patch(USER_ID, { alertsEnabled: false })).body.alertsEnabled).toBe(false);
      expect(ctx.db.accounts.get(BigInt(TG))?.blockedAt).toEqual(NOW);
      const on = await patch(USER_ID, { alertsEnabled: true });
      expect(on.body.alertsEnabled).toBe(true);
      expect(ctx.db.accounts.get(BigInt(TG))?.blockedAt).toBeNull();
    });

    it('non lié : 409 BOT_ACCOUNT_NOT_LINKED {code,message}, rien d’audité', async () => {
      const res = await patch(USER_ID, { alertsEnabled: true });
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ code: 'BOT_ACCOUNT_NOT_LINKED', message: expect.any(String) });
      expect(ctx.db.audits.some((entry) => entry.action === 'telegram.alerts_updated')).toBe(false);
    });

    it('corps invalide ou propriété inattendue : 400 VALIDATION_ERROR', async () => {
      await link();
      for (const body of [{}, { alertsEnabled: 'oui' }, { alertsEnabled: true, linked: false }]) {
        const res = await patch(USER_ID, body);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_ERROR');
      }
      expect(ctx.db.accounts.get(BigInt(TG))?.alertsEnabled).toBe(true);
    });

    it('CSRF absent : 403 AUTH_CSRF_INVALID, alertes inchangées', async () => {
      await link();
      const res = await patch(USER_ID, { alertsEnabled: false }, false);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('AUTH_CSRF_INVALID');
      expect(ctx.db.accounts.get(BigInt(TG))?.alertsEnabled).toBe(true);
    });

    it('non connecté : 401 UNAUTHORIZED', async () => {
      await link();
      const res = await patch(null, { alertsEnabled: false });
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('UNAUTHORIZED');
      expect(ctx.db.accounts.get(BigInt(TG))?.alertsEnabled).toBe(true);
    });
  });

  it('purge : codes expirés ou utilisés depuis plus de 24 h supprimés, job déclaré', async () => {
    ctx = await createApp();
    ctx.db.addUser({ id: USER_ID });
    ctx.db.addUser({ id: OTHER_ID });
    await ctx.app.get(TelegramLinkService).issueCode(USER_ID, null);
    await ctx.app.get(TelegramLinkService).issueCode(OTHER_ID, null);
    (ctx.db.codes[0] as { expiresAt: Date }).expiresAt = new Date(NOW.getTime() - 2 * 86_400_000);
    expect(await ctx.purge.purge(NOW)).toEqual({ purged: 1 });
    expect(ctx.db.codes.map((code) => code.userId)).toEqual([OTHER_ID]);
    expect(ctx.registry.get(TELEGRAM_LINK_PURGE_JOB)).toMatchObject({ queue: 'maintenance', manualRun: true });
  });

  it('purge : comptes Telegram non liés inactifs depuis 90 jours supprimés, comptes liés gardés, job déclaré', async () => {
    ctx = await createApp();
    ctx.db.addUser({ id: USER_ID });
    const old = new Date(NOW.getTime() - 91 * 86_400_000);
    await http(ctx.app).put(internal('accounts/1001')).set(AUTH).send({});
    await http(ctx.app).put(internal('accounts/1002')).set(AUTH).send({});
    await http(ctx.app).post(internal('links')).set(AUTH).send({ code: botLinkCode(await ctx.app.get(TelegramLinkService).issueCode(USER_ID, null)), telegramUserId: '1003' });
    for (const id of [1001n, 1003n]) (ctx.db.accounts.get(id) as { lastSeenAt: Date }).lastSeenAt = old;
    (ctx.db.accounts.get(1002n) as { lastSeenAt: Date }).lastSeenAt = new Date(NOW.getTime() - 89 * 86_400_000);
    expect(await ctx.app.get(TelegramAccountPurgeService).purge(NOW)).toEqual({ purged: 1 });
    expect([...ctx.db.accounts.keys()].sort()).toEqual([1002n, 1003n]);
    expect(ctx.registry.get(TELEGRAM_ACCOUNT_PURGE_JOB)).toMatchObject({ queue: 'maintenance', manualRun: true });
  });
});

describe('boîte d’envoi des alertes (routes internes)', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  afterEach(async () => ctx.app.close());

  const DELIVERY_ID = '0195a0c4-0000-7000-8000-000000000101';
  const ALERT_ID = '0195a0c4-0000-7000-8000-000000000201';

  async function seeded() {
    ctx = await createApp();
    ctx.db.addUser({ id: USER_ID, plan: 'PRO' });
    await ctx.db.telegramAccount.upsert({ where: { telegramUserId: BigInt(TG) }, create: { userId: USER_ID, linkedAt: NOW }, update: {} });
    ctx.db.alerts.push({
      id: ALERT_ID,
      userId: USER_ID,
      mint: MINT,
      type: 'mint_reactivated',
      severity: 'danger',
      payload: { revokedObservedAt: '2026-11-26T11:00:00.000Z' },
      token: null,
      readAt: null,
      createdAt: NOW,
    });
    ctx.db.deliveries.push({
      id: DELIVERY_ID,
      alertId: ALERT_ID,
      telegramUserId: BigInt(TG),
      delayed: false,
      status: 'pending',
      availableAt: NOW,
      leaseUntil: null,
      attempts: 0,
      sentAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
  }

  it('jeton de service requis ; claim → lot au contrat, no-store ; result → 204 puis idempotent', async () => {
    await seeded();
    expect((await http(ctx.app).post(internal('alert-deliveries/claim')).send({ limit: 10 })).status).toBe(401);
    const claim = await http(ctx.app).post(internal('alert-deliveries/claim')).set(AUTH).send({ limit: 10 });
    expect(claim.status).toBe(200);
    expect(claim.headers['cache-control']).toBe('no-store');
    expect(botAlertClaimResponseSchema.parse(claim.body).deliveries).toEqual([
      expect.objectContaining({ id: DELIVERY_ID, telegramUserId: TG, lang: 'en', delayed: false }),
    ]);
    expect((await http(ctx.app).post(internal('alert-deliveries/claim')).set(AUTH).send({ limit: 10 })).body).toEqual({ deliveries: [] });
    for (let i = 0; i < 2; i += 1) {
      const res = await http(ctx.app).post(internal(`alert-deliveries/${DELIVERY_ID}/result`)).set(AUTH).send({ status: 'sent' });
      expect(res.status).toBe(204);
    }
    expect(ctx.db.deliveries[0]).toMatchObject({ status: 'sent', sentAt: NOW });
  });

  it('corps ou identifiant invalides : 400 VALIDATION_ERROR ; 403 Telegram → alertes coupées', async () => {
    await seeded();
    for (const body of [{}, { limit: 0 }, { limit: 101 }, { limit: 5, extra: true }]) {
      const res = await http(ctx.app).post(internal('alert-deliveries/claim')).set(AUTH).send(body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: 'VALIDATION_ERROR', message: expect.any(String) });
    }
    expect((await http(ctx.app).post(internal('alert-deliveries/pas-un-uuid/result')).set(AUTH).send({ status: 'sent' })).status).toBe(400);
    expect((await http(ctx.app).post(internal(`alert-deliveries/${DELIVERY_ID}/result`)).set(AUTH).send({ status: 'retry' })).status).toBe(400);
    await http(ctx.app).post(internal('alert-deliveries/claim')).set(AUTH).send({ limit: 1 });
    expect((await http(ctx.app).post(internal(`alert-deliveries/${DELIVERY_ID}/result`)).set(AUTH).send({ status: 'blocked' })).status).toBe(204);
    expect(ctx.db.accounts.get(BigInt(TG))?.blockedAt).toEqual(NOW);
    const account = await http(ctx.app).put(internal(`accounts/${TG}`)).set(AUTH).send({});
    expect(account.body).toMatchObject({ linked: true, alertsEnabled: false });
  });

  it('limitation : un sujet par livraison pour les résultats, le bot pour la réclamation', () => {
    expect(botThrottleSubject({ params: { id: DELIVERY_ID }, body: { status: 'sent' } } as never)).toBe(`d:${DELIVERY_ID}`);
    expect(botThrottleSubject({ params: {}, body: { limit: 10 } } as never)).toBe('service');
  });
});
