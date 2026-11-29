import { HOSTILE_TOKEN_NAMES } from '../testing/analysis-fixtures';
import { findForbiddenContent } from './content-policy';
import { cleanHostileText, hostileText } from './hostile-text';

const ENTITY_SAFE = /&(?!(?:amp|lt|gt|quot|#39);)/;

function graphemeCount(value: string): number {
  return Array.from(new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(value)).length;
}

describe('hostileText (noms de token malveillants)', () => {
  it.each(Object.entries(HOSTILE_TOKEN_NAMES))('%s : échappé, sans balise, ≤ 32 graphèmes, sans emoji', (_label, raw) => {
    const result = hostileText(raw);
    const html = result?.html ?? '';
    expect(html).not.toMatch(/[<>]/);
    expect(html).not.toMatch(ENTITY_SAFE);
    expect(graphemeCount(cleanHostileText(raw) ?? '')).toBeLessThanOrEqual(32);
    expect(findForbiddenContent(html).emojis).toEqual([]);
    expect(html).not.toMatch(/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\n\r]/);
  });

  it('<script> devient du texte inerte', () => {
    expect(hostileText(HOSTILE_TOKEN_NAMES.script)?.html).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('un lien <a href> ne produit aucune balise', () => {
    expect(hostileText(HOSTILE_TOKEN_NAMES.link)?.html).toBe('&lt;a href=&quot;https://evil.example/d…');
  });

  it('ne coupe jamais une entité : tronqué avant échappement', () => {
    const html = hostileText(HOSTILE_TOKEN_NAMES.entityEdge)?.html ?? '';
    expect(html).toBe(`${'A'.repeat(30)}&amp;…`);
  });

  it('500 caractères → 31 + ellipse', () => {
    expect(cleanHostileText(HOSTILE_TOKEN_NAMES.long)).toBe(`${'X'.repeat(31)}…`);
  });

  it('retire les emojis, y compris ceux qui imitent un verdict', () => {
    expect(cleanHostileText(HOSTILE_TOKEN_NAMES.emoji)).toBe('MOON GEM SAFE');
    expect(cleanHostileText(HOSTILE_TOKEN_NAMES.zwj)).toBe('Family Token');
  });

  it('retire les contrôles bidi (U+202E) et les retours à la ligne', () => {
    expect(cleanHostileText(HOSTILE_TOKEN_NAMES.rtl)).toBe('Safeneko Token');
    expect(cleanHostileText(HOSTILE_TOKEN_NAMES.newline)).toBe('Line1 <b>Line2</b> Line3');
  });

  it('réduit le texte « zalgo »', () => {
    expect(Array.from(cleanHostileText(HOSTILE_TOKEN_NAMES.zalgo) ?? '').length).toBeLessThanOrEqual(8);
  });

  it('renvoie null si rien de lisible ne reste', () => {
    expect(hostileText('🚀💰')).toBeNull();
    expect(hostileText('\u202e\u200b')).toBeNull();
    expect(hostileText(null)).toBeNull();
    expect(hostileText(42)).toBeNull();
  });

  it('garde les lettres non latines', () => {
    expect(cleanHostileText('雷神 Ráijīn')).toBe('雷神 Ráijīn');
  });
});
