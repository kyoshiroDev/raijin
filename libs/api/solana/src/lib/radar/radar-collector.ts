import type { RadarAssessment, RadarDiscoverySource, RiskFacts, TokenMetadata } from '@raijin/shared-contracts';
import { isSolanaAddress } from '@raijin/shared-util';
import { DEXSCREENER_BATCH_MAX, type DexPair, type DexScreenerClient } from '../clients/dexscreener';
import type { RugCheckClient, RugCheckReport } from '../clients/rugcheck';
import { digestRugCheckReport } from '../collect/rugcheck-digest';
import type { SolanaDataConfig } from '../config';
import { UpstreamError, type UpstreamErrorKind } from '../core/errors';
import { SILENT_LOGGER, type Clock, type SolanaLogger } from '../core/ports';
import { pendingRadarAssessment, toRadarAssessment } from './radar-assessment';
import { buildRadarFacts, buildRadarPool, buildRadarToken, mainPair, type RadarCollectedPool } from './radar-facts';
import type { RadarRateLimiter } from './rate-limiter';

/**
 * Issue d'un appel du radar :
 * - `ok` : réponse exploitable ; `not_found` : la source ne connaît pas le token (404, ou RugCheck
 *   « unable to generate report ») ;
 * - `error` : panne, délai, 429, réponse invalide (`errorKind`) ;
 * - `deferred` : appel non tenté (plafond radar de la minute atteint, ou file des analyses occupée).
 */
export type RadarCallOutcome = 'ok' | 'not_found' | 'error' | 'deferred';

export interface RadarSourceCall {
  readonly outcome: RadarCallOutcome;
  readonly errorKind: UpstreamErrorKind | null;
}

export interface RadarCandidate {
  readonly mint: string;
  readonly source: RadarDiscoverySource;
}

export interface RadarDiscovery {
  /** Mints Solana valides, sans doublon, dans l'ordre des réponses (profils puis reprises) : aucun tri. */
  readonly candidates: readonly RadarCandidate[];
  readonly calls: Readonly<Record<RadarDiscoverySource, RadarSourceCall>>;
}

/**
 * Résultat du contrôle d'un mint, prêt à stocker (`RadarEntry`) :
 * - `checked` : faits et verdict (ou `pending` si les autorités restent inconnues, D1) ;
 * - `deferred` : RugCheck non appelé (plafond, file des analyses, coupe-circuit de la passe) : `facts`
 *   à `null`, verdict `pending: budget`, à recontrôler plus tard.
 */
export interface RadarCheckResult {
  readonly mint: string;
  readonly status: 'checked' | 'deferred';
  /** Nom et symbole non fiables, nettoyés. */
  readonly token: TokenMetadata;
  /** Avec la liquidité USD (usage interne : table, verdict, banc ; jamais renvoyée par l'API). */
  readonly pool: RadarCollectedPool | null;
  /** Adresse de la paire principale (base58 validée), pour le stockage. */
  readonly pairAddress: string | null;
  /** Faits rejouables par le banc (`null` si `deferred`). */
  readonly facts: RiskFacts | null;
  readonly assessment: RadarAssessment;
  readonly calls: Readonly<{ dexscreener: RadarSourceCall; rugcheck: RadarSourceCall }>;
}

export interface RadarCheckOptions {
  readonly signal?: AbortSignal;
}

/**
 * Dépendances : **uniquement** DexScreener et RugCheck (docs/RADAR.md §8.1). Aucun client Helius ni
 * RPC n'est injectable : le radar ne consomme aucun crédit Helius.
 */
export interface RadarFactsCollectorDeps {
  readonly dexscreener: DexScreenerClient;
  readonly rugcheck: RugCheckClient;
  readonly limiter: RadarRateLimiter;
  readonly config: Pick<SolanaDataConfig, 'lpRemovedMaxUsd' | 'creatorDeadMarketCapUsd' | 'creatorDeadMinAgeHours'>;
  readonly clock: Clock;
  readonly logger?: SolanaLogger;
  /** Vrai si la file RugCheck des analyses est occupée : le radar cède la place (défaut : jamais). */
  readonly rugcheckBusy?: () => boolean;
}

const OK: RadarSourceCall = { outcome: 'ok', errorKind: null };
const DEFERRED: RadarSourceCall = { outcome: 'deferred', errorKind: null };

function failure(error: unknown): RadarSourceCall {
  return { outcome: 'error', errorKind: error instanceof UpstreamError ? error.kind : 'network' };
}

/**
 * Collecte du radar (v1.1) : découverte DexScreener, puis contrôle d'une liste de mints (DexScreener
 * `tokens/v1` par lots de 30, RugCheck un par un sous le plafond dédié). Ne lève jamais pour une
 * source externe : chaque échec devient « non vérifié » ou `pending`, jamais un verdict deviné.
 */
export class RadarFactsCollector {
  private readonly logger: SolanaLogger;

  constructor(private readonly deps: RadarFactsCollectorDeps) {
    this.logger = deps.logger ?? SILENT_LOGGER;
  }

  /** Deux appels DexScreener (profils, reprises communautaires). Boosts et publicités : jamais appelés. */
  async discover(signal?: AbortSignal): Promise<RadarDiscovery> {
    const profiles = await this.discoverFrom('dexscreener_profile', () => this.deps.dexscreener.getLatestProfiles(signal));
    const takeovers = await this.discoverFrom('dexscreener_takeover', () => this.deps.dexscreener.getLatestTakeovers(signal));
    const seen = new Set<string>();
    const candidates: RadarCandidate[] = [];
    for (const [source, list] of [
      ['dexscreener_profile', profiles.mints],
      ['dexscreener_takeover', takeovers.mints],
    ] as const) {
      for (const mint of list) {
        if (seen.has(mint)) continue;
        seen.add(mint);
        candidates.push({ mint, source });
      }
    }
    return { candidates, calls: { dexscreener_profile: profiles.call, dexscreener_takeover: takeovers.call } };
  }

