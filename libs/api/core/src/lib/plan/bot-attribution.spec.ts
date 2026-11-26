import { isBotAttributedConversion } from './bot-attribution';

const CONVERTED = new Date('2026-11-22T10:00:00.000Z');

describe('isBotAttributedConversion', () => {
  it('inscription venue du bot (utm_source=telegram, casse et espaces ignorés)', () => {
    expect(isBotAttributedConversion({ utmSource: 'telegram', telegramLinkedAt: null, convertedAt: CONVERTED })).toBe(true);
    expect(isBotAttributedConversion({ utmSource: ' Telegram ', telegramLinkedAt: undefined, convertedAt: CONVERTED })).toBe(true);
  });

  it('compte lié avant (ou au moment de) la conversion', () => {
    expect(isBotAttributedConversion({ utmSource: 'google', telegramLinkedAt: new Date(CONVERTED.getTime() - 1_000), convertedAt: CONVERTED })).toBe(true);
    expect(isBotAttributedConversion({ utmSource: null, telegramLinkedAt: CONVERTED, convertedAt: CONVERTED })).toBe(true);
  });

  it('liaison postérieure ou aucune trace du bot : non attribuée', () => {
    expect(isBotAttributedConversion({ utmSource: null, telegramLinkedAt: new Date(CONVERTED.getTime() + 1_000), convertedAt: CONVERTED })).toBe(false);
    expect(isBotAttributedConversion({ utmSource: 'telegram-ads', telegramLinkedAt: null, convertedAt: CONVERTED })).toBe(false);
    expect(isBotAttributedConversion({ utmSource: undefined, telegramLinkedAt: null, convertedAt: CONVERTED })).toBe(false);
  });
});
