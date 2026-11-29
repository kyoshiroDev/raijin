// Module virtuel d'Astro (variables publiques du build), inconnu de la règle des frontières Nx.
// eslint-disable-next-line @nx/enforce-module-boundaries
import { RADAR_ENABLED } from 'astro:env/server';
import { isRadarFlagOn } from '@raijin/shared-contracts';

/**
 * Radar des nouveaux tokens ouvert sur cette landing (décision D3, docs/RADAR.md §2) : lu **au build** dans
 * `RADAR_ENABLED` (`0` ou `1`, défaut `0`). Coupé : aucune mention du radar (tarifs, FAQ, JSON-LD, descriptions).
 */
export const RADAR_OPEN: boolean = isRadarFlagOn(RADAR_ENABLED);

/** Identifiant de l'entrée de la FAQ consacrée au radar (`src/content/faq.json`). */
export const RADAR_FAQ_ID = 'radar';
