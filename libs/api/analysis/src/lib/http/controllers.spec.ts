import { ClickDeduplicator } from '@raijin/api-analytics';
import { testConfig } from '@raijin/api-core';
import type { Request, Response } from 'express';
import type { AnalysisService } from '../analysis/analysis.service';
import { FIXTURE_MINTS } from '../fixtures/fixture-facts-collector';
import type { OgImageService } from '../og/og-image.service';
import type { QuotaService } from '../quota/quota.service';
import type { SharePageService } from '../share/share-page.service';
import { AnalysisController } from './analysis.controller';
import { MintParamPipe, parseMint } from './mint-param.pipe';
import { botClickChatKind, ShareController, sharePageCsp } from './share.controller';
import type { AnalysisRepository } from '../analysis/analysis.repository';

interface FakeResponse {
  headers: Record<string, string>;
  statusCode: number;
  body: unknown;
  setHeader: jest.Mock;
  status: jest.Mock;
  send: jest.Mock;
  end: jest.Mock;
}

function fakeResponse(): FakeResponse {
  const res: FakeResponse = {
    headers: {} as Record<string, string>,
    statusCode: 0,
    body: undefined as unknown,
    setHeader: jest.fn((name: string, value: string) => {
      res.headers[name] = value;
    }),
    status: jest.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    send: jest.fn((body: unknown) => {
      res.body = body;
    }),
    end: jest.fn(),
  };
  return res;
}

describe('MintParamPipe', () => {
  it('400 MINT_INVALID pour une adresse invalide', () => {
    expect(new MintParamPipe().transform(FIXTURE_MINTS.safe)).toBe(FIXTURE_MINTS.safe);
    expect(() => new MintParamPipe().transform('<script>')).toThrow(expect.objectContaining({ code: 'MINT_INVALID' }));
    expect(parseMint('0OIl')).toBeNull();
  });
});

describe('AnalysisController', () => {
  const analyses = { analyze: jest.fn(), latest: jest.fn() };
  const quota = { resolvePolicy: jest.fn(async () => ({})), info: jest.fn(async () => ({ remaining: 3 })) };
  const controller = new AnalysisController(analyses as unknown as AnalysisService, quota as unknown as QuotaService);
  const client = { ip: '203.0.113.9', userAgent: null };

  it('anonyme : quota par IP ; connecté : par utilisateur ; temps mesuré dans Server-Timing', async () => {
    analyses.analyze.mockResolvedValue({ response: { analysis: {}, quota: {} }, durationMs: 41.7 });
    const res = fakeResponse();
    await controller.analyze({ input: FIXTURE_MINTS.safe }, null, client, res as unknown as Response);
    expect(analyses.analyze).toHaveBeenLastCalledWith(FIXTURE_MINTS.safe, { kind: 'anonymous', ip: '203.0.113.9' });
    expect(res.headers['Server-Timing']).toBe('analysis;dur=42');
    const auth = { userId: 'u1', sessionId: 's', role: 'USER' as const, accessTokenExpiresAt: new Date() };
    await controller.analyze({ input: FIXTURE_MINTS.safe }, auth, client, fakeResponse() as unknown as Response);
    expect(analyses.analyze).toHaveBeenLastCalledWith(FIXTURE_MINTS.safe, { kind: 'user', userId: 'u1' });
  });

  it('quota restant et dernière analyse', async () => {
    await expect(controller.remaining(null, client)).resolves.toEqual({ remaining: 3 });
    expect(quota.resolvePolicy).toHaveBeenCalledWith({ kind: 'anonymous', ip: '203.0.113.9' });
    analyses.latest.mockResolvedValue({ verdict: 'safe' });
    await expect(controller.latest(FIXTURE_MINTS.safe)).resolves.toEqual({ verdict: 'safe' });
  });
});

