import { BOT_FIXTURE_MINTS } from '../testing/analysis-fixtures';
import { encodeCallbackData, encodeLinkCallbackData, parseCallbackData, parseLinkCallbackData } from './callback-data';

const MINT = BOT_FIXTURE_MINTS.danger;

describe('callback data', () => {
  it('aller-retour watch et rescan, ≤ 64 octets', () => {
    for (const action of ['watch', 'rescan'] as const) {
      const data = encodeCallbackData({ action, mint: MINT });
      expect(new TextEncoder().encode(data).length).toBeLessThanOrEqual(64);
      expect(parseCallbackData(data)).toEqual({ action, mint: MINT });
    }
    expect(encodeCallbackData({ action: 'watch', mint: MINT })).toBe(`w:${MINT}`);
  });

  it('refuse un mint invalide à l’encodage', () => {
    expect(() => encodeCallbackData({ action: 'watch', mint: 'nope' })).toThrow();
  });

  it.each([undefined, 42, '', 'w:', 'x:' + MINT, 'w:nope', 'ww:' + MINT, `w:${MINT}<script>`, 'w:' + 'A'.repeat(70)])('refuse %p', (data) => {
    expect(parseCallbackData(data)).toBeNull();
  });
});

describe('callback data de confirmation de liaison', () => {
  const NONCE = 'AbCdEfGhIjKlMnOpQr_-12';

  it('aller-retour confirmer et annuler, jamais lu comme un bouton de token', () => {
    expect(encodeLinkCallbackData({ action: 'link_confirm', nonce: NONCE })).toBe(`l:${NONCE}`);
    for (const action of ['link_confirm', 'link_cancel'] as const) {
      const data = encodeLinkCallbackData({ action, nonce: NONCE });
      expect(parseLinkCallbackData(data)).toEqual({ action, nonce: NONCE });
      expect(parseCallbackData(data)).toBeNull();
    }
    expect(parseLinkCallbackData(`w:${MINT}`)).toBeNull();
  });

  it('refuse un jeton invalide à l’encodage', () => {
    expect(() => encodeLinkCallbackData({ action: 'link_confirm', nonce: 'court' })).toThrow();
  });

  it.each([undefined, 7, '', 'l:', `x:${NONCE}`, `l:${NONCE}x`, `l:${NONCE.slice(1)}<`, `ll${NONCE}`])('refuse %p', (data) => {
    expect(parseLinkCallbackData(data)).toBeNull();
  });
});
