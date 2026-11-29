import {
  FORMAT_TEXT_KEYS,
  HOSTILE_TOKEN_NAMES,
  buildAlertMessage,
  buildAnalysisCaption,
  findForbiddenContent,
  makeBotAlert,
  makeBotAnalysis,
  telegramVisibleLength,
  trustedHtml,
  type BotTranslate,
} from '@raijin/bot-util';
import { ALERT_TYPES, BOT_LANGS } from '@raijin/shared-contracts';
import { BOT_GROUP_COMMANDS, BOT_PRIVATE_COMMANDS, botCommands, botDescriptions } from './commands';
import en from './en.json';
import fr from './fr.json';
import { allTextKeys, botLangFromLanguageCode, isBotTextKey, t, template, tPlain, translator } from './translate';

const CATALOGS = { en: en as Record<string, string>, fr: fr as Record<string, string> };
const ALLOWED_TAGS = new Set(['b', 'i', 'code', 'a']);

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map((match) => match[1] ?? '').sort();
}

// Contrôle à la compilation : toutes les clés des formateurs de bot-util existent.
const formatTranslate: BotTranslate = translator('en');

describe('catalogues en.json / fr.json', () => {
  it('mêmes clés, aucune valeur vide', () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort());
    for (const lang of BOT_LANGS) for (const value of Object.values(CATALOGS[lang])) expect(value.trim().length).toBeGreaterThan(0);
  });

  it('mêmes paramètres dans les deux langues', () => {
    for (const key of allTextKeys()) expect(placeholders(template('fr', key))).toEqual(placeholders(template('en', key)));
  });

  it('toutes les clés des formateurs (légende, alertes) existent', () => {
    expect(FORMAT_TEXT_KEYS.filter((key) => !isBotTextKey(key))).toEqual([]);
    expect(typeof formatTranslate).toBe('function');
  });

  it.each(BOT_LANGS)('%s : seuls 🛡 ⚠️ ⛔ • et aucun mot interdit (gem, moon, x10, achète…)', (lang) => {
    for (const [key, value] of Object.entries(CATALOGS[lang])) {
      expect({ key, ...findForbiddenContent(value) }).toEqual({ key, emojis: [], words: [] });
    }
  });

  it.each(BOT_LANGS)('%s : HTML limité à b, i, code, a, balises fermées, aucune entité', (lang) => {
    for (const [key, value] of Object.entries(CATALOGS[lang])) {
      const tags = [...value.matchAll(/<(\/?)([a-z-]+)[^>]*>/g)];
      for (const [, , name] of tags) expect({ key, tag: name, allowed: ALLOWED_TAGS.has(name ?? '') }).toEqual({ key, tag: name, allowed: true });
      const opened = tags.filter(([, slash]) => slash === '').length;
      expect({ key, balanced: opened * 2 === tags.length }).toEqual({ key, balanced: true });
      expect({ key, entity: /&/.test(value) }).toEqual({ key, entity: false });
    }
  });

  it.each(BOT_LANGS)('%s : nom de marque « Raijin Shield » / « Raijin », jamais collé ni avec trait d’union', (lang) => {
    for (const value of Object.values(CATALOGS[lang])) expect(value).not.toMatch(/RaijinShield|Raijin-Shield/);
  });

  it('textes bruts (boutons, commandes, descriptions, réponses de bouton) sans HTML', () => {
    const plain = allTextKeys().filter((candidate) => /^(button|commands|bot|callback)\./.test(candidate) || candidate === 'link.confirm_expired');
    for (const key of plain) {
      // Seul paramètre d'un libellé : l'e-mail masqué du bouton « Confirmer la liaison à … ».
      for (const lang of BOT_LANGS) expect(() => tPlain(lang, key, { email: 'g•••@gmail.com' })).not.toThrow();
    }
    expect(tPlain('fr', 'button.link_confirm', { email: 'g•••@gmail.com' })).toBe('Confirmer la liaison à g•••@gmail.com');
    // Demande de confirmation : invitation à annuler si l'adresse n'est pas la sienne (EN/FR), e-mail échappé.
    expect(t('fr', 'link.confirm', { email: '<i>x</i>' })).toContain('<b>&lt;i&gt;x&lt;/i&gt;</b>');
    expect(t('fr', 'link.confirm', { email: 'g•••@gmail.com' })).toMatch(/\nCe n’est pas ton adresse \? Appuie sur Annuler\.$/);
    expect(t('en', 'link.confirm', { email: 'g•••@gmail.com' })).toMatch(/\nNot your address\? Tap Cancel\.$/);
    expect(tPlain('en', 'button.link_cancel')).toBe('Cancel');
  });

  it('avertissement obligatoire', () => {
    expect(t('en', 'caption.disclaimer')).toBe('Risk analysis, not investment advice.');
    expect(t('fr', 'caption.disclaimer')).toBe('Analyse de risque, pas un conseil en investissement.');
    for (const key of ['start.welcome', 'pro.text', 'help.private', 'help.group', 'group.welcome'] as const) {
      expect(t('en', key, { limit: 5 })).toContain('not investment advice');
      expect(t('fr', key, { limit: 5 })).toContain('pas un conseil en investissement');
    }
  });

  it('accueil de groupe en 3 lignes', () => {
    for (const lang of BOT_LANGS) expect(t(lang, 'group.welcome').split('\n')).toHaveLength(3);
  });
});