  private async discoverFrom(
    source: RadarDiscoverySource,
    task: () => Promise<ReadonlyArray<{ mint: string }>>,
  ): Promise<{ mints: string[]; call: RadarSourceCall }> {
    if (!(await this.deps.limiter.tryAcquire('dexscreener'))) return { mints: [], call: DEFERRED };
    try {
      const list = await task();
      return { mints: list.map((entry) => entry.mint), call: OK };
    } catch (error) {
      const call = failure(error);
      this.logger.warn('radar_discovery_failed', { source, kind: call.errorKind });
      return { mints: [], call };
    }
  }

  /**
   * Contrôle de `mints` (adresses base58 ; les invalides et doublons sont ignorés), dans l'ordre reçu.
   * Après un 429 ou un disjoncteur ouvert sur RugCheck, les mints suivants sont différés (pas de rafale).
   */
  async check(mints: readonly string[], options: RadarCheckOptions = {}): Promise<RadarCheckResult[]> {
    const unique = [...new Set(mints.filter((mint) => isSolanaAddress(mint)))];
    if (unique.length === 0) return [];
    const pairsByMint = await this.pairs(unique, options.signal);
    const results: RadarCheckResult[] = [];
    let stopRugcheck = false;
    for (const mint of unique) {
      const dex = pairsByMint.get(mint) as { pairs: DexPair[] | null; call: RadarSourceCall };
      const report = stopRugcheck ? { report: null, call: DEFERRED } : await this.report(mint, options.signal);
      if (report.call.errorKind === 'rate_limited' || report.call.errorKind === 'circuit_open') stopRugcheck = true;
      results.push(this.result(mint, dex, report));
    }
    return results;
  }

  private result(
    mint: string,
    dex: { pairs: DexPair[] | null; call: RadarSourceCall },
    rug: { report: RugCheckReport | null; call: RadarSourceCall },
  ): RadarCheckResult {
    const nowMs = this.deps.clock.now();
    const pair = mainPair(mint, dex.pairs);
    const digest = rug.report === null ? null : digestRugCheckReport(rug.report);
    const common = {
      mint,
      token: buildRadarToken(mint, dex.pairs, rug.report, digest),
      pool: buildRadarPool(pair, nowMs),
      pairAddress: pair?.pairAddress ?? null,
      calls: { dexscreener: dex.call, rugcheck: rug.call },
    };
    if (rug.call.outcome === 'deferred') {
      return { ...common, status: 'deferred', facts: null, assessment: pendingRadarAssessment('budget') };
    }
    const facts = buildRadarFacts({ mint, nowMs, pairs: dex.pairs, report: rug.report, digest, config: this.deps.config });
    return { ...common, status: 'checked', facts, assessment: toRadarAssessment(facts, { pendingReason: 'source_unavailable' }) };
  }

  /**
   * Paires DexScreener par lots de 30 ; lot refusé, en échec ou token absent de la réponse →
   * `pairs: null` (liquidité et âge « non vérifiés »).
   */
  private async pairs(mints: readonly string[], signal?: AbortSignal): Promise<Map<string, { pairs: DexPair[] | null; call: RadarSourceCall }>> {
    const out = new Map<string, { pairs: DexPair[] | null; call: RadarSourceCall }>();
    for (let start = 0; start < mints.length; start += DEXSCREENER_BATCH_MAX) {
      const batch = mints.slice(start, start + DEXSCREENER_BATCH_MAX);
      let pairs: DexPair[] | null = null;
      let call: RadarSourceCall = DEFERRED;
      if (await this.deps.limiter.tryAcquire('dexscreener')) {
        try {
          pairs = await this.deps.dexscreener.getTokensPairs(batch, signal);
          call = OK;
        } catch (error) {
          call = failure(error);
          this.logger.warn('radar_pairs_failed', { kind: call.errorKind });
        }
      }
      for (const mint of batch) {
        const own = (pairs ?? []).filter((pair) => pair.baseToken.address === mint || pair.quoteToken.address === mint);
        // Token absent de la réponse (pas encore indexé par DexScreener) : liquidité et âge **inconnus**,
        // jamais « liquidité nulle » (sinon faux Danger « liquidité retirée »).
        out.set(mint, { pairs: own.length === 0 ? null : own, call });
      }
    }
    return out;
  }

  private async report(mint: string, signal?: AbortSignal): Promise<{ report: RugCheckReport | null; call: RadarSourceCall }> {
    if (this.deps.rugcheckBusy?.() === true) return { report: null, call: DEFERRED };
    if (!(await this.deps.limiter.tryAcquire('rugcheck'))) return { report: null, call: DEFERRED };
    try {
      const report = await this.deps.rugcheck.getReport(mint, signal);
      return report === null ? { report: null, call: { outcome: 'not_found', errorKind: null } } : { report, call: OK };
    } catch (error) {
      // 400 « unable to generate report » (token trop récent pour RugCheck) : donnée absente, pas une panne.
      if (error instanceof UpstreamError && error.kind === 'http_error' && error.status === 400) {
        return { report: null, call: { outcome: 'not_found', errorKind: null } };
      }
      const call = failure(error);
      this.logger.warn('radar_rugcheck_failed', { kind: call.errorKind });
      return { report: null, call };
    }
  }
}
