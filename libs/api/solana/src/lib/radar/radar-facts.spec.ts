import { RISK_FACTS_VERSION, type RiskFacts } from '@raijin/shared-contracts';
import type { DexPair } from '../clients/dexscreener';
import type { RugCheckReport } from '../clients/rugcheck';
import { loadFixture } from '../testing/fixture-fetch';
import { buildRadarItem, pendingRadarAssessment, toRadarAssessment } from './radar-assessment';
import { buildRadarMintAccountFacts, buildRadarPool, buildRadarToken, mainPair, readAuthority, readToken2022Extensions } from './radar-facts';

const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const T22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const ADDR = '2apBGMsS6ti9RyF5TwQTDswXBWskiJP2LD4cUEDqYJjk';
const MINT = '7VQWUya2Rb8dSVqq6eRn3qLQ9WFyaxnYqgamuyrspump';
const NOW = Date.parse('2026-11-26T06:00:00.000Z');

const EMPTY_EXTENSIONS = { permanentDelegate: null, transferHook: null, nonTransferable: false, transferFeeConfig: null };

function report(partial: Partial<RugCheckReport>): RugCheckReport {
  return { complete: true, ...partial } as RugCheckReport;
}

/** Rapport RugCheck enregistré (fixture), passé tel quel au type du client. */
function recorded(name: string): RugCheckReport {
  return { ...(loadFixture('rugcheck', name).body as object), complete: true } as RugCheckReport;
}

describe('autorités d’après RugCheck : clé absente ≠ null', () => {
  it.each([
    ['clé présente à null → révoquée', { mintAuthority: null }, false],
    ['adresse valide → active', { mintAuthority: ADDR }, true],
    ['programme système → révoquée', { mintAuthority: '11111111111111111111111111111111' }, false],
    ['clé absente → inconnue', {}, null],
    ['texte invalide → inconnue', { mintAuthority: '<script>' }, null],
    ['type inattendu → inconnue', { mintAuthority: 42 }, null],
  ])('%s', (_name, record, expected) => {
    expect(readAuthority(record, 'mintAuthority')).toBe(expected);
  });

  it('SPL : autorités révoquées, extensions neutres', () => {
    expect(buildRadarMintAccountFacts(report({ tokenProgram: SPL, token: { mintAuthority: null, freezeAuthority: null } }))).toEqual({
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      tokenProgram: 'spl-token',
      extensions: { transferFeeBps: null, permanentDelegate: false, transferHook: false, nonTransferable: false },
    });
  });

  it.each([
    ['rapport absent', null],
    ['résumé (rapport partiel)', { ...report({ tokenProgram: SPL, token: { mintAuthority: null, freezeAuthority: null } }), complete: false }],
    ['objet token absent', report({ tokenProgram: SPL })],
    ['freezeAuthority absente', report({ tokenProgram: SPL, token: { mintAuthority: null } })],
    ['mintAuthority absente', report({ tokenProgram: SPL, token: { freezeAuthority: null } })],
    ['programme inconnu', report({ tokenProgram: 'Autre', token: { mintAuthority: null, freezeAuthority: null } })],
    ['programme absent', report({ token: { mintAuthority: null, freezeAuthority: null } })],
    ['Token-2022 sans token_extensions', report({ tokenProgram: T22, token: { mintAuthority: null, freezeAuthority: null } })],
    ['Token-2022, token_extensions à null', report({ tokenProgram: T22, token: { mintAuthority: null, freezeAuthority: null }, token_extensions: null })],
  ])('%s → mintAccount null (pas de verdict, D1)', (_name, value) => {
    expect(buildRadarMintAccountFacts(value as RugCheckReport | null)).toBeNull();
  });

  it('fixtures : USDC (SPL, autorités actives), PYUSD (délégué permanent, frais 0), mint-active (Token-2022 sans extensions)', () => {
    expect(buildRadarMintAccountFacts(recorded('usdc.report'))).toMatchObject({ mintAuthorityActive: true, freezeAuthorityActive: true, tokenProgram: 'spl-token' });
    expect(buildRadarMintAccountFacts(recorded('pyusd.report'))).toEqual({
      mintAuthorityActive: true,
      freezeAuthorityActive: true,
      tokenProgram: 'token-2022',
      extensions: { transferFeeBps: 0, permanentDelegate: true, transferHook: false, nonTransferable: false },
    });
    expect(buildRadarMintAccountFacts(recorded('mint-active.report'))).toBeNull();
    // BONK : rapport sans objet `token` dans la fixture → inconnu, jamais « révoqué ».
    expect(buildRadarMintAccountFacts(recorded('bonk.report'))).toBeNull();
  });
});

