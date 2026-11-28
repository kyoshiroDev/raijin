import { inspect } from 'node:util';
import { BotConfigError, TELEGRAM_FAKE_API_ROOT, TELEGRAM_OFFICIAL_API_ROOT, loadBotConfig } from './bot-config';
import { SecretValue } from './secret-value';

// Valeurs factices au format attendu (aucune n'est un vrai secret).
const TOKEN = `123456789:${'T'.repeat(35)}`;
const SECRET = 'w'.repeat(64);
const SERVICE = 's'.repeat(64);
const SALT = 'l'.repeat(64);
const PROD = {
  NODE_ENV: 'production',
  TELEGRAM_BOT_TOKEN: TOKEN,
  TELEGRAM_WEBHOOK_SECRET: SECRET,
  BOT_WEBHOOK_URL: 'https://api.raijinshield.com/telegram/webhook',
  BOT_SERVICE_TOKEN: SERVICE,
  BOT_LOG_SALT: SALT,
  BOT_REDIS_URL: 'redis://raijin-bot:pw@raijin-redis:6379',
  RAIJIN_API_INTERNAL_URL: 'http://raijin-api:3000/api/v1',
};

function issues(env: Record<string, string>): readonly string[] {
  try {
    loadBotConfig(env);
  } catch (error) {
    if (error instanceof BotConfigError) return error.issues;
    throw error;
  }
  return [];
}

describe('loadBotConfig', () => {
  it('mode fake : aucun compte ni secret requis, faux serveur Bot API local', () => {
    const config = loadBotConfig({ BOT_TRANSPORT: 'fake' });
    expect(config.transport).toBe('fake');
    expect(config.telegram.apiRoot).toBe(TELEGRAM_FAKE_API_ROOT);
    expect(config.api.serviceToken).toBeNull();
    expect(config.redisUrl).toBeNull();
    expect(config.groupAnalysesPerHour).toBe(20);
    expect(config.telegram.username).toBe('RaijinShieldBot');
    expect(config.alertWorkerEnabled).toBe(true);
  });

  it('BOT_ALERT_WORKER=off : travailleur d’alertes désactivé ; valeur inconnue refusée', () => {
    expect(loadBotConfig({ BOT_TRANSPORT: 'fake', BOT_ALERT_WORKER: 'off' }).alertWorkerEnabled).toBe(false);
    expect(issues({ BOT_TRANSPORT: 'fake', BOT_ALERT_WORKER: 'maybe' }).some((issue) => issue.startsWith('BOT_ALERT_WORKER'))).toBe(true);
  });

  it('dev : polling par défaut, token requis', () => {
    expect(issues({})).toEqual([expect.stringContaining('TELEGRAM_BOT_TOKEN')]);
    expect(loadBotConfig({ TELEGRAM_BOT_TOKEN: TOKEN }).transport).toBe('polling');
  });

  it('production complète : webhook, racine officielle', () => {
    const config = loadBotConfig(PROD);
    expect(config.transport).toBe('webhook');
    expect(config.telegram.apiRoot).toBe(TELEGRAM_OFFICIAL_API_ROOT);
    expect(config.api.internalUrl).toBe('http://raijin-api:3000/api/v1');
  });

  it('production : refuse fake, une racine Bot API non officielle et les secrets manquants', () => {
    expect(issues({ ...PROD, BOT_TRANSPORT: 'fake' })).toEqual([expect.stringContaining('BOT_TRANSPORT')]);
    expect(issues({ ...PROD, TELEGRAM_API_ROOT: 'https://evil.example' })).toEqual([expect.stringContaining('TELEGRAM_API_ROOT')]);
    for (const name of ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'BOT_SERVICE_TOKEN', 'BOT_LOG_SALT', 'BOT_REDIS_URL'] as const) {
      expect(issues({ ...PROD, [name]: '' })).toEqual([expect.stringContaining(name)]);
    }
    expect(issues({ ...PROD, APP_URL: 'http://app.raijinshield.com' })).toEqual([expect.stringContaining('APP_URL')]);
  });

  it('webhook : secret et URL https requis', () => {
    const list = issues({ TELEGRAM_BOT_TOKEN: TOKEN, BOT_TRANSPORT: 'webhook' });
    expect(list.join(' ')).toContain('TELEGRAM_WEBHOOK_SECRET');
    expect(list.join(' ')).toContain('BOT_WEBHOOK_URL');
  });

  it('les erreurs ne contiennent jamais de valeur', () => {
    const leaked = `${TOKEN}!`;
    const list = issues({ TELEGRAM_BOT_TOKEN: leaked, TELEGRAM_WEBHOOK_SECRET: 'short secret', BOT_SERVICE_TOKEN: 'abc' });
    expect(list.length).toBeGreaterThan(0);
    const text = list.join(' ');
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('short secret');
  });

  it('valide les nombres et les URL', () => {
    expect(issues({ BOT_TRANSPORT: 'fake', BOT_ALERT_POLL_SECONDS: '1' }).join()).toContain('BOT_ALERT_POLL_SECONDS');
    expect(issues({ BOT_TRANSPORT: 'fake', RAIJIN_API_INTERNAL_URL: 'javascript:alert(1)' }).join()).toContain('RAIJIN_API_INTERNAL_URL');
    expect(issues({ BOT_TRANSPORT: 'fake', TELEGRAM_BOT_USERNAME: 'evil.com' }).join()).toContain('TELEGRAM_BOT_USERNAME');
  });
});

describe('SecretValue', () => {
  it('ne s’affiche jamais par accident', () => {
    const config = loadBotConfig(PROD);
    const dump = [JSON.stringify(config), String(config.telegram.token), `${config.api.serviceToken}`, inspect(config, { depth: 5 })].join(' ');
    for (const secret of [TOKEN, SECRET, SERVICE, SALT, 'raijin-bot:pw']) expect(dump).not.toContain(secret);
    expect(config.telegram.token.reveal()).toBe(TOKEN);
    expect(new SecretValue('x').toString()).toBe('[secret]');
  });
});
