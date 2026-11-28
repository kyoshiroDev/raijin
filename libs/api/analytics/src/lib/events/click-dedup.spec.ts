import { ClickDeduplicator, isLinkPreviewBot } from './click-dedup';

const BROWSER = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const click = (ip: string | null, userAgent: string | null = BROWSER, target = 'group') => ({ event: 'bot_pro_click', target, ip, userAgent });

/** Redis simulé : sémantique `SET key value EX ttl NX`. */
function fakeRedis() {
  const keys = new Map<string, unknown[]>();
  const set = jest.fn(async (key: string, ...args: unknown[]) => {
    if (keys.has(key)) return null;
    keys.set(key, args);
    return 'OK' as const;
  });
  return { set, keys };
}

describe('isLinkPreviewBot', () => {
  it('robots d’aperçu et crawlers reconnus ; navigateurs (y compris intégrés aux applis) comptés', () => {
    for (const ua of [
      'TelegramBot (like TwitterBot)',
      'Twitterbot/1.0',
      'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
      'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
      'WhatsApp/2.23.20.0',
      'LinkedInBot/1.0',
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 (compatible; Bluesky Cardyb/1.1; +mailto:support@bsky.app)',
      'http.rb/5.1.1 (Mastodon/4.2.0; +https://mastodon.social/)',
    ]) {
      expect(isLinkPreviewBot(ua)).toBe(true);
    }
    for (const ua of [BROWSER, 'Mozilla/5.0 (Linux; Android 13; CUBOT X70) Chrome/120.0 Mobile', 'Mozilla/5.0 (iPhone) Snapchat/12.0', null, '']) {
      expect(isLinkPreviewBot(ua)).toBe(false);
    }
  });
});

describe('ClickDeduplicator', () => {
  it('SET NX EX 600 sous `click:v1:<événement>:<hmac>` : un clic par (événement, cible, IP) sur la fenêtre', async () => {
    const redis = fakeRedis();
    const dedup = new ClickDeduplicator(redis as never, 'sel-serveur');
    expect(await dedup.shouldRecord(click('203.0.113.7'))).toBe(true);
    expect(await dedup.shouldRecord(click('203.0.113.7'))).toBe(false);
    expect(await dedup.shouldRecord(click('203.0.113.7', BROWSER, 'private'))).toBe(true);
    expect(await dedup.shouldRecord(click('203.0.113.8'))).toBe(true);
    expect(await dedup.shouldRecord({ ...click('203.0.113.7'), event: 'bot_click_full_analysis' })).toBe(true);
    const [key, value, ex, ttl, nx] = redis.set.mock.calls[0] ?? [];
    expect([value, ex, ttl, nx]).toEqual(['1', 'EX', 600, 'NX']);
    expect(key).toMatch(/^click:v1:bot_pro_click:[A-Za-z0-9_-]{32}$/);
    // IP jamais en clair ; empreinte dépendante du sel serveur.
    expect(key).not.toContain('203.0.113.7');
    expect(new ClickDeduplicator(null, 'autre-sel').keyFor(click('203.0.113.7'))).not.toBe(key);
  });

  it('robot d’aperçu : aucun appel Redis, jamais enregistré', async () => {
    const redis = fakeRedis();
    const dedup = new ClickDeduplicator(redis as never, 'sel');
    expect(await dedup.shouldRecord(click('203.0.113.7', 'TelegramBot (like TwitterBot)'))).toBe(false);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('Redis en panne ou trop lent : `false` sans lever (événement perdu)', async () => {
    const down = new ClickDeduplicator({ set: jest.fn(async () => Promise.reject(new Error('ECONNREFUSED'))) } as never, 'sel');
    await expect(down.shouldRecord(click('203.0.113.7'))).resolves.toBe(false);
    const slow = new ClickDeduplicator({ set: jest.fn(() => new Promise(() => undefined)) } as never, 'sel', { timeoutMs: 20 });
    await expect(slow.shouldRecord(click('203.0.113.7'))).resolves.toBe(false);
  });

  it('sans Redis : déduplication en mémoire avec expiration de la fenêtre', async () => {
    let now = 0;
    const dedup = new ClickDeduplicator(null, 'sel', { now: () => now });
    expect(await dedup.shouldRecord(click('203.0.113.7'))).toBe(true);
    expect(await dedup.shouldRecord(click('203.0.113.7'))).toBe(false);
    now = 600_001;
    expect(await dedup.shouldRecord(click('203.0.113.7'))).toBe(true);
  });
});