describe('t() et tPlain()', () => {
  it('échappe les paramètres chaîne et nombre', () => {
    expect(t('en', 'watch.list_header', { count: '<b>9</b>' })).toBe('<b>Your watched tokens (&lt;b&gt;9&lt;/b&gt;)</b>');
    expect(t('fr', 'scan.group_limit', { limit: 20 })).toContain('limite de 20 analyses');
  });

  it('insère un TrustedHtml tel quel', () => {
    expect(t('en', 'caption.reason_line', { reason: trustedHtml('<i>x</i>') })).toBe('• <i>x</i>');
  });

  it('échappe les guillemets dans un attribut href', () => {
    expect(t('en', 'scan.already_scanned_link', { minutes: 3, url: 'https://t.me/c/1/2" onclick="x' })).toContain(
      'href="https://t.me/c/1/2&quot; onclick=&quot;x"',
    );
  });

  it('paramètre manquant → erreur', () => {
    expect(() => t('en', 'scan.group_limit')).toThrow('Paramètre manquant');
  });

  it('tPlain refuse un gabarit HTML et un TrustedHtml', () => {
    expect(() => tPlain('en', 'start.welcome')).toThrow();
    expect(() => tPlain('en', 'scan.group_limit', { limit: trustedHtml('1') })).toThrow();
    expect(tPlain('fr', 'button.full_analysis')).toBe('Analyse complète');
  });
});

describe('langue', () => {
  it.each([
    ['fr', 'fr'],
    ['fr-CA', 'fr'],
    ['FR', 'fr'],
    ['en', 'en'],
    ['de', 'en'],
    [undefined, 'en'],
    [null, 'en'],
  ] as const)('language_code %p → %s', (code, lang) => {
    expect(botLangFromLanguageCode(code)).toBe(lang);
  });
});

describe('setMyCommands et descriptions', () => {
  it.each(BOT_LANGS)('%s : commandes valides (1 à 32 car. a-z0-9_, description 1 à 256)', (lang) => {
    for (const scope of ['private', 'group'] as const) {
      const commands = botCommands(lang, scope);
      expect(commands.map((command) => command.command)).toEqual([...(scope === 'private' ? BOT_PRIVATE_COMMANDS : BOT_GROUP_COMMANDS)]);
      for (const { command, description } of commands) {
        expect(command).toMatch(/^[a-z0-9_]{1,32}$/);
        expect(description.length).toBeGreaterThanOrEqual(1);
        expect(description.length).toBeLessThanOrEqual(256);
      }
    }
  });

  it.each(BOT_LANGS)('%s : description ≤ 512, description courte ≤ 120', (lang) => {
    const { description, shortDescription } = botDescriptions(lang);
    expect(description.length).toBeLessThanOrEqual(512);
    expect(shortDescription.length).toBeLessThanOrEqual(120);
  });
});

