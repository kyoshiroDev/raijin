import type { RadarBreaker } from '@raijin/api-analysis';
import type { RadarCheckResult as SolanaRadarCheckResult, RadarDiscovery, RadarSourceCall, RadarUpstream, UpstreamErrorKind } from '@raijin/api-solana';
import {
  RadarCollector,
  type RadarCheckBatch,
  type RadarCheckResult,
  type RadarDiscoveryBatch,
  type RadarSourceFailure,
} from './radar-collector.port';

/** Partie de `SolanaDataService.radar` (`RadarFactsCollector`) utilisée par l'adaptateur. */
export interface RadarFactsSource {
  discover(): Promise<RadarDiscovery>;
  check(mints: readonly string[]): Promise<SolanaRadarCheckResult[]>;
}

const ERROR_CODES: Readonly<Record<UpstreamErrorKind, string>> = {
  timeout: 'UPSTREAM_TIMEOUT',
  network: 'UPSTREAM_NETWORK',
  aborted: 'UPSTREAM_ABORTED',
  rate_limited: 'RATE_LIMITED',
  http_error: 'UPSTREAM_HTTP_ERROR',
  rpc_error: 'UPSTREAM_RPC_ERROR',
  invalid_response: 'UPSTREAM_INVALID_RESPONSE',
  too_large: 'UPSTREAM_TOO_LARGE',
  circuit_open: 'CIRCUIT_OPEN',
  queue_full: 'QUEUE_FULL',
  budget_exhausted: 'BUDGET_EXHAUSTED',
  not_configured: 'NOT_CONFIGURED',
};

/**
 * Adaptateur du port `RadarCollector` sur la collecte d'`api-solana` (DexScreener + RugCheck, **jamais** Helius ni
 * RPC). Les plafonds par minute et le coupe-circuit sont appliqués **avant** chaque appel par le limiteur injecté dans
 * `SolanaDataService` (`BreakerAwareRadarRateLimiter`) ; ici, l'issue de chaque appel (`calls.*`) alimente le
 * coupe-circuit et devient un échec codé (`failures`, code seulement) :
 * - `error` → code de l'erreur (`RATE_LIMITED`, `UPSTREAM_TIMEOUT`…) ;
 * - `deferred` → `BREAKER_OPEN` si la source est en pause, sinon `DEFERRED` (plafond ou file des analyses) ;
 * - un contrôle `deferred` (RugCheck non appelé) devient un résultat `deferred: true` (aucun contrôle consommé).
 */
export class SolanaRadarCollector extends RadarCollector {
  constructor(
    private readonly source: RadarFactsSource,
    private readonly breaker: RadarBreaker,
  ) {
    super();
  }

  async discover(): Promise<RadarDiscoveryBatch> {
    const discovery = await this.source.discover();
    const failures: RadarSourceFailure[] = [];
    for (const call of Object.values(discovery.calls ?? {})) await this.observe('dexscreener', call, failures);
    return { candidates: discovery.candidates ?? [], failures: dedupe(failures) };
  }

  async check(mints: readonly string[]): Promise<RadarCheckBatch> {
    if (mints.length === 0) return { results: [], failures: [] };
    const checked = await this.source.check(mints);
    const failures: RadarSourceFailure[] = [];
    // DexScreener : un appel par lot de 30 (même issue pour tous les mints du lot) ; RugCheck : un appel par mint.
    const dexCalls = new Set<RadarSourceCall>();
    for (const result of checked) {
      if (result.calls?.dexscreener && !dexCalls.has(result.calls.dexscreener)) {
        dexCalls.add(result.calls.dexscreener);
        await this.observe('dexscreener', result.calls.dexscreener, failures);
      }
      if (result.calls?.rugcheck) await this.observe('rugcheck', result.calls.rugcheck, failures);
    }
    return { results: checked.map(toPortResult), failures: dedupe(failures) };
  }

  private async observe(source: RadarUpstream, call: RadarSourceCall, failures: RadarSourceFailure[]): Promise<void> {
    if (call.outcome === 'deferred') {
      failures.push({ source, code: (await this.breaker.isOpen(source)) ? 'BREAKER_OPEN' : 'DEFERRED' });
      return;
    }
    await this.breaker.record(source, call);
    if (call.outcome === 'error') failures.push({ source, code: call.errorKind ? (ERROR_CODES[call.errorKind] ?? 'UPSTREAM_ERROR') : 'UPSTREAM_ERROR' });
  }
}

/** Résultat d'`api-solana` → forme du port (dates en `Date`, identité réduite au nom et au symbole). */
export function toPortResult(result: SolanaRadarCheckResult): RadarCheckResult {
  const pool = result.pool;
  const createdAt = pool?.createdAt ? new Date(pool.createdAt) : null;
  return {
    mint: result.mint,
    pool:
      pool || result.pairAddress
        ? {
            pairAddress: result.pairAddress ?? null,
            dexId: pool?.dexId ?? null,
            createdAt: createdAt && Number.isFinite(createdAt.getTime()) ? createdAt : null,
            liquidityUsd: pool?.liquidityUsd ?? null,
          }
        : null,
    token: result.token ? { name: result.token.name, symbol: result.token.symbol } : null,
    facts: (result.facts as Readonly<Record<string, unknown>> | null) ?? null,
    assessment: result.assessment,
    engineVersion: result.assessment.status === 'assessed' ? result.assessment.engineVersion : null,
    ...(result.status === 'deferred' ? { deferred: true } : {}),
  };
}

/** Un échec par couple source et code au plus par passe (les jobs les comptent). */
function dedupe(failures: readonly RadarSourceFailure[]): RadarSourceFailure[] {
  const seen = new Set<string>();
  return failures.filter((failure) => {
    const key = `${failure.source}:${failure.code}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