describe('extensions Token-2022 d’après RugCheck', () => {
  it('toutes neutres', () => {
    expect(readToken2022Extensions(EMPTY_EXTENSIONS)).toEqual({ transferFeeBps: null, permanentDelegate: false, transferHook: false, nonTransferable: false });
  });

  it('frais (barème le plus élevé), délégué, hook actif, non transférable', () => {
    expect(
      readToken2022Extensions({
        permanentDelegate: { delegate: ADDR },
        transferHook: { authority: ADDR, programId: ADDR },
        nonTransferable: true,
        transferFeeConfig: { olderTransferFee: { transferFeeBasisPoints: 300 }, newerTransferFee: { transferFeeBasisPoints: 9_000 } },
      }),
    ).toEqual({ transferFeeBps: 9_000, permanentDelegate: true, transferHook: true, nonTransferable: true });
    expect(readToken2022Extensions({ ...EMPTY_EXTENSIONS, nonTransferable: {} })?.nonTransferable).toBe(true);
    expect(readToken2022Extensions({ ...EMPTY_EXTENSIONS, transferFeeConfig: { newerTransferFee: { transferFeeBasisPoints: 50 } } })?.transferFeeBps).toBe(50);
    expect(readToken2022Extensions({ ...EMPTY_EXTENSIONS, permanentDelegate: { delegate: null } })?.permanentDelegate).toBe(false);
  });

  it.each([
    ['clé requise absente', { permanentDelegate: null, transferHook: null, nonTransferable: false }],
    ['frais : barèmes illisibles', { ...EMPTY_EXTENSIONS, transferFeeConfig: { newerTransferFee: { transferFeeBasisPoints: 'beaucoup' } } }],
    ['frais : forme inattendue', { ...EMPTY_EXTENSIONS, transferFeeConfig: 'oui' }],
    ['délégué : forme inattendue', { ...EMPTY_EXTENSIONS, permanentDelegate: ADDR }],
    ['hook : forme inattendue', { ...EMPTY_EXTENSIONS, transferHook: [] }],
    ['non transférable : forme inattendue', { ...EMPTY_EXTENSIONS, nonTransferable: 'non' }],
    ['tableau', []],
  ])('%s → inconnues (null)', (_name, value) => {
    expect(readToken2022Extensions(value as never)).toBeNull();
  });
});

