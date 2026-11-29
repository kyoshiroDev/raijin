import type { RadarAccessResponse } from '@raijin/shared-contracts';

/**
 * Validation **sans Zod** de `GET radar/access` (copie stricte de `radarAccessResponseSchema`, équivalence
 * vérifiée par le test) : les droits sont lus avant le premier rendu utile de `/radar` (accroche du visiteur et
 * du Gratuit) ; charger le chunk des contrats pour trois champs ajoutait le téléchargement et l'évaluation de
 * tout Zod devant l'élément LCP (même approche que `quota-shape.ts`, docs/ARCHITECTURE.md §10.6). Champs inconnus
 * retirés, réponse inattendue rejetée (`RadarAccessShapeError`), comme `radarAccessResponseSchema.parse`, y compris
 * l'invariant de la décision D3 : un radar coupé (`enabled: false`) n'accorde jamais de droit (`allowed: false`).
 */
export class RadarAccessShapeError extends Error {
  constructor() {
    super('Droits du radar inattendus');
    this.name = 'RadarAccessShapeError';
  }
}

/** Copies de `RADAR_WINDOW_HOURS_MAX`, `RADAR_REFRESH_MINUTES_MIN` et `RADAR_REFRESH_MINUTES_MAX` (égalité vérifiée par le test). */
export const SHAPE_RADAR_WINDOW_HOURS_MAX = 72;
export const SHAPE_RADAR_REFRESH_MINUTES_MIN = 1;
export const SHAPE_RADAR_REFRESH_MINUTES_MAX = 60;

const isIntBetween = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

export function readRadarAccess(body: unknown): RadarAccessResponse {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new RadarAccessShapeError();
  const { enabled, allowed, windowHours, refreshMinutes } = body as Record<string, unknown>;
  if (typeof enabled !== 'boolean' || typeof allowed !== 'boolean') throw new RadarAccessShapeError();
  if (!isIntBetween(windowHours, 1, SHAPE_RADAR_WINDOW_HOURS_MAX)) throw new RadarAccessShapeError();
  if (!isIntBetween(refreshMinutes, SHAPE_RADAR_REFRESH_MINUTES_MIN, SHAPE_RADAR_REFRESH_MINUTES_MAX)) throw new RadarAccessShapeError();
  if (allowed && !enabled) throw new RadarAccessShapeError();
  return { enabled, allowed, windowHours, refreshMinutes };
}
