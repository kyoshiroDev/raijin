import { HttpClient } from '@angular/common/http';
import { Injectable, Injector, inject, signal } from '@angular/core';
import type { RadarAccessResponse } from '@raijin/shared-contracts';
import { AuthStore } from '../auth/auth.store';
import { API_BASE_URL } from '../config/api-config';
import { runAfterFirstRoute } from '../util/idle';
import { readRadarAccess } from './radar-access-shape';

/**
 * Radar ouvert ou coupé (décision D3, docs/RADAR.md §2) : l'app n'a **aucun** drapeau propre, elle lit `enabled`
 * dans `GET radar/access`. **Masqué par défaut** : tant que l'API n'a pas répondu `enabled: true` (réponse absente,
 * inattendue ou en erreur), aucune entrée « Radar » n'est affichée. Jamais affiché puis retiré : pas de clignotement
 * sur une prod coupée.
 *
 * Une seule lecture par chargement de l'app, après le premier rendu de la route et une fois la session connue
 * (pas de rafraîchissement de session concurrent de `AuthStore`). Sur `/radar`, `RadarStore` transmet les droits
 * qu'il a déjà reçus (`report`, préchargement lancé avec le HTML compris) : aucune seconde requête.
 * Validation sans Zod (`readRadarAccess`) : service chargé au démarrage.
 */
@Injectable({ providedIn: 'root' })
export class RadarAvailability {
  private readonly injector = inject(Injector);
  private readonly current = signal(false);
  private known = false;
  private started = false;
  private request: Promise<boolean> | null = null;

  /** Vrai seulement après une réponse `enabled: true` de l'API. */
  readonly open = this.current.asReadonly();

  /** Droits reçus ailleurs (écran `/radar`) : font foi, la lecture d'appoint n'est plus nécessaire. */
  report(access: Pick<RadarAccessResponse, 'enabled'>): void {
    this.known = true;
    this.current.set(access.enabled);
  }

  /** À appeler dans un contexte d'injection (coquille de l'app) : lecture après le premier rendu de la route. */
  startAfterFirstRoute(): void {
    if (this.started) return;
    this.started = true;
    runAfterFirstRoute(() => void this.ensure());
  }

  /** Lit `GET radar/access` si l'état n'est pas encore connu ; résout l'état (un échec laisse le radar masqué). */
  ensure(): Promise<boolean> {
    if (this.known) return Promise.resolve(this.current());
    this.request ??= this.fetch().finally(() => (this.request = null));
    return this.request;
  }

  private async fetch(): Promise<boolean> {
    await this.injector.get(AuthStore).whenReady().catch(() => undefined);
    if (this.known) return this.current();
    const http = this.injector.get(HttpClient);
    const base = this.injector.get(API_BASE_URL);
    return new Promise<boolean>((resolve) => {
      http.get(`${base}/radar/access`).subscribe({
        next: (body) => {
          try {
            const access = readRadarAccess(body);
            if (!this.known) this.report(access);
          } catch {
            // Réponse inattendue : radar masqué (aucune décision prise, une prochaine visite relira).
          }
          resolve(this.current());
        },
        error: () => resolve(this.current()),
      });
    });
  }
}
