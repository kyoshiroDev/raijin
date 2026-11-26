import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import type { RadarItem, RadarMeta, RadarSourceState, RadarVerdictFilter } from '@raijin/shared-contracts';
import { fakeRadarItems, fakeRadarMeta, type ClientError, type RadarStatus } from '@raijin/web-data-access';
import { map } from 'rxjs';
import { RjRadarView, type RadarTeaser } from './radar-view';

/** Horloge figée des données fictives (`radar-fixtures`) : durées relatives stables pour les captures. */
const DEMO_NOW = Date.parse('2026-11-26T10:00:00.000Z');

const NETWORK_ERROR: ClientError = {
  code: 'NETWORK_ERROR',
  message: 'Impossible de joindre Raijin. Vérifie ta connexion puis réessaie.',
  status: 0,
};

interface DemoState {
  readonly id: string;
  readonly label: string;
  readonly status: RadarStatus;
  readonly items?: readonly RadarItem[];
  readonly meta?: Partial<RadarMeta>;
  readonly verdict?: RadarVerdictFilter;
  readonly hasMore?: boolean;
  readonly moreError?: boolean;
  readonly refreshError?: boolean;
  readonly error?: boolean;
  readonly teaser?: RadarTeaser;
}

const TROUBLED: readonly RadarSourceState[] = [{ id: 'rugcheck', state: 'down' }];

/** Variantes de l'écran radar, une par état de docs/RADAR.md §9 (`?etat=<id>` pour les captures). */
export const RADAR_DEMO_STATES: readonly DemoState[] = [
  { id: 'liste', label: 'Liste', status: 'ready', hasMore: true },
  { id: 'chargement', label: 'Chargement', status: 'loading' },
  { id: 'vide', label: 'Vide', status: 'ready', items: [] },
  { id: 'vide-filtre', label: 'Vide (filtre)', status: 'ready', items: [], verdict: 'danger' },
  { id: 'erreur', label: 'Erreur', status: 'error', error: true },
  { id: 'degrade', label: 'Dégradé', status: 'ready', meta: { status: 'degraded', sources: [{ id: 'dexscreener', state: 'ok' }, ...TROUBLED] } },
  { id: 'pause', label: 'En pause', status: 'ready', meta: { status: 'paused' } },
  { id: 'rafraichissement', label: 'Mise à jour en échec', status: 'ready', refreshError: true, hasMore: true },
  { id: 'charger-plus', label: '« Charger plus » en échec', status: 'ready', hasMore: true, moreError: true },
  { id: 'fin', label: 'Fin de liste', status: 'ready' },
  { id: 'visiteur', label: 'Accroche visiteur', status: 'plan-required', teaser: 'signed-out' },
  { id: 'gratuit', label: 'Accroche Gratuit', status: 'plan-required', teaser: 'free' },
  { id: 'email', label: 'Accroche e-mail à confirmer', status: 'plan-required', teaser: 'verify-email' },
  { id: 'essai-termine', label: 'Accroche essai terminé', status: 'plan-required', teaser: 'trial-ended' },
];

/**
 * Démonstration de l'écran radar avec des données fictives (développement seulement :
 * `/_design/radar`). Un seul état affiché à la fois, choisi par les puces ou `?etat=`.
 */
@Component({
  selector: 'rj-radar-demo-page',
  imports: [RjRadarView],
  template: `
    <div class="flex flex-col gap-8 md:gap-12">
      <nav class="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4" aria-labelledby="rj-radar-demo-title">
        <p id="rj-radar-demo-title" class="text-label font-semibold uppercase tracking-widest text-ink-muted">Référence interne · états du radar</p>
        <div class="flex flex-wrap gap-2">
          @for (option of states; track option.id) {
            <button
              type="button"
              [attr.aria-pressed]="option.id === state().id"
              [class]="
                'inline-flex min-h-11 items-center rounded-full border px-4 text-body-sm font-medium transition-colors duration-150 ease-raijin focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ' +
                (option.id === state().id ? 'border-ink bg-surface-raised text-ink' : 'border-line text-ink-muted hover:border-line-strong hover:text-ink')
              "
              (click)="select(option.id)"
            >
              {{ option.label }}
            </button>
          }
        </div>
      </nav>

      <rj-radar-view
        [status]="state().status"
        [items]="items()"
        [meta]="meta()"
        [verdict]="verdict()"
        [error]="state().error ? networkError : null"
        [refreshError]="state().refreshError ? networkError : null"
        [hasMore]="state().hasMore ?? false"
        [loadingMore]="loadingMore()"
        [moreError]="state().moreError ? networkError : null"
        [showFilters]="state().status !== 'plan-required' && state().status !== 'error'"
        [teaser]="state().teaser ?? 'free'"
        [windowHours]="24"
        [refreshMinutes]="5"
        [troubledSources]="troubled()"
        [now]="now"
        (verdictChange)="filter.set($event)"
        (loadMore)="loadingMore.set(!loadingMore())"
      />
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RadarDemoPage {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly states = RADAR_DEMO_STATES;
  protected readonly networkError = NETWORK_ERROR;
  protected readonly now = DEMO_NOW;
  protected readonly loadingMore = signal(false);
  protected readonly filter = signal<RadarVerdictFilter | null | undefined>(undefined);

  private readonly stateId = toSignal(this.route.queryParamMap.pipe(map((params) => params.get('etat'))), { initialValue: null });
  protected readonly state = computed(() => RADAR_DEMO_STATES.find((s) => s.id === this.stateId()) ?? (RADAR_DEMO_STATES[0] as DemoState));
  protected readonly verdict = computed(() => {
    const chosen = this.filter();
    return chosen === undefined ? (this.state().verdict ?? null) : chosen;
  });
  protected readonly items = computed(() => {
    const all = this.state().items ?? fakeRadarItems();
    const verdict = this.verdict();
    if (verdict === null) return all;
    return all.filter((item) => (item.assessment.status === 'pending' ? verdict === 'pending' : item.assessment.verdict === verdict));
  });
  protected readonly meta = computed(() => fakeRadarMeta(this.state().meta ?? {}));
  protected readonly troubled = computed(() => this.meta().sources.filter((source) => source.state !== 'ok'));

  protected select(id: string): void {
    this.filter.set(undefined);
    this.loadingMore.set(false);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { etat: id }, replaceUrl: true });
  }
}
