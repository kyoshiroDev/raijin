import {
  RADAR_NOT_EVALUATED_CHECK_IDS,
  radarAssessmentSchema,
  radarItemSchema,
  type AnalysisCheckId,
  type RadarAssessment,
  type RadarCheck,
  type RadarDiscoverySource,
  type RadarItem,
  type RadarPendingReason,
  type RadarPool,
  type RiskAssessment,
  type RiskFacts,
  type TokenMetadata,
} from '@raijin/shared-contracts';
import { canIssueVerdict, createRiskEngine, explainVerdict, type EvaluateRisk } from '@raijin/shared-risk-engine';
import { sourceRef } from '../source-links';

const NOT_EVALUATED: ReadonlySet<AnalysisCheckId> = new Set(RADAR_NOT_EVALUATED_CHECK_IDS);

/**
 * Moteur du radar : `@raijin/shared-risk-engine` **inchangé**, seconde instance avec les contrôles hors
 * profil radar déclarés non évalués (règle D3, docs/SCORING.md). Pur et déterministe.
 */
export const evaluateRadar: EvaluateRisk = createRiskEngine({ notEvaluated: RADAR_NOT_EVALUATED_CHECK_IDS });

export interface RadarAssessmentOptions {
  /**
   * Motif si aucun verdict n'est possible (règle D1 : autorités inconnues). Défaut : `source_unavailable`
   * (RugCheck en panne, inconnu, ou rapport sans autorités exploitables).
   */
  readonly pendingReason?: RadarPendingReason;
}

/** Contrôle du moteur → contrôle du radar (`unavailable` → « non vérifié » avec son motif, jamais deviné). */
function toRadarCheck(check: RiskAssessment['checks'][number]): RadarCheck {
  const reasonCodes = check.reasonCodes.slice(0, 8);
  if (check.status === 'unavailable') {
    return { id: check.id, status: 'unverified', unverifiedReason: NOT_EVALUATED.has(check.id) ? 'not_in_radar' : 'source_unavailable', reasonCodes };
  }
  return { id: check.id, status: check.status, unverifiedReason: null, reasonCodes };
}

/**
 * Verdict du radar pour des faits donnés : `pending` si les autorités mint/freeze sont inconnues (D1,
 * jamais de verdict deviné), sinon le verdict du moteur avec les 9 contrôles, la phrase Raijin et la
 * profondeur. Validé par `radarAssessmentSchema`.
 */
export function toRadarAssessment(facts: RiskFacts, options: RadarAssessmentOptions = {}): RadarAssessment {
  if (!canIssueVerdict(facts)) {
    return radarAssessmentSchema.parse({ status: 'pending', reason: options.pendingReason ?? 'source_unavailable' });
  }
  const assessment = evaluateRadar(facts);
  const checks = assessment.checks.map(toRadarCheck);
  return radarAssessmentSchema.parse({
    status: 'assessed',
    verdict: assessment.verdict,
    explanation: explainVerdict(assessment, { notEvaluated: RADAR_NOT_EVALUATED_CHECK_IDS }),
    checks,
    checksEvaluated: checks.filter((check) => check.status !== 'unverified').length,
    degraded: checks.some((check) => check.unverifiedReason === 'source_unavailable'),
    engineVersion: assessment.engineVersion,
    assessedAt: facts.observedAt,
  });
}

/** Verdict absent (contrôle pas encore fait, budget atteint, source coupée). */
export function pendingRadarAssessment(reason: RadarPendingReason): RadarAssessment {
  return { status: 'pending', reason };
}

export interface RadarItemInput {
  readonly mint: string;
  readonly token: TokenMetadata;
  readonly discoveredAt: string;
  readonly discoverySource: RadarDiscoverySource;
  readonly pool: RadarPool | null;
  readonly assessment: RadarAssessment;
}

/**
 * Ligne du radar validée par le contrat. Sources citées : pages publiques DexScreener et RugCheck
 * **reconstruites** à partir du mint (jamais une URL reçue d'une source). Lève si une donnée est hors
 * contrat (l'appelant écarte la ligne).
 */
export function buildRadarItem(input: RadarItemInput): RadarItem {
  return radarItemSchema.parse({
    mint: input.mint,
    token: input.token,
    discoveredAt: input.discoveredAt,
    discoverySource: input.discoverySource,
    pool: input.pool,
    assessment: input.assessment,
    sources: [sourceRef('dexscreener', input.mint), sourceRef('rugcheck', input.mint)],
  });
}