describe('légende et alertes avec les vrais textes', () => {
  it('légende Prudence en anglais', () => {
    expect(buildAnalysisCaption({ analysis: makeBotAnalysis({ verdict: 'warn' }), lang: 'en', t: translator('en') })).toBe(
      [
        '<b>⚠️ CAUTION</b>',
        'Bonk Test ($BONKT) · <code>EF3m…zBTR</code>',
        '• The top 10 wallets hold a large share of the supply.',
        '• Metadata can still change (name, logo).',
        'Liquidity $48K · Age 6h · Top10 41%',
        '<i>Risk analysis, not investment advice.</i>',
      ].join('\n'),
    );
  });

  it('légende Danger en français, dégradée', () => {
    const analysis = makeBotAnalysis({ verdict: 'danger', checks: { rugcheck: { status: 'unavailable', reasonCodes: ['DATA_UNAVAILABLE'] } } });
    expect(buildAnalysisCaption({ analysis, lang: 'fr', t: translator('fr') }).split('\n')).toEqual([
      '<b>⛔ DANGER</b>',
      'Bonk Test ($BONKT) · <code>3zfy…NRCH</code>',
      '• Autorité de mint encore active : le créateur peut imprimer des tokens à volonté.',
      '• Liquidité faible : revendre peut faire chuter le prix.',
      '• LP ni brûlée ni verrouillée : elle peut être retirée.',
      'Liquidité 48k$ · Âge 6 h · Top10 41 %',
      'Résultat partiel, source indisponible : RugCheck.',
      '<i>Analyse de risque, pas un conseil en investissement.</i>',
    ]);
  });

  it('légende Sain : rappel du risque', () => {
    expect(buildAnalysisCaption({ analysis: makeBotAnalysis({ verdict: 'safe' }), lang: 'fr', t: translator('fr') })).toContain(
      '• Aucun signal de risque détecté. Ça ne veut pas dire zéro risque.',
    );
  });

  describe.each(BOT_LANGS)('%s : noms de token malveillants', (lang) => {
    it.each(Object.entries(HOSTILE_TOKEN_NAMES))('%s', (_label, name) => {
      const caption = buildAnalysisCaption({ analysis: makeBotAnalysis({ verdict: 'danger', name, symbol: name }), lang, t: translator(lang) });
      const lines = caption.split('\n');
      // Le verdict reste la première ligne et le nom ne peut ni l'imiter ni ajouter de ligne.
      expect(lines[0]).toBe('<b>⛔ DANGER</b>');
      expect(lines).toHaveLength(7);
      expect(caption.replace(/<\/?(?:b|i|code)>/g, '')).not.toMatch(/[<>]/);
      expect(caption).not.toMatch(/&(?!(?:amp|lt|gt|quot|#39);)/);
      expect(findForbiddenContent(caption).emojis).toEqual([]);
      expect(telegramVisibleLength(caption)).toBeLessThanOrEqual(1024);
    });
  });

  it.each(BOT_LANGS)('%s : messages d’alerte de chaque type', (lang) => {
    for (const type of ALERT_TYPES) {
      for (const delayed of [true, false]) {
        const message = buildAlertMessage({ alert: makeBotAlert(type), delayed, lang, t: translator(lang) });
        expect(findForbiddenContent(message)).toEqual({ emojis: [], words: [] });
        expect(message.includes(t(lang, 'alert.delayed_notice'))).toBe(delayed);
      }
    }
    expect(buildAlertMessage({ alert: makeBotAlert('holder_sold'), delayed: false, lang: 'fr', t: translator('fr') })).toContain(
      'Le wallet <code>92sz…s8Fo</code> a cédé 86 % de sa position (8,4 % → 1,2 % de l’offre).',
    );
  });
});
