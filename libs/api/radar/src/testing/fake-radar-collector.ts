import type { RadarAssessment } from '@raijin/shared-contracts';
import { ANALYSIS_CHECK_IDS } from '@raijin/shared-contracts';
import {
  RadarCollector,
  type RadarCheckBatch,
  type RadarCheckResult,
  type RadarDiscoveryBatch,
  type RadarDiscoveryCandidate,
  type RadarSourceFailure,
} from '../lib/collector/radar-collector.port';

/** Verdict factice valide (9 contrôles, `sell_simulation` non évalué par le radar). */
export function fakeAssessedAssessment(verdict: 'safe' | 'warn' | 'danger' = 'warn', assessedAt = '2026-11-26T12:00:00.000Z'): RadarAssessment {
  const checks = ANALYSIS_CHECK_IDS.map((id) =>
    id === 'sell_simulation'
      ? { id, status: 'unverified' as const, unverifiedReason: 'not_in_radar' as const, reasonCodes: [] }
      : { id, status: 'ok' as const, unverifiedReason: null, reasonCodes: [] },
  );
  return {
    status: 'assessed',
    verdict,
    explanation: 'Verdict de test.',
    checks,
    checksEvaluated: checks.length - 1,
    degraded: false,
    engineVersion: '1.0.0',
    assessedAt,
  };
}

/** Résultat de contrôle factice (paire, nom, faits) ; surcharges partielles. */
export function fakeCheckResult(mint: string, overrides: Partial<RadarCheckResult> = {}): RadarCheckResult {
  return {
    mint,
    pool: { pairAddress: null, dexId: 'pumpswap', createdAt: new Date('2026-11-26T11:00:00.000Z'), liquidityUsd: 12_500 },
    token: { name: 'Jeton de test', symbol: 'TEST' },
    facts: { mint },
    assessment: fakeAssessedAssessment(),
    engineVersion: '1.0.0',
    ...overrides,
  };
}

/**
 * Faux collecteur des tests : réponses programmées, appels enregistrés, aucun accès réseau.
 * `checkResult` décide du résultat par mint (`undefined` : mint absent du lot).
 */
export class FakeRadarCollector extends RadarCollector {
  candidates: RadarDiscoveryCandidate[] = [];
  discoverFailures: RadarSourceFailure[] = [];
  checkFailures: RadarSourceFailure[] = [];
  checkResult: (mint: string) => RadarCheckResult | undefined = (mint) => fakeCheckResult(mint);
  /** Erreur levée par la prochaine passe (panne générale). */
  failNext: Error | null = null;
  readonly discoverCalls: number[] = [];
  readonly checkCalls: string[][] = [];

  async discover(): Promise<RadarDiscoveryBatch> {
    this.discoverCalls.push(Date.now());
    this.throwIfFailing();
    return { candidates: [...this.candidates], failures: [...this.discoverFailures] };
  }

  async check(mints: readonly string[]): Promise<RadarCheckBatch> {
    this.checkCalls.push([...mints]);
    this.throwIfFailing();
    const results = mints.map((mint) => this.checkResult(mint)).filter((result): result is RadarCheckResult => result !== undefined);
    return { results, failures: [...this.checkFailures] };
  }

  private throwIfFailing(): void {
    const error = this.failNext;
    this.failNext = null;
    if (error) throw error;
  }
}