describe('paire, token et ligne', () => {
  const pair = (partial: Partial<DexPair>): DexPair =>
    ({
      chainId: 'solana',
      dexId: 'pumpswap',
      pairAddress: 'CDNJWZV4tyc9WzzrmTAeXkt5xBozknoRPVcxh5SMT8RH',
      baseToken: { address: MINT, name: 'Nom', symbol: 'SYM' },
      quoteToken: { address: 'So11111111111111111111111111111111111111112' },
      ...partial,
    }) as DexPair;

  it('paire principale : plus grosse liquidité, ignore les paires d’autres tokens', () => {
    const small = pair({ liquidity: { usd: 10 } });
    const big = pair({ pairAddress: '4UpaRmJyr6B3afu6Eu1qwxWmottK8ZB6dKvAvf7w6tRS', liquidity: { usd: 1_000 } });
    const other = pair({ baseToken: { address: ADDR }, liquidity: { usd: 1e9 } });
    expect(mainPair(MINT, [small, other, big])).toBe(big);
    expect(mainPair(MINT, [other])).toBeNull();
    expect(mainPair(MINT, null)).toBeNull();
  });

  it('paire sans DEX lisible : libellé neutre', () => {
    expect(buildRadarPool(pair({ dexId: '​​' }), NOW)?.dexId).toBe('inconnu');
    expect(buildRadarPool(null, NOW)).toBeNull();
  });

  it('token : repli RugCheck pour le nom, décimales bornées', () => {
    const digest = { metadata: { name: 'Repli', symbol: 'RPL', mutable: false } } as never;
    expect(buildRadarToken(MINT, null, report({ tokenProgram: SPL, token: { decimals: 300 } }), digest)).toEqual({
      mint: MINT,
      name: 'Repli',
      symbol: 'RPL',
      decimals: null,
      tokenProgram: 'spl-token',
      untrusted: true,
    });
    expect(buildRadarToken(MINT, null, null, null)).toEqual({ mint: MINT, name: null, symbol: null, decimals: null, tokenProgram: null, untrusted: true });
  });

  it('verdict : motif de l’attente au choix, ligne refusée si le mint ne correspond pas', () => {
    const facts: RiskFacts = {
      version: RISK_FACTS_VERSION,
      mint: MINT,
      observedAt: new Date(NOW).toISOString(),
      mintAccount: null,
      metadata: null,
      liquidity: null,
      holders: null,
      sellSimulation: null,
      age: null,
      creator: null,
      rugcheck: null,
    };
    expect(toRadarAssessment(facts, { pendingReason: 'awaiting_checks' })).toEqual({ status: 'pending', reason: 'awaiting_checks' });
    expect(toRadarAssessment(facts)).toEqual({ status: 'pending', reason: 'source_unavailable' });
    const input = {
      mint: MINT,
      token: { mint: ADDR, name: null, symbol: null, decimals: null, tokenProgram: null, untrusted: true as const },
      discoveredAt: new Date(NOW).toISOString(),
      discoverySource: 'dexscreener_profile' as const,
      pool: null,
      assessment: pendingRadarAssessment('awaiting_checks'),
    };
    expect(() => buildRadarItem(input)).toThrow();
    expect(buildRadarItem({ ...input, token: { ...input.token, mint: MINT } }).assessment).toEqual({ status: 'pending', reason: 'awaiting_checks' });
  });

  it('autorités actives dans les faits : Danger (règle critique conservée)', () => {
    const facts: RiskFacts = {
      version: RISK_FACTS_VERSION,
      mint: MINT,
      observedAt: new Date(NOW).toISOString(),
      mintAccount: {
        mintAuthorityActive: true,
        freezeAuthorityActive: false,
        tokenProgram: 'spl-token',
        extensions: { transferFeeBps: null, permanentDelegate: false, transferHook: false, nonTransferable: false },
      },
      metadata: { mutable: false },
      liquidity: { usd: 50_000, samples: [{ source: 'dexscreener', usd: 50_000 }], lpBurnedOrLockedPct: 100, lpRemoved: false },
      holders: { top10Pct: 10, maxSingleHolderPct: 2, excludedAccounts: 1 },
      sellSimulation: null,
      age: { tokenCreatedAt: null, poolCreatedAt: '2026-11-01T00:00:00.000Z' },
      creator: { address: null, tokensLaunched: 0, tokensDeadOrRugged: 0 },
      rugcheck: { scoreNormalised: 1, rugged: false, risks: [] },
    };
    const assessment = toRadarAssessment(facts);
    expect(assessment).toMatchObject({ status: 'assessed', verdict: 'danger', checksEvaluated: 8, degraded: false });
    // Sans le signal critique : Sain sur 8 contrôles sur 9 (revente hors radar).
    const safe = toRadarAssessment({ ...facts, mintAccount: { ...(facts.mintAccount as NonNullable<RiskFacts['mintAccount']>), mintAuthorityActive: false } });
    expect(safe).toMatchObject({ status: 'assessed', verdict: 'safe', checksEvaluated: 8 });
  });
});
