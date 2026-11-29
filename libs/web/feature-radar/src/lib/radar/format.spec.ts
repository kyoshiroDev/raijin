import { findForbiddenRadarWords } from '@raijin/shared-contracts';
import { fakeRadarAssessment, fakeRadarChecks, fakeRadarItem } from '@raijin/web-data-access';
import {
  RADAR_KEY_CHECK_LABELS,
  VERDICT_FILTERS,
  coverageText,
  dexLabel,
  formatRelative,
  keyChecks,
  originText,
  pendingText,
  rugcheckTokenUrl,
  tokenLabel,
  troubledSourcesText,
} from './format';

const NOW = Date.parse('2026-11-26T10:00:00.000Z');

describe('format du radar', () => {
  it('durées relatives courtes', () => {
    expect(formatRelative('2026-11-26T09:59:40.000Z', NOW)).toBe('à l’instant');
    expect(formatRelative('2026-11-26T09:48:00.000Z', NOW)).toBe('il y a 12\u00a0min');
    expect(formatRelative('2026-11-26T07:00:00.000Z', NOW)).toBe('il y a 3\u00a0h');
    expect(formatRelative('pas une date', NOW)).toBe('');
  });

  it('nom, provenance et DEX', () => {
    const item = fakeRadarItem(0);
    expect(tokenLabel({ name: null, symbol: null }, item.mint)).toBe('EKpQ…zcjm');
    expect(originText(item)).toBe('Profil DexScreener · PumpSwap');
    expect(dexLabel('pumpfun')).toContain('pump.fun');
    expect(dexLabel('inconnu')).toBe('inconnu');
  });

  it('contrôles clés : icône + mot, « Non vérifié » toujours avec son motif', () => {
    const checks = keyChecks(
      fakeRadarAssessment(
        'warn',
        fakeRadarChecks({
          mint_authority: { status: 'danger', unverifiedReason: null, reasonCodes: [] },
          rugcheck: { status: 'unverified', unverifiedReason: 'source_unavailable', reasonCodes: [] },
        }),
      ),
    );
    expect(checks.map((c) => c.id)).toEqual(['mint_authority', 'freeze_authority', 'liquidity', 'holder_concentration', 'rugcheck']);
    expect(checks[0]).toMatchObject({ statusLabel: 'Danger', icon: 'danger', reason: null });
    expect(checks[4]).toMatchObject({ statusLabel: 'Non vérifié', icon: 'unavailable', reason: 'Source indisponible' });
  });

  it('sans verdict : les 5 contrôles sont « Non vérifié », rien n’est deviné', () => {
    const waiting = keyChecks({ status: 'pending', reason: 'awaiting_checks' });
    expect(waiting.every((c) => c.status === 'unverified' && c.reason === 'Contrôle en attente')).toBe(true);
    const down = keyChecks({ status: 'pending', reason: 'source_unavailable' });
    expect(down.every((c) => c.reason === 'Source indisponible')).toBe(true);
  });

  it('textes du radar sans vocabulaire interdit', () => {
    const texts = [
      ...Object.values(RADAR_KEY_CHECK_LABELS),
      ...VERDICT_FILTERS.map((f) => f.label),
      pendingText('awaiting_checks'),
      pendingText('source_unavailable'),
      pendingText('budget'),
      coverageText(8),
      troubledSourcesText([{ id: 'rugcheck', state: 'down' }, { id: 'dexscreener', state: 'degraded' }]),
      troubledSourcesText([]),
    ];
    expect(findForbiddenRadarWords(texts.join(' \n '))).toEqual([]);
    expect(coverageText(8)).toBe('8 contrôles sur 9');
  });

  it('lien RugCheck reconstruit depuis le mint validé, null sinon', () => {
    const item = fakeRadarItem(0);
    expect(rugcheckTokenUrl(item.mint)).toBe(`https://rugcheck.xyz/tokens/${item.mint}`);
    for (const bad of ['', 'abc', '../../evil', `${item.mint}?x=1`, 'javascript:alert(1)', '0OIl'.repeat(10)]) {
      expect(rugcheckTokenUrl(bad)).toBeNull();
    }
  });
});
