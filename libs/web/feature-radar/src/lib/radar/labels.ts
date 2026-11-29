import type { AnalysisCheckId, RadarCheckStatus, RadarDiscoverySource, RadarUnverifiedReason } from '@raijin/shared-contracts';

/**
 * Copies des constantes d'affichage de `@raijin/shared-contracts` utilisées par l'écran radar. Les modules des
 * contrats déclarent aussi des schémas Zod (appels exécutés au chargement) : importer une seule constante
 * faisait entrer tout Zod (≈ 160 kB brut) dans le chunk de `/radar`, téléchargé et évalué avant le premier
 * rendu (LCP et TBT de l'accroche, docs/ARCHITECTURE.md §10.8). Même approche que `feature-analyse/analysis/labels.ts`.
 * L'égalité avec les contrats est vérifiée par `labels.spec.ts` : toute divergence casse les tests.
 */

/** Copie de `RADAR_DISCLAIMER`. */
export const RADAR_DISCLAIMER = 'Liste informative des tokens récents, triée par date. Pas un conseil en investissement.';

/** Copie de `SAFE_VERDICT_REMINDER`. */
export const SAFE_VERDICT_REMINDER = 'Aucun signal détecté ne veut pas dire sans risque.';

/** Copie de `DEFAULT_TRIAL_DAYS`. */
export const DEFAULT_TRIAL_DAYS = 7;

/** Copie de `trialOfferText`. */
export function trialOfferText(days: number = DEFAULT_TRIAL_DAYS): string {
  return `Essaie Pro gratuitement pendant ${days} jours. Sans carte bancaire.`;
}

/** Copie de `ANALYSIS_CHECK_IDS`. */
export const ANALYSIS_CHECK_IDS: readonly AnalysisCheckId[] = [
  'mint_authority',
  'freeze_authority',
  'liquidity',
  'holder_concentration',
  'sell_simulation',
  'metadata_mutable',
  'token_age',
  'creator_history',
  'rugcheck',
];

/** Copie de `RADAR_KEY_CHECK_IDS`. */
export const RADAR_KEY_CHECK_IDS = ['mint_authority', 'freeze_authority', 'liquidity', 'holder_concentration', 'rugcheck'] as const satisfies readonly AnalysisCheckId[];

/** Copie de `RADAR_DISCOVERY_SOURCE_LABELS`. */
export const RADAR_DISCOVERY_SOURCE_LABELS: Readonly<Record<RadarDiscoverySource, string>> = {
  dexscreener_profile: 'Profil DexScreener',
  dexscreener_takeover: 'Reprise communautaire DexScreener',
};

/** Copie de `RADAR_CHECK_STATUS_LABELS`. */
export const RADAR_CHECK_STATUS_LABELS: Readonly<Record<RadarCheckStatus, string>> = {
  ok: 'OK',
  warn: 'Attention',
  danger: 'Danger',
  unverified: 'Non vérifié',
};

/** Copie de `RADAR_UNVERIFIED_REASON_LABELS`. */
export const RADAR_UNVERIFIED_REASON_LABELS: Readonly<Record<RadarUnverifiedReason, string>> = {
  not_in_radar: 'Vérifié par l’analyse complète',
  source_unavailable: 'Source indisponible',
  pending: 'Contrôle en attente',
};
