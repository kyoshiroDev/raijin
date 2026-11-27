import { Route } from '@angular/router';
import { RadarPage } from './radar/radar.page';

/**
 * Écran « Radar » (`/radar`, v1.1, docs/RADAR.md), chargé à la demande. Pas de garde (comme
 * `/wallet`) : un visiteur ou un compte Gratuit voit l'écran d'accroche vers le Pro, sans aucune
 * donnée (seul `GET radar/access` est appelé ; `GET radar` répond `RADAR_PLAN_REQUIRED`).
 * Écran importé directement (pas de second `loadComponent`) : le chunk de la feature, déjà chargé à la
 * demande par `apps/web`, contient la page ; un chunk de moins en cascade avant l'accroche (LCP).
 */
export const webFeatureRadarRoutes: Route[] = [
  {
    path: '',
    component: RadarPage,
  },
];

/** Variantes de l'écran radar avec des données fictives (développement seulement : `/_design/radar`). */
export const loadRadarDemoPage = () => import('./radar/radar-demo.page').then((m) => m.RadarDemoPage);
