import { Route } from '@angular/router';

/**
 * Écran « Radar » (`/radar`, v1.1, docs/RADAR.md), chargé à la demande. Pas de garde : un visiteur
 * ou un compte Gratuit voit l'écran d'accroche vers le Pro, sans aucune donnée (l'API répond
 * `RADAR_PLAN_REQUIRED`). La page `RadarPage` est ajoutée par ui-mobile-first (tâche R6).
 */
export const webFeatureRadarRoutes: Route[] = [];
