import type { Entitlements } from '../billing/plans';

/**
 * Drapeau unique du radar (décision D3 du relecteur, docs/REVIEW.md ; docs/RADAR.md §2).
 *
 * Le radar reste **coupé en production** tant que RugCheck n'a pas autorisé par écrit l'usage payant, ou que ses CGU
 * lues ne l'interdisent pas. Une seule valeur l'ouvre : `1`. Toute autre valeur (vide, `0`, `true`, `yes`…) le coupe.
 *
 * Lecteurs, tous branchés sur la même variable `RADAR_ENABLED` de `infra/.env` (docs/DEPLOY.md) :
 * - l'API (`RADAR_ENABLED`, `loadConfig`) : jobs, `GET radar`, `GET radar/access` (`enabled`) et droits effectifs
 *   (`entitlements.radar` de `GET billing/plans` et de la session) ;
 * - la landing, au build (`RADAR_ENABLED`, astro:env, `0` ou `1`) : ligne des tarifs, FAQ, description de l'accueil.
 *
 * Aucun Zod ici : importé au build par la landing.
 */
export const RADAR_FLAG_ON = '1';

/** Lecture stricte du drapeau : vrai uniquement pour `1` (espaces autour ignorés). */
export function isRadarFlagOn(raw: string | null | undefined): boolean {
  return typeof raw === 'string' && raw.trim() === RADAR_FLAG_ON;
}

/**
 * Droits **effectifs** : le radar du plan (catalogue) ET le radar ouvert. Seule règle de combinaison, partagée par
 * l'API (`planPolicyLimits`) et la landing (`pricing.ts`) : aucun doublon codé en dur.
 */
export function withRadarAvailability<T extends Pick<Entitlements, 'radar'>>(entitlements: T, enabled: boolean): T {
  return entitlements.radar && !enabled ? { ...entitlements, radar: false } : entitlements;
}