describe('ShareController', () => {
  const pages = { render: jest.fn(async () => '<html></html>') };
  const images = {
    imageFor: jest.fn(async () => ({ png: Buffer.from('png'), etag: '"abc"' })),
    generic: jest.fn(async () => ({ png: Buffer.from('gen'), etag: '"gen"' })),
  };
  const config = testConfig({ API_URL: 'https://api.raijinshield.com' });
  const repository = { recordBotClick: jest.fn(async () => undefined) };
  const clicks = new ClickDeduplicator(null, 'sel-de-test');
  const controller = new ShareController(
    pages as unknown as SharePageService,
    images as unknown as OgImageService,
    repository as unknown as AnalysisRepository,
    clicks,
    config,
  );
  const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1';
  const request = (ip: string, ua: string | null = BROWSER) => ({ ip, headers: ua ? { 'user-agent': ua } : {} }) as unknown as Request;
  const BOT_QUERY = { utm_source: 'telegram', utm_medium: 'bot', utm_campaign: 'group' };

  it('page publique : HTML, CSP du document de l’app, mint invalide → page générique', async () => {
    const res = fakeResponse();
    await controller.page(FIXTURE_MINTS.safe, {}, request('198.51.100.1'), res as unknown as Response);
    expect(res.headers['Content-Type']).toBe('text/html; charset=utf-8');
    expect(res.headers['Content-Security-Policy']).toBe(sharePageCsp('https://api.raijinshield.com'));
    expect(res.headers['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(res.statusCode).toBe(200);
    await controller.page('<script>', {}, request('198.51.100.1'), fakeResponse() as unknown as Response);
    expect(pages.render).toHaveBeenLastCalledWith(null);
    expect(repository.recordBotClick).not.toHaveBeenCalled();
  });

  it('clic « Full analysis » du bot : bot_click_full_analysis (type de chat), jamais mis en cache ; sinon rien', async () => {
    const res = fakeResponse();
    await controller.page(FIXTURE_MINTS.safe, BOT_QUERY, request('198.51.100.2'), res as unknown as Response);
    expect(repository.recordBotClick).toHaveBeenLastCalledWith('group');
    expect(res.headers['Cache-Control']).toBe('private, no-store');
    await controller.page('<script>', { utm_source: 'telegram', utm_medium: 'bot' }, request('198.51.100.3'), fakeResponse() as unknown as Response);
    expect(repository.recordBotClick).toHaveBeenCalledTimes(1);
    expect(botClickChatKind({ utm_source: 'telegram', utm_medium: 'bot', utm_campaign: '<x>' })).toBe('private');
    expect(botClickChatKind({ utm_source: 'telegram', utm_medium: 'email' })).toBeNull();
    expect(botClickChatKind({ utm_source: ['telegram'], utm_medium: 'bot' })).toBeNull();
    expect(botClickChatKind(undefined)).toBeNull();
  });

  it('clic du bot : robots d’aperçu ignorés, un seul clic par (mint, IP) sur 10 min ; page toujours servie', async () => {
    repository.recordBotClick.mockClear();
    for (const ua of ['TelegramBot (like TwitterBot)', 'Twitterbot/1.0', 'facebookexternalhit/1.1', 'Slackbot-LinkExpanding 1.0', 'Mozilla/5.0 (compatible; Discordbot/2.0)']) {
      const res = fakeResponse();
      await controller.page(FIXTURE_MINTS.safe, BOT_QUERY, request('203.0.113.50', ua), res as unknown as Response);
      expect(res.statusCode).toBe(200);
    }
    expect(repository.recordBotClick).not.toHaveBeenCalled();
    for (let i = 0; i < 5; i += 1) await controller.page(FIXTURE_MINTS.safe, BOT_QUERY, request('203.0.113.51'), fakeResponse() as unknown as Response);
    expect(repository.recordBotClick).toHaveBeenCalledTimes(1);
    await controller.page(FIXTURE_MINTS.warn, BOT_QUERY, request('203.0.113.51'), fakeResponse() as unknown as Response);
    await controller.page(FIXTURE_MINTS.safe, BOT_QUERY, request('203.0.113.52'), fakeResponse() as unknown as Response);
    expect(repository.recordBotClick).toHaveBeenCalledTimes(3);
  });

  it('clic du bot : Redis en panne → aucun événement, page servie normalement', async () => {
    const failing = new ClickDeduplicator({ set: jest.fn(async () => Promise.reject(new Error('down'))) } as never, 'sel');
    const recordBotClick = jest.fn(async () => undefined);
    const broken = new ShareController(pages as unknown as SharePageService, images as unknown as OgImageService, { recordBotClick } as unknown as AnalysisRepository, failing, config);
    const res = fakeResponse();
    await broken.page(FIXTURE_MINTS.safe, BOT_QUERY, request('203.0.113.60'), res as unknown as Response);
    expect(res.statusCode).toBe(200);
    expect(res.headers['Cache-Control']).toBe('private, no-store');
    expect(recordBotClick).not.toHaveBeenCalled();
  });

  it('image OG : PNG, cache public, ETag/304, mint invalide → image générique', async () => {
    const res = fakeResponse();
    await controller.image(FIXTURE_MINTS.safe, { headers: {} } as Request, res as unknown as Response);
    expect(res.headers['Content-Type']).toBe('image/png');
    expect(res.headers['Cache-Control']).toBe('public, max-age=600');
    expect(res.statusCode).toBe(200);
    const cached = fakeResponse();
    await controller.image(FIXTURE_MINTS.safe, { headers: { 'if-none-match': '"abc"' } } as unknown as Request, cached as unknown as Response);
    expect(cached.statusCode).toBe(304);
    await controller.image('pas-un-mint', { headers: {} } as Request, fakeResponse() as unknown as Response);
    expect(images.generic).toHaveBeenCalled();
  });
});
