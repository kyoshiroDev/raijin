import { BOT_FIXTURE_MINTS, HOSTILE_TOKEN_NAMES, makeBotAlert, makeBotAnalysis } from '../testing/analysis-fixtures';
import { buildAlertMessage } from './alert-message';
import { buildAnalysisCaption, selectReasonCodes, unavailableSourceNames } from './caption';
import { escapeHtml, isTrustedHtml, telegramVisibleLength } from './html';
import type { BotTranslate, TextParams } from './text-keys';

/** Traduction factice : `[clé a=valeur]`, paramètres échappés comme le vrai `t()`. */
const stub: BotTranslate = (key: string, params?: TextParams) => {
  const rendered = Object.entries(params ?? {})
    .map(([name, value]) => `${name}=${isTrustedHtml(value) ? value.html : escapeHtml(String(value))}`)
    .join(' ');
  return rendered ? `[${key} ${rendered}]` : `[${key}]`;
};

describe('selectReasonCodes', () => {
  it('danger d’abord, puis warn, 3 au plus, sans DATA_UNAVAILABLE', () => {
    const analysis = makeBotAnalysis({
      verdict: 'danger',
      checks: { rugcheck: { status: 'unavailable', reasonCodes: ['DATA_UNAVAILABLE'] } },
    });
    expect(selectReasonCodes(analysis)).toEqual(['MINT_AUTHORITY_ACTIVE', 'LIQUIDITY_LOW', 'LP_NOT_BURNED_OR_LOCKED']);
    expect(unavailableSourceNames(analysis)).toEqual(['RugCheck']);
  });
});

describe('buildAnalysisCaption', () => {
  it('structure : verdict en gras, nom, raisons, chiffres, avertissement', () => {
    const caption = buildAnalysisCaption({ analysis: makeBotAnalysis({ verdict: 'warn' }), lang: 'en', t: stub });
    const lines = caption.split('\n');
    expect(lines[0]).toBe('<b>[verdict.warn]</b>');
    expect(lines[1]).toBe('[caption.token_line name=Bonk Test symbol=BONKT address=EF3m…zBTR]');
    expect(lines.slice(2, 4)).toEqual([
      '[caption.reason_line reason=[reason.TOP10_CONCENTRATION_HIGH]]',
      '[caption.reason_line reason=[reason.METADATA_MUTABLE]]',
    ]);
    expect(lines[4]).toBe(
      '[caption.liquidity value=[unit.usd value=48K]] · [caption.age value=[unit.hours value=6]] · [caption.top10 value=[unit.percent value=41]]',
    );
    expect(lines.at(-1)).toBe('<i>[caption.disclaimer]</i>');
  });

  it('Sain sans raison : rappel « pas zéro risque »', () => {
    const caption = buildAnalysisCaption({ analysis: makeBotAnalysis({ verdict: 'safe' }), lang: 'fr', t: stub });
    expect(caption).toContain('[caption.no_reason]');
  });

  it('résultat dégradé : mention des sources indisponibles', () => {
    const analysis = makeBotAnalysis({ checks: { sell_simulation: { status: 'unavailable', reasonCodes: ['DATA_UNAVAILABLE'] } } });
    expect(buildAnalysisCaption({ analysis, lang: 'en', t: stub })).toContain('[caption.degraded sources=Jupiter]');
  });

  it('chiffres absents : ligne omise ; nom et symbole absents : repli', () => {
    const analysis = makeBotAnalysis({ liquidityUsd: null, tokenAgeDays: null, top10Pct: null, name: null, symbol: null });
    const caption = buildAnalysisCaption({ analysis, lang: 'en', t: stub });
    expect(caption).not.toContain('caption.liquidity');
    expect(caption).toContain('[caption.token_line_no_symbol name=[caption.unknown_token] address=EF3m…zBTR]');
  });

  it.each(Object.entries(HOSTILE_TOKEN_NAMES))('nom hostile %s : aucune balise injectée', (_label, name) => {
    const caption = buildAnalysisCaption({ analysis: makeBotAnalysis({ name, symbol: name }), lang: 'en', t: stub });
    const withoutOwnTags = caption.replace(/<\/?(?:b|i)>/g, '');
    expect(withoutOwnTags).not.toMatch(/[<>]/);
    expect(caption).not.toMatch(/&(?!(?:amp|lt|gt|quot|#39);)/);
    expect(telegramVisibleLength(caption)).toBeLessThanOrEqual(1024);
  });

  it('borne à 1024 caractères visibles en retirant des raisons', () => {
    const long: BotTranslate = (key, params) => (key.startsWith('reason.') ? 'R'.repeat(300) : stub(key, params));
    const caption = buildAnalysisCaption({ analysis: makeBotAnalysis({ verdict: 'danger' }), lang: 'en', t: long });
    expect(telegramVisibleLength(caption)).toBeLessThanOrEqual(1024);
    expect(caption.split('R'.repeat(300)).length - 1).toBe(2);
  });
});

describe('buildAlertMessage', () => {
  it('verdict dégradé, Gratuit : mention de retard', () => {
    const message = buildAlertMessage({ alert: makeBotAlert('verdict_degraded'), delayed: true, lang: 'en', t: stub });
    expect(message.split('\n')).toEqual([
      '<b>[alert.severity.danger] [alert.title.verdict_degraded]</b>',
      `[caption.token_line name=Bonk Test symbol=BONKT address=${BOT_FIXTURE_MINTS.danger.slice(0, 4)}…${BOT_FIXTURE_MINTS.danger.slice(-4)}]`,
      '[alert.verdict_change from=[verdict.warn] to=[verdict.danger]]',
      '[caption.reason_line reason=[reason.MINT_AUTHORITY_ACTIVE]]',
      '[caption.reason_line reason=[reason.LIQUIDITY_REMOVED]]',
      '<i>[alert.delayed_notice]</i>',
      '<i>[caption.disclaimer]</i>',
    ]);
  });

  it('Pro : pas de mention de retard ; chaque type a son détail', () => {
    for (const type of ['lp_removed', 'mint_reactivated', 'freeze_reactivated', 'holder_sold'] as const) {
      const message = buildAlertMessage({ alert: makeBotAlert(type), delayed: false, lang: 'fr', t: stub });
      expect(message).not.toContain('alert.delayed_notice');
      expect(message).toContain(`[alert.title.${type}]`);
    }
    expect(buildAlertMessage({ alert: makeBotAlert('lp_removed'), delayed: false, lang: 'fr', t: stub })).toContain(
      '[alert.lp_removed_amounts before=[unit.usd value=120k] after=[unit.usd value=33k]]',
    );
  });

  it('nom de token hostile échappé dans l’alerte', () => {
    const alert = makeBotAlert('mint_reactivated', {
      token: { mint: BOT_FIXTURE_MINTS.danger, name: HOSTILE_TOKEN_NAMES.script, symbol: null, decimals: 6, tokenProgram: 'spl-token', untrusted: true },
    });
    const message = buildAlertMessage({ alert, delayed: false, lang: 'en', t: stub });
    expect(message).toContain('&lt;script&gt;');
    expect(message).not.toContain('<script>');
  });
});
