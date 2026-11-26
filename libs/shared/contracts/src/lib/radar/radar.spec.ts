import { ANALYSIS_CHECK_IDS } from '../analysis/checks';
import { apiErrorCodeSchema } from '../error';
import {
  RADAR_DISCLAIMER,
  RADAR_ERROR_MESSAGES,
  RADAR_NOT_EVALUATED_CHECK_IDS,
  RADAR_UNVERIFIED_REASON_LABELS,
  findForbiddenRadarWords,
  radarListQuerySchema,
  radarListResponseSchema,
  type RadarItem,
} from './index';

const MINT_A = 'So11111111111111111111111111111111111111112';
const MINT_B = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

function item(mint: string, discoveredAt: string): unknown {
  return {
    mint,
    token: { mint, name: 'Nom‮usurpé', symbol: 'SYM', decimals: 6, tokenProgram: 'spl-token', untrusted: true },
    discoveredAt,
    discoverySource: 'dexscreener_profile',
    pool: { dexId: 'pumpswap', url: `https://dexscreener.com/solana/${mint}`, createdAt: discoveredAt, liquidityUsd: 12_000 },
    assessment: {
      status: 'assessed',
      verdict: 'warn',
      explanation: 'Pool très récent.',
      checks: ANALYSIS_CHECK_IDS.map((id) =>
        (RADAR_NOT_EVALUATED_CHECK_IDS as readonly string[]).includes(id)
          ? { id, status: 'unverified', unverifiedReason: 'not_in_radar', reasonCodes: [] }
          : { id, status: 'ok', unverifiedReason: null, reasonCodes: [] },
      ),
      checksEvaluated: ANALYSIS_CHECK_IDS.length - RADAR_NOT_EVALUATED_CHECK_IDS.length,
      degraded: false,
      engineVersion: '1.0.0',
      assessedAt: discoveredAt,
    },
    sources: [{ id: 'dexscreener', name: 'DexScreener', url: `https://dexscreener.com/solana/${mint}` }],
  };
}

const meta = { status: 'ok', refreshedAt: null, nextRefreshAt: null, windowHours: 24, refreshMinutes: 5, sources: [] };

describe('contrats du radar', () => {
  it('accepte une page triée par date de découverte décroissante et nettoie le nom', () => {
    const page = radarListResponseSchema.parse({
      items: [item(MINT_A, '2026-11-26T10:00:00.000Z'), item(MINT_B, '2026-11-26T09:00:00.000Z')],
      nextCursor: null,
      meta,
    });
    expect((page.items[0] as RadarItem).token.name).toBe('Nomusurpé');
  });

  it('refuse une page qui ne suit pas l’ordre des dates', () => {
    const result = radarListResponseSchema.safeParse({
      items: [item(MINT_A, '2026-11-26T09:00:00.000Z'), item(MINT_B, '2026-11-26T10:00:00.000Z')],
      nextCursor: null,
      meta,
    });
    expect(result.success).toBe(false);
  });

  it('refuse un contrôle non vérifié sans motif et un lien hors liste blanche', () => {
    const bad = item(MINT_A, '2026-11-26T10:00:00.000Z') as { assessment: { checks: { unverifiedReason: unknown }[] } };
    (bad.assessment.checks[4] as { unverifiedReason: unknown }).unverifiedReason = null;
    expect(radarListResponseSchema.safeParse({ items: [bad], nextCursor: null, meta }).success).toBe(false);
    const evil = item(MINT_A, '2026-11-26T10:00:00.000Z') as { pool: { url: string } };
    evil.pool.url = 'https://evil.example/x';
    expect(radarListResponseSchema.safeParse({ items: [evil], nextCursor: null, meta }).success).toBe(false);
  });

  it('n’accepte aucun paramètre de tri', () => {
    expect(radarListQuerySchema.safeParse({ sort: 'volume' }).success).toBe(false);
    expect(radarListQuerySchema.parse({ verdict: 'danger' }).limit).toBe(20);
  });

  it('enregistre RADAR_PLAN_REQUIRED parmi les codes de l’API', () => {
    expect(apiErrorCodeSchema.safeParse('RADAR_PLAN_REQUIRED').success).toBe(true);
  });

  it('textes du radar sans vocabulaire d’achat ni de performance', () => {
    const texts = [RADAR_DISCLAIMER, ...Object.values(RADAR_ERROR_MESSAGES), ...Object.values(RADAR_UNVERIFIED_REASON_LABELS)];
    for (const text of texts) expect(findForbiddenRadarWords(text)).toEqual([]);
    expect(findForbiddenRadarWords('Une pépite à acheter, top 10 !')).toEqual(['top', 'acheter', 'pepite']);
  });
});
