import { describe, expect, it } from 'vitest';
import { buildTelegramBotUrl, normalizeBotUsername } from './telegram-links';

describe('normalizeBotUsername', () => {
  it('accepte un identifiant de bot, avec ou sans @', () => {
    expect(normalizeBotUsername('RaijinShieldBot')).toBe('RaijinShieldBot');
    expect(normalizeBotUsername(' @raijin_bot ')).toBe('raijin_bot');
  });

  it.each([
    undefined,
    null,
    '',
    'abc',
    'RaijinShield',
    '1raijinbot',
    'raijin-bot',
    'raijin/bot',
    'evil.example/bot',
    `a${'b'.repeat(31)}bot`,
  ])('refuse %s', (value) => {
    expect(normalizeBotUsername(value)).toBeNull();
  });
});

describe('buildTelegramBotUrl', () => {
  it('construit le deep link avec la charge utile de l’emplacement', () => {
    expect(buildTelegramBotUrl('RaijinShieldBot', 'landing-faq')).toBe(
      'https://t.me/RaijinShieldBot?start=ref_landing-faq',
    );
  });

  it('renvoie null sans bot configuré', () => {
    expect(buildTelegramBotUrl(undefined, 'landing-home')).toBeNull();
  });
});
