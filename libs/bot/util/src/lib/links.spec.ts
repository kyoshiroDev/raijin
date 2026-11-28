import { BOT_FIXTURE_MINTS } from '../testing/analysis-fixtures';
import {
  buildAppPageUrl,
  buildBotDeepLink,
  buildFullAnalysisUrl,
  buildProRedirectUrl,
  buildSupergroupMessageLink,
  normalizeBaseUrl,
} from './links';

const MINT = BOT_FIXTURE_MINTS.safe;

describe('liens du bot', () => {
  it('Full analysis : /t/<mint> avec UTM telegram/bot/<type de chat>', () => {
    expect(buildFullAnalysisUrl('https://app.raijinshield.com/', MINT, 'group')).toBe(
      `https://app.raijinshield.com/t/${MINT}?utm_source=telegram&utm_medium=bot&utm_campaign=group`,
    );
  });

  it('refuse un mint invalide ou une URL de base douteuse', () => {
    expect(() => buildFullAnalysisUrl('https://app.raijinshield.com', '<script>', 'private')).toThrow();
    expect(() => normalizeBaseUrl('javascript:alert(1)')).toThrow();
    expect(() => normalizeBaseUrl('https://user:pw@app.raijinshield.com')).toThrow();
    expect(() => normalizeBaseUrl('https://app.raijinshield.com/?x=1')).toThrow();
  });

  it('pages de l’app et campagne ref_ (D1)', () => {
    expect(buildAppPageUrl('https://app.raijinshield.com', 'signup', 'ref_abcd')).toBe(
      'https://app.raijinshield.com/compte/inscription?utm_source=telegram&utm_medium=bot&utm_campaign=ref_abcd',
    );
    expect(() => buildAppPageUrl('https://app.raijinshield.com', 'login', 'ref_<x>' as `ref_${string}`)).toThrow();
  });

  it('bouton Pro : redirection fixe de l’API', () => {
    expect(buildProRedirectUrl('https://api.raijinshield.com', 'private')).toBe('https://api.raijinshield.com/api/v1/go/pro?c=private');
  });

  it('deep links', () => {
    expect(buildBotDeepLink('RaijinShieldBot', 'link_abc')).toBe('https://t.me/RaijinShieldBot?start=link_abc');
    expect(buildBotDeepLink('RaijinShieldBot', undefined, 'startgroup')).toBe('https://t.me/RaijinShieldBot?startgroup=true');
    expect(() => buildBotDeepLink('evil.com/x', 'a')).toThrow();
    expect(() => buildBotDeepLink('NotABotName', 'a')).toThrow();
    expect(() => buildBotDeepLink('RaijinShieldBot', 'a b')).toThrow();
  });

  it('lien vers un message de supergroupe', () => {
    expect(buildSupergroupMessageLink('-1001234567890', 42)).toBe('https://t.me/c/1234567890/42');
    expect(buildSupergroupMessageLink('-123456', 42)).toBeNull();
    expect(buildSupergroupMessageLink('123456', 42)).toBeNull();
  });
});
