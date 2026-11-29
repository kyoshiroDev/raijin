import { escapeHtml, htmlText, isTrustedHtml, telegramVisibleLength, trustedHtml } from './html';

describe('escapeHtml', () => {
  it('échappe & < > " et apostrophe', () => {
    expect(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;');
  });

  it('ré-échappe une entité déjà présente (affichée telle quelle)', () => {
    expect(escapeHtml('&amp;')).toBe('&amp;amp;');
  });
});

describe('TrustedHtml', () => {
  it('ne reconnaît que les fragments créés par trustedHtml', () => {
    expect(isTrustedHtml(trustedHtml('<b>x</b>'))).toBe(true);
    expect(isTrustedHtml({ html: '<b>x</b>' })).toBe(false);
    expect(isTrustedHtml(JSON.parse('{"html":"<script>"}'))).toBe(false);
    expect(htmlText('<i>').html).toBe('&lt;i&gt;');
  });
});

describe('telegramVisibleLength', () => {
  it('compte le texte visible : balises retirées, entités = 1 caractère', () => {
    expect(telegramVisibleLength('<b>ab</b>&amp;&lt;&#39;&#x41;')).toBe(6);
    expect(telegramVisibleLength('🛡')).toBe(2);
  });
});
