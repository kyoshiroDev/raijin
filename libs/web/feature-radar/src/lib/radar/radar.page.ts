import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import type { RadarVerdictFilter } from '@raijin/shared-contracts';
import { Router } from '@angular/router';
import { AuthStore, RadarStore, type RadarStatus } from '@raijin/web-data-access';
import { RjRadarView, type RadarTeaser } from './radar-view';

/** Rafraîchissement des durées relatives (« il y a 3 min »), sans requête. */
const CLOCK_MS = 30_000;

/**
 * Écran « Radar des nouveaux tokens » (`/radar`, docs/RADAR.md §9). Pro et essai Pro : liste triée
 * par date de découverte, rafraîchie au rythme de l'API par `RadarStore` (fourni ici, détruit à la
 * sortie). Gratuit et visiteur : écran d'accroche, la page n'appelle que `GET radar/access` et
 * n'affiche aucune donnée de token. Radar coupé (décision D3, `enabled: false`) : aucun écran radar, redirection
 * vers `/analyse` sans entrée d'historique (squelettes le temps de la redirection, jamais l'accroche Pro).
 */
@Component({
  selector: 'rj-radar-page',
  imports: [RjRadarView],
  providers: [RadarStore],
  template: `
    <rj-radar-view
      [status]="status()"
      [items]="store.items()"
      [meta]="store.meta()"
      [verdict]="store.verdict()"
      [error]="store.error()"
      [refreshError]="store.refreshError()"
      [hasMore]="store.hasMore()"
      [loadingMore]="store.loadingMore()"
      [moreError]="store.moreError()"
      [retrying]="retrying()"
      [showFilters]="showFilters()"
      [teaser]="teaser()"
      [windowHours]="store.windowHours()"
      [refreshMinutes]="store.refreshMinutes()"
      [troubledSources]="store.troubledSources()"
      [now]="now()"
      (verdictChange)="setVerdict($event)"
      (loadMore)="store.loadMore()"
      (retry)="retry()"
    />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RadarPage {
  protected readonly store = inject(RadarStore);
  private readonly auth = inject(AuthStore);
  private readonly router = inject(Router);

  protected readonly now = signal(Date.now());
  protected readonly retrying = signal(false);
  private started = false;

  /** Session inconnue : squelettes ; session en erreur : écran d'erreur (Réessayer relance tout). */
  protected readonly status = computed<RadarStatus>(() => {
    if (this.store.status() === 'disabled') return 'loading';
    if (this.auth.isLoading()) return 'loading';
    if (this.auth.status() === 'error') return 'error';
    return this.store.status() === 'idle' ? 'loading' : this.store.status();
  });
  protected readonly showFilters = computed(() => this.store.access()?.allowed === true && this.status() !== 'plan-required' && this.status() !== 'error');
  protected readonly teaser = computed<RadarTeaser>(() => {
    const user = this.auth.user();
    if (!this.auth.isAuthenticated() || !user) return 'signed-out';
    if (!user.emailVerified) return 'verify-email';
    if (user.trial.status === 'ended') return 'trial-ended';
    return 'free';
  });

  constructor() {
    // Droits demandés tout de suite, en parallèle de la session (lue une fois, idempotent) : l'accroche du
    // visiteur n'attend pas un aller-retour de plus (élément LCP de `/radar`, docs/ARCHITECTURE.md §10.8).
    this.store.prefetchAccess();
    void this.auth.whenReady();
    // Droits retenus une fois la session connue (le visiteur reçoit aussi `allowed: false`, sans donnée).
    effect(() => {
      const ready = !this.auth.isLoading() && this.auth.status() !== 'error';
      untracked(() => {
        if (ready && !this.started) {
          this.started = true;
          void this.store.start({ anonymous: this.auth.status() === 'anonymous' });
        }
      });
    });
    // Radar coupé : l'écran n'existe pas, retour à l'analyse (remplace `/radar` dans l'historique).
    effect(() => {
      if (this.store.status() === 'disabled') untracked(() => void this.router.navigateByUrl('/analyse', { replaceUrl: true }));
    });
    const timer = setInterval(() => this.now.set(Date.now()), CLOCK_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected setVerdict(verdict: RadarVerdictFilter | null): void {
    void this.store.setVerdict(verdict);
  }

  protected async retry(): Promise<void> {
    this.retrying.set(true);
    try {
      if (this.auth.status() === 'error') {
        await this.auth.init(true);
        return;
      }
      await this.store.retry();
    } finally {
      this.retrying.set(false);
    }
  }
}
