import type { RadarAssessment, RadarDiscoverySource } from '@raijin/shared-contracts';

/**
 * Port de collecte du radar (docs/RADAR.md §4), implémenté dans `api-solana` (tâche R1 : DexScreener + RugCheck,
 * **jamais** Helius ni le RPC public) et branché par `ApiRadarModule` (tâche R4). Les jobs de ce module ne
 * connaissent que cette interface ; les tests utilisent `FakeRadarCollector` (`@raijin/api-radar/testing`).
 *
 * Contrat attendu de l'implémentation :
 * - ne lève que pour une panne générale (tout le lot est alors compté en erreur) ; une source en panne est
 *   signalée dans `failures` (code seulement, jamais de message ni d'URL) ;
 * - respecte elle-même ses débits (seau Redis par minute, coupe-circuit par source) ;
 * - renvoie des textes déjà nettoyés : les jobs les revalident tout de même (réponses externes hostiles).
 */
export abstract class RadarCollector {
  /** Tokens Solana récents (profils et reprises communautaires DexScreener), sans doublon garanti. */
  abstract discover(): Promise<RadarDiscoveryBatch>;
  /** Contrôles d'au plus `RADAR_CHECKS_PER_TICK` mints : paire principale, faits et verdict du moteur (profil radar). */
  abstract check(mints: readonly string[]): Promise<RadarCheckBatch>;
}

export type RadarSourceId = 'dexscreener' | 'rugcheck';

/**
 * Échec d'une source pendant une passe (code d'erreur seulement : `RATE_LIMITED`, `UPSTREAM_TIMEOUT`, `BREAKER_OPEN`,
 * `DEFERRED` pour un appel différé par le plafond de la minute…).
 */
export interface RadarSourceFailure {
  readonly source: RadarSourceId;
  readonly code: string;
}

export interface RadarDiscoveryCandidate {
  readonly mint: string;
  readonly source: RadarDiscoverySource;
}

export interface RadarDiscoveryBatch {
  readonly candidates: readonly RadarDiscoveryCandidate[];
  readonly failures: readonly RadarSourceFailure[];
}

/** Paire principale DexScreener d'un mint (`null` : aucune paire trouvée). */
export interface RadarPoolInfo {
  readonly pairAddress: string | null;
  readonly dexId: string | null;
  readonly createdAt: Date | null;
  /** `null` sur une courbe de liaison (pump.fun) ou si la donnée est absente. */
  readonly liquidityUsd: number | null;
}

export interface RadarCheckResult {
  readonly mint: string;
  readonly pool: RadarPoolInfo | null;
  /** Nom et symbole non fiables (nettoyés à nouveau avant écriture). */
  readonly token: { readonly name: string | null; readonly symbol: string | null } | null;
  /** `RiskFacts` normalisés (rejouables par le banc) ; `null` si la collecte n'a rien produit. */
  readonly facts: Readonly<Record<string, unknown>> | null;
  /** Verdict du moteur (`evaluateRadar`) ou son absence ; validé par `radarAssessmentSchema` avant écriture. */
  readonly assessment: RadarAssessment;
  readonly engineVersion: string | null;
  /**
   * Contrôle **non tenté** (plafond radar de la minute, file RugCheck des analyses occupée, coupe-circuit ouvert) :
   * l'entrée reste due au prochain passage, sans consommer l'un de ses contrôles ni changer de statut.
   */
  readonly deferred?: boolean;
}

export interface RadarCheckBatch {
  /** Un résultat par mint demandé ; un mint absent est compté en erreur (`RADAR_NO_RESULT`). */
  readonly results: readonly RadarCheckResult[];
  readonly failures: readonly RadarSourceFailure[];
}

/** Collecteur par défaut tant que l'implémentation d'`api-solana` n'est pas branchée : aucun appel externe. */
export class UnavailableRadarCollector extends RadarCollector {
  async discover(): Promise<RadarDiscoveryBatch> {
    return { candidates: [], failures: [{ source: 'dexscreener', code: 'RADAR_COLLECTOR_UNAVAILABLE' }] };
  }

  async check(): Promise<RadarCheckBatch> {
    return { results: [], failures: [{ source: 'rugcheck', code: 'RADAR_COLLECTOR_UNAVAILABLE' }] };
  }
}
