import {
  ApplicationConfig,
  isDevMode,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from '@angular/core';
import { provideRouter, withComponentInputBinding, withEnabledBlockingInitialNavigation } from '@angular/router';
import { provideRaijinAuth, provideServiceWorkerRegistration, provideStartupPrefetch } from '@raijin/web-data-access';
import { appRoutes } from './app.routes';

/**
 * Arrivée directe sur `/radar` : le premier rendu attend la fin de la navigation initiale (chunk de l'écran
 * déjà demandé par `provideStartupPrefetch`), pour que la coquille et l'accroche du visiteur partent dans la
 * même image (élément LCP, docs/ARCHITECTURE.md §10.8). Partout ailleurs, navigation initiale non bloquante.
 */
const blockingLanding = /^\/radar\/?$/.test(globalThis.location?.pathname ?? '');

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    provideRouter(appRoutes, withComponentInputBinding(), ...(blockingLanding ? [withEnabledBlockingInitialNavigation()] : [])),
    provideRaijinAuth(),
    // `/analyse/<mint>` : jeton CSRF et `POST analyses` partent au démarrage (requête réclamée par
    // l'écran). Pas de préchargement des contrats : le verdict s'affiche avant la validation Zod.
    provideStartupPrefetch({
      csrf: [/^\/analyse\/[^/]+\/?$/],
      analyze: /^\/analyse\/([^/?#]+)\/?$/,
      // `/t/<mint>` : lecture de la dernière analyse lancée avec le HTML (public/analyse-prefetch.js).
      latest: /^\/t\/([^/?#]+)\/?$/,
      // `/radar` : session et droits lancés avec le HTML, chunk de l'écran demandé au démarrage ; le premier
      // rendu les attend (1 s au plus) pour afficher l'accroche du visiteur d'emblée (docs/ARCHITECTURE.md §10.8).
      radar: { path: /^\/radar\/?$/, preload: () => import('@raijin/web-feature-radar') },
    }),
    // Service worker Angular (cache de la coquille, push) : enregistré une fois l'app stable (30 s
    // au plus), jamais avant le premier rendu ; SwPush arrive avec l'écran Compte (§11.7).
    provideServiceWorkerRegistration(!isDevMode()),
  ],
};
