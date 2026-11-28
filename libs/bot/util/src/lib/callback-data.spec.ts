import { BOT_FIXTURE_MINTS } from '../testing/analysis-fixtures';
import { encodeCallbackData, parseCallbackData } from './callback-data';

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
