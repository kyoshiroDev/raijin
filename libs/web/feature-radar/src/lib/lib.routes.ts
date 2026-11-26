import { Route } from '@angular/router';

/**
 * Écran « Radar » (`/radar`, v1.1, docs/RADAR.md), chargé à la demande. Pas de garde (comme
 * `/wallet`) : un visiteur ou un compte Gratuit voit l'écran d'accroche vers le Pro, sans aucune
 * donnée (seul `GET radar/access` est appelé ; `GET radar` répond `RADAR_PLAN_REQUIRED`).
 */
export const webFeatureRadarRoutes: Route[] = [
  {
    path: '',
    loadComponent: () => import('./radar/radar.page').then((m) => m.RadarPage),
  },
];

/** Variantes de l'écran radar avec des données fictives (développement seulement : `/_design/radar`). */
export const loadRadarDemoPage = () => import('./radar/radar-demo.page').then((m) => m.RadarDemoPage);
