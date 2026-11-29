import * as z from '../zod';

/**
 * Codes d'erreur du radar (v1.1, docs/RADAR.md §7). S'ajoutent aux codes génériques
 * (`UNAUTHORIZED` sans session, `RATE_LIMITED`, `VALIDATION_ERROR` pour un curseur invalide).
 * Une source indisponible ne produit **jamais** d'erreur : l'API sert le dernier instantané avec
 * `meta.status: degraded` ou `paused` (dégradé propre).
 */
export const RADAR_ERROR_CODES = [
  /** Radar réservé au plan Pro et à l'essai Pro : 403 (message neutre, sans urgence, aucune donnée). */
  'RADAR_PLAN_REQUIRED',
  /**
   * Radar coupé sur ce serveur (`RADAR_ENABLED` différent de `1`, décision D3) : 404 sur `GET radar`, vérifié AVANT
   * le plan (un Pro ne doit pas lire « fait partie du plan Pro »). Aucune donnée, aucun instantané servi.
   */
  'RADAR_DISABLED',
] as const;

export const radarErrorCodeSchema = z.enum(RADAR_ERROR_CODES);
export type RadarErrorCode = z.infer<typeof radarErrorCodeSchema>;

/** Messages français (ton neutre, aucune urgence artificielle, aucun vocabulaire d'achat). */
export const RADAR_ERROR_MESSAGES: Readonly<Record<RadarErrorCode, string>> = {
  RADAR_PLAN_REQUIRED:
    'Le radar des nouveaux tokens fait partie du plan Pro. Tu peux l’essayer gratuitement pendant 7 jours, sans carte bancaire.',
  RADAR_DISABLED: 'Le radar des nouveaux tokens n’est pas disponible pour le moment.',
};
