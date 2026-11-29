import {
  ANALYSIS_CHECK_IDS,
  RADAR_NOT_EVALUATED_CHECK_IDS,
  type AnalysisCheckId,
  type RadarAccessResponse,
  type RadarAssessment,
  type RadarCheck,
  type RadarItem,
  type RadarListResponse,
  type RadarMeta,
  type Verdict,
} from '@raijin/shared-contracts';

/**
 * Données simulées du radar, conformes aux contrats (specs, page `/_design`, écrans sans API).
 * Noms fictifs, aucun prix ni volume (le contrat n'en transporte pas).
 */
export const RADAR_FIXTURE_MINTS = [
  'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr',
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
] as const;

const RADAR_NOW = Date.parse('2026-11-26T10:00:00.000Z');
const minutesAgo = (minutes: number) => new Date(RADAR_NOW - minutes * 60_000).toISOString();

/** Les 9 contrôles dans l'ordre du contrat ; `overrides` change le statut de certains. */
export function fakeRadarChecks(overrides: Partial<Record<AnalysisCheckId, Omit<RadarCheck, 'id'>>> = {}): RadarCheck[] {
  return ANALYSIS_CHECK_IDS.map((id): RadarCheck => {
    const override = overrides[id];
    if (override) return { id, ...override };
    if ((RADAR_NOT_EVALUATED_CHECK_IDS as readonly string[]).includes(id)) {
      return { id, status: 'unverified', unverifiedReason: 'not_in_radar', reasonCodes: [] };
    }
    return { id, status: 'ok', unverifiedReason: null, reasonCodes: [] };
  });
}

const EXPLANATIONS: Readonly<Record<Verdict, string>> = {
  safe: 'Aucun signal d’alerte sur les contrôles du radar.',
  warn: 'Pool très récent : le recul manque pour juger.',
  danger: 'L’autorité de mint est encore active : de nouveaux tokens peuvent être créés.',
};

export function fakeRadarAssessment(verdict: Verdict, checks: RadarCheck[] = fakeRadarChecks(), assessedAt = minutesAgo(2)): RadarAssessment {
  return {
    status: 'assessed',
    verdict,
    explanation: EXPLANATIONS[verdict],
    checks,
    checksEvaluated: checks.filter((check) => check.status !== 'unverified').length,
    degraded: checks.some((check) => check.unverifiedReason === 'source_unavailable'),
    engineVersion: '1.0.0',
    assessedAt,
  };
}

export function fakeRadarItem(index = 0, overrides: Partial<RadarItem> = {}): RadarItem {
  const mint = overrides.mint ?? RADAR_FIXTURE_MINTS[index % RADAR_FIXTURE_MINTS.length] ?? RADAR_FIXTURE_MINTS[0];
  const discoveredAt = overrides.discoveredAt ?? minutesAgo(5 + index * 7);
  return {
    mint,
    token: { mint, name: `Jeton fictif ${index + 1}`, symbol: `FIC${index + 1}`, decimals: 6, tokenProgram: 'spl-token', untrusted: true },
    discoveredAt,
    discoverySource: 'dexscreener_profile',
    pool: { dexId: 'pumpswap', url: `https://dexscreener.com/solana/${mint}`, createdAt: discoveredAt },
    assessment: fakeRadarAssessment('warn'),
    sources: [
      { id: 'dexscreener', name: 'DexScreener', url: `https://dexscreener.com/solana/${mint}` },
      { id: 'rugcheck', name: 'RugCheck', url: `https://rugcheck.xyz/tokens/${mint}` },
    ],
    ...overrides,
  };
}

/** Un exemple de chaque cas d'affichage : Sain, Prudence, Danger, contrôles en attente, source indisponible, courbe pump.fun. */
export function fakeRadarItems(): RadarItem[] {
  return [
    fakeRadarItem(0, { assessment: fakeRadarAssessment('safe') }),
    fakeRadarItem(1),
    fakeRadarItem(2, {
      assessment: fakeRadarAssessment(
        'danger',
        fakeRadarChecks({ mint_authority: { status: 'danger', unverifiedReason: null, reasonCodes: ['MINT_AUTHORITY_ACTIVE'] } }),
      ),
    }),
    fakeRadarItem(3, { assessment: { status: 'pending', reason: 'awaiting_checks' } }),
    fakeRadarItem(4, {
      assessment: fakeRadarAssessment(
        'warn',
        fakeRadarChecks({
          holder_concentration: { status: 'unverified', unverifiedReason: 'source_unavailable', reasonCodes: [] },
          rugcheck: { status: 'unverified', unverifiedReason: 'source_unavailable', reasonCodes: [] },
        }),
      ),
    }),
    fakeRadarItem(5, {
      discoverySource: 'dexscreener_takeover',
      pool: { dexId: 'pumpfun', url: `https://dexscreener.com/solana/${RADAR_FIXTURE_MINTS[5]}`, createdAt: minutesAgo(40) },
    }),
  ];
}

export function fakeRadarMeta(overrides: Partial<RadarMeta> = {}): RadarMeta {
  return {
    status: 'ok',
    refreshedAt: minutesAgo(1),
    nextRefreshAt: minutesAgo(-4),
    windowHours: 24,
    refreshMinutes: 5,
    sources: [
      { id: 'dexscreener', state: 'ok' },
      { id: 'rugcheck', state: 'ok' },
    ],
    ...overrides,
  };
}

export function fakeRadarPage(items: RadarItem[] = fakeRadarItems(), nextCursor: string | null = null, meta: Partial<RadarMeta> = {}): RadarListResponse {
  return { items, nextCursor, meta: fakeRadarMeta(meta) };
}

/** Droits du radar ouvert (`enabled: true`), accordés ou non selon le plan. */
export function fakeRadarAccess(allowed = true): RadarAccessResponse {
  return { enabled: true, allowed, windowHours: 24, refreshMinutes: 5 };
}

/** Radar coupé (décision D3, `RADAR_ENABLED` différent de `1`) : aucun droit, quel que soit le plan. */
export function fakeRadarDisabledAccess(): RadarAccessResponse {
  return { enabled: false, allowed: false, windowHours: 24, refreshMinutes: 5 };
}
