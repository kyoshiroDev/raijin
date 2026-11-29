import {
  mintAddressSchema,
  radarAssessmentSchema,
  radarDiscoverySourceSchema,
  TOKEN_NAME_MAX_LENGTH,
  TOKEN_SYMBOL_MAX_LENGTH,
  untrustedTextSchema,
  type RadarAssessment,
} from '@raijin/shared-contracts';
import type { RadarCheckResult, RadarDiscoveryCandidate } from '../collector/radar-collector.port';

const MINUTE_MS = 60_000;
/** Nouvel essai après un contrôle sans verdict (source indisponible, autorités inconnues, erreur). */
export const RADAR_RETRY_MS = 10 * MINUTE_MS;
/** Taille maximale des faits stockés (JSON) : au-delà, ils ne sont pas gardés (le verdict reste). */
export const RADAR_FACTS_MAX_BYTES = 64 * 1024;

/** Contrôles au plus par token : le premier, puis un par recontrôle configuré (docs/RADAR.md §8.4). */
export function maxChecks(recheckAfterMinutes: readonly number[]): number {
  return 1 + recheckAfterMinutes.length;
}

/**
 * Prochain contrôle après le `checkCount`-ième (compté) :
 * - verdict obtenu : recontrôle prévu à `discoveredAt + recheck[checkCount - 1]` (jamais dans le passé) ;
 * - pas de verdict : nouvel essai dans 10 min ;
 * - plafond de contrôles atteint, ou date hors de la fenêtre : `null` (plus de contrôle).
 */
export function nextCheckAt(input: {
  readonly discoveredAt: Date;
  readonly checkCount: number;
  readonly assessed: boolean;
  readonly now: Date;
  readonly recheckAfterMinutes: readonly number[];
  readonly windowHours: number;
}): Date | null {
  if (input.checkCount >= maxChecks(input.recheckAfterMinutes)) return null;
  const windowEnd = input.discoveredAt.getTime() + input.windowHours * 60 * MINUTE_MS;
  let next: number;
  if (input.assessed) {
    const offset = input.recheckAfterMinutes[input.checkCount - 1];
    if (offset === undefined) return null;
    next = Math.max(input.now.getTime(), input.discoveredAt.getTime() + offset * MINUTE_MS);
  } else {
    next = input.now.getTime() + RADAR_RETRY_MS;
  }
  return next < windowEnd ? new Date(next) : null;
}

/** Candidats valides et dédoublonnés (mint et source revalidés : réponse externe hostile). */
export function validCandidates(candidates: readonly RadarDiscoveryCandidate[]): { valid: RadarDiscoveryCandidate[]; invalid: number } {
  const seen = new Set<string>();
  const valid: RadarDiscoveryCandidate[] = [];
  let invalid = 0;
  for (const candidate of candidates) {
    const mint = mintAddressSchema.safeParse(candidate?.mint);
    const source = radarDiscoverySourceSchema.safeParse(candidate?.source);
    if (!mint.success || !source.success) {
      invalid += 1;
      continue;
    }
    if (seen.has(mint.data)) continue;
    seen.add(mint.data);
    valid.push({ mint: mint.data, source: source.data });
  }
  return { valid, invalid };
}

const nameSchema = untrustedTextSchema(TOKEN_NAME_MAX_LENGTH).nullable().catch(null);
const symbolSchema = untrustedTextSchema(TOKEN_SYMBOL_MAX_LENGTH).nullable().catch(null);
const dexIdSchema = untrustedTextSchema(32).nullable().catch(null);
const pairSchema = mintAddressSchema.nullable().catch(null);

/** Colonnes écrites pour un résultat de contrôle, ou `null` si le résultat est inexploitable (verdict invalide). */
export interface SanitizedCheck {
  readonly assessment: RadarAssessment;
  readonly pairAddress: string | null;
  readonly dexId: string | null;
  readonly poolCreatedAt: Date | null;
  readonly liquidityUsd: number | null;
  readonly name: string | null;
  readonly symbol: string | null;
  readonly facts: Readonly<Record<string, unknown>> | null;
  readonly engineVersion: string | null;
}

export function sanitizeCheck(result: RadarCheckResult): SanitizedCheck | null {
  const assessment = radarAssessmentSchema.safeParse(result.assessment);
  if (!assessment.success) return null;
  const pool = result.pool;
  const createdAt = pool?.createdAt instanceof Date && Number.isFinite(pool.createdAt.getTime()) ? pool.createdAt : null;
  const liquidity = pool?.liquidityUsd;
  const engineVersion = typeof result.engineVersion === 'string' && /^[\w.+-]{1,32}$/.test(result.engineVersion) ? result.engineVersion : null;
  return {
    assessment: assessment.data,
    pairAddress: pairSchema.parse(pool?.pairAddress ?? null),
    dexId: dexIdSchema.parse(pool?.dexId ?? null) || null,
    poolCreatedAt: createdAt,
    liquidityUsd: typeof liquidity === 'number' && Number.isFinite(liquidity) && liquidity >= 0 ? liquidity : null,
    name: nameSchema.parse(result.token?.name ?? null) || null,
    symbol: symbolSchema.parse(result.token?.symbol ?? null) || null,
    facts: boundedFacts(result.facts),
    engineVersion: assessment.data.status === 'assessed' ? assessment.data.engineVersion : engineVersion,
  };
}

function boundedFacts(facts: Readonly<Record<string, unknown>> | null): Readonly<Record<string, unknown>> | null {
  if (facts === null || typeof facts !== 'object' || Array.isArray(facts)) return null;
  try {
    return Buffer.byteLength(JSON.stringify(facts), 'utf8') <= RADAR_FACTS_MAX_BYTES ? facts : null;
  } catch {
    return null;
  }
}
