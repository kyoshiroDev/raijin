import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { botDisabledByEnv, createDisabledBotServer, disabledBotPort } from './disabled';

describe('apps/bot (mode désactivé, production sans token)', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createDisabledBotServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('ne s’active qu’en production, sans token', () => {
    expect(botDisabledByEnv({ NODE_ENV: 'production' })).toBe(true);
    expect(botDisabledByEnv({ NODE_ENV: 'production', TELEGRAM_BOT_TOKEN: '  ' })).toBe(true);
    expect(botDisabledByEnv({ NODE_ENV: 'production', TELEGRAM_BOT_TOKEN: '123456:abcdefghijklmnopqrstuvwxyz0123456789' })).toBe(false);
    expect(botDisabledByEnv({ NODE_ENV: 'development' })).toBe(false);
    expect(botDisabledByEnv({})).toBe(false);
  });

  it('lit BOT_PORT, 3300 si absent ou invalide', () => {
    expect(disabledBotPort({ BOT_PORT: '3310' })).toBe(3310);
    expect(disabledBotPort({})).toBe(3300);
    expect(disabledBotPort({ BOT_PORT: '99999' })).toBe(3300);
    expect(disabledBotPort({ BOT_PORT: 'abc' })).toBe(3300);
  });

  it('GET /health → 200 « disabled » (healthcheck Docker vert, pas de boucle de redémarrage)', async () => {
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ status: 'ok', bot: 'disabled', transport: 'disabled' });
  });

  it('POST /telegram/webhook → 401, avec ou sans en-tête secret, sans lire le corps', async () => {
    const hostile = JSON.stringify({ update_id: 1, message: { text: '<script>alert(1)</script>' } });
    const variants: Record<string, string>[] = [{}, { 'x-telegram-bot-api-secret-token': 'nimporte-quoi' }];
    for (const extra of variants) {
      const headers: Record<string, string> = { 'content-type': 'application/json', ...extra };
      const response = await fetch(`${base}/telegram/webhook`, { method: 'POST', headers, body: hostile });
      expect(response.status).toBe(401);
      const text = await response.text();
      expect(text).toBe('{"code":"UNAUTHORIZED"}');
    }
  });

  it('autres méthodes → 405, autres chemins → 404', async () => {
    expect((await fetch(`${base}/telegram/webhook`)).status).toBe(405);
    expect((await fetch(`${base}/health`, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${base}/api/v1/internal/bot/scans`, { method: 'POST' })).status).toBe(404);
    expect((await fetch(`${base}/`)).status).toBe(404);
  });
});
