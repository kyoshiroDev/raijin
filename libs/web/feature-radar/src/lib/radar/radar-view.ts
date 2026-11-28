import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { RadarItem, RadarMeta, RadarSourceState, RadarVerdictFilter } from '@raijin/shared-contracts';
import type { ClientError, RadarStatus } from '@raijin/web-data-access';
import { RjButton, RjCard, RjEmptyState, RjErrorState, RjIcon, RjMascot, RjSkeleton } from '@raijin/web-ui';
import { RADAR_DISCLAIMER, trialOfferText } from './labels';
import { VERDICT_FILTERS, filterLabel, formatFullDate, formatRelative, plural, troubledSourcesText } from './format';
import { RjRadarItemCard } from './radar-item-card';

/**
 * Accroche du Gratuit et du visiteur (aucune donnée de token) :
 * - `signed-out` : visiteur, inscription (l'essai Pro démarre à la confirmation de l'e-mail) ;
 * - `verify-email` : compte non confirmé ;
 * - `trial-ended` : essai Pro terminé ;
 * - `free` : plan Gratuit.
 */
export type RadarTeaser = 'signed-out' | 'verify-email' | 'trial-ended' | 'free';

/** Phrase de couverture (docs/RADAR.md §9) : la liste est partielle, et on le dit. */
export const RADAR_COVERAGE_TEXT = 'Tokens Solana récents ayant publié un profil sur DexScreener. La liste n’est pas exhaustive.';

/** Ce que montre le radar (accroche, sans donnée). */
export const RADAR_FEATURES = [
  { icon: 'clock', text: 'Les tokens Solana découverts ces dernières heures, du plus récent au plus ancien. Jamais d’autre ordre.' },
  { icon: 'safe', text: 'Un verdict Raijin pour chacun (Sain, Prudence ou Danger) et ses contrôles clés : autorités, liquidité, holders, RugCheck.' },
  { icon: 'unavailable', text: 'Ce qui n’a pas pu être vérifié est affiché « Non vérifié », jamais deviné.' },
] as const;

const SKELETON_CARDS = [1, 2, 3, 4, 5, 6] as const;

/**
 * Écran radar, partie présentation (`/radar` et page `/_design/radar`) : en-tête et mentions,
 * filtre par verdict, liste triée par date (jamais d'autre tri), et tous les états (squelettes,
 * vide, erreur, dégradé, en pause, fin de liste, accroche Pro). Aucune requête ici : `RadarPage`
 * branche `RadarStore`, la démo branche des données fictives.
 */
@Component({
  selector: 'rj-radar-view',
  imports: [RouterLink, RjButton, RjCard, RjEmptyState, RjErrorState, RjIcon, RjMascot, RjSkeleton, RjRadarItemCard],
  template: `
    <div class="flex flex-col gap-6 md:gap-8">
      <header class="flex flex-col gap-2">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 class="font-display text-h2 text-ink md:text-h1">Radar des nouveaux tokens</h1>
          <span class="inline-flex items-center rounded-sm border border-line-strong px-2 py-0.5 text-label font-semibold text-ink-muted">Pro</span>
        </div>
        <p class="max-w-2xl text-body text-ink-muted" data-coverage-text>{{ coverageText }}</p>
        @if (updatedText(); as updated) {
          <p class="flex items-start gap-1.5 text-body-sm text-ink-muted" data-updated>
            <rj-icon name="retry" [size]="16" class="mt-0.5 shrink-0" />
            <span [attr.title]="updatedFull()">{{ updated }}</span>
          </p>
        }
      </header>

      <p class="flex items-start gap-3 rounded-lg border border-line-strong bg-surface-raised p-4 text-body text-ink" role="note" data-disclaimer-top>
        <rj-icon name="info" [size]="20" class="mt-0.5 shrink-0 text-info" />
        <span>{{ disclaimer }}</span>
      </p>

      @if (showFilters()) {
        <div class="flex flex-col gap-2">
          <p id="rj-radar-filter-label" class="text-body-sm font-medium text-ink">Filtrer par verdict</p>
          <div class="flex flex-wrap gap-2" role="group" aria-labelledby="rj-radar-filter-label" data-filters>
            @for (option of filters; track option.label) {
              @let selected = option.value === verdict();
              <button
                type="button"
                [attr.aria-pressed]="selected"
                [attr.data-filter]="option.value ?? 'all'"
                [class]="
                  'inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-body-sm sm:px-4 font-medium transition-colors duration-150 ease-raijin focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring ' +
                  (selected ? 'border-ink bg-surface-raised text-ink' : 'border-line text-ink-muted hover:border-line-strong hover:text-ink')
                "
                (click)="verdictChange.emit(option.value)"
              >
                <rj-icon [name]="option.icon" [size]="16" [class]="option.tone" />{{ option.label }}
              </button>
            }
          </div>
        </div>
      }

      @if (status() === 'ready' && paused()) {
        <p class="flex items-start gap-3 rounded-lg border border-line-strong bg-surface p-4 text-body text-ink" role="status" data-paused>
          <rj-icon name="pause" [size]="20" class="mt-0.5 shrink-0 text-ink-muted" />
          <span><strong class="font-semibold">Radar en pause.</strong> La liste affichée est la dernière disponible : elle n’est pas mise à jour pour l’instant.</span>
        </p>
      } @else if (status() === 'ready' && degraded()) {
        <p class="flex items-start gap-3 rounded-lg border border-warn/40 bg-warn/10 p-4 text-body text-ink" role="status" data-degraded>
          <rj-icon name="warn" [size]="20" class="mt-0.5 shrink-0 text-warn" />
          <span
            ><strong class="font-semibold">Liste partielle.</strong> {{ troubledText() }} Les contrôles concernés sont marqués « Non vérifié » et les tokens sans
            verdict restent « En attente ».</span
          >
        </p>
      }
      @if (status() === 'ready' && refreshError()) {
        <p class="flex items-start gap-3 text-body-sm text-ink-muted" role="status" data-refresh-error>
          <rj-icon name="circleAlert" [size]="16" class="mt-0.5 shrink-0" />
          <span>La dernière mise à jour automatique n’a pas abouti : la liste affichée est la précédente. Nouvel essai dans quelques minutes.</span>
        </p>
      }

      @switch (status()) {
        @case ('plan-required') {
          <rj-card [attr.data-access]="teaser()">
            <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:gap-6">
              <rj-mascot pose="hero" size="sm" class="self-center sm:self-start" />
              <div class="flex min-w-0 flex-col gap-1">
                <h2 class="font-display text-h3 text-ink">Le radar fait partie de Raijin Pro</h2>
                <p class="text-body text-ink-muted" data-plan-text>{{ teaserText() }}</p>
              </div>
            </div>
            <ul class="flex flex-col gap-3 border-t border-line pt-4" data-features>
              @for (feature of features; track feature.text) {
                <li class="flex items-start gap-3 text-body text-ink">
                  <rj-icon [name]="feature.icon" [size]="20" class="mt-0.5 shrink-0 text-ink-muted" />
                  <span>{{ feature.text }}</span>
                </li>
              }
            </ul>
            <div rjCardFooter class="flex flex-col gap-2 pt-1 sm:flex-row sm:flex-wrap">
              @switch (teaser()) {
                @case ('signed-out') {
                  <a rjButton="primary" routerLink="/compte/inscription" [queryParams]="redirect" icon="compte">Créer un compte</a>
                  <a rjButton="secondary" routerLink="/compte/connexion" [queryParams]="redirect">Se connecter</a>
                }
                @case ('verify-email') {
                  <a rjButton="primary" routerLink="/compte/verifier-email" icon="mail">Confirmer mon adresse</a>
                }
                @default {
                  <a rjButton="primary" routerLink="/abonnement" icon="safe">Voir l’offre Pro</a>
                }
              }
            </div>
          </rj-card>
        }
        @case ('error') {
          <rj-error-state title="Raijin n’a pas pu charger le radar" [description]="errorText()" [retrying]="retrying()" (retry)="retry.emit()" />
        }
        @case ('ready') {
          @if (items().length === 0) {
            <rj-empty-state [title]="emptyTitle()" [description]="emptyText()">
              @if (verdict() !== null) {
                <button type="button" rjButton="secondary" icon="radar" (click)="verdictChange.emit(null)">Voir tous les verdicts</button>
              }
            </rj-empty-state>
          } @else {
            <section class="flex flex-col gap-4" aria-labelledby="rj-radar-list-title">
              <div class="flex flex-col gap-1">
                <h2 id="rj-radar-list-title" class="font-display text-h3 text-ink">Du plus récent au plus ancien</h2>
                <p class="text-body-sm text-ink-muted">
                  Noms et symboles sont déclarés par les créateurs des tokens : Raijin ne peut pas les garantir, fie-toi à l’adresse.
                </p>
              </div>
              <ul class="grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6 xl:grid-cols-3" aria-label="Tokens du radar, du plus récent au plus ancien" data-items>
                @for (item of items(); track item.mint) {
                  <li class="min-w-0">
                    <rj-radar-item-card [item]="item" [now]="now()" />
                  </li>
                }
              </ul>

              <div class="flex flex-col items-center gap-2 pt-2 text-center">
                @if (hasMore()) {
                  @if (moreError(); as error) {
                    <p class="text-body-sm text-ink-muted" role="alert" data-more-error>{{ error.message }}</p>
                  }
                  <button type="button" rjButton="secondary" [icon]="moreError() ? 'retry' : null" [loading]="loadingMore()" (click)="loadMore.emit()" data-load-more>
                    {{ moreError() ? 'Réessayer' : 'Charger plus' }}
                  </button>
                } @else {
                  <p class="flex items-center gap-2 text-body-sm text-ink-muted" data-end>
                    <rj-icon name="clock" [size]="16" class="shrink-0" />{{ endText() }}
                  </p>
                }
              </div>
            </section>
          }
        }
        @default {
          <div class="flex flex-col gap-4" role="status" aria-busy="true" aria-label="Chargement du radar" data-loading>
            <rj-skeleton class="h-6 w-56 max-w-full" />
            <div class="grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6 xl:grid-cols-3">
              @for (card of skeletonCards; track card) {
                <rj-card>
                  <div class="flex items-start justify-between gap-3">
                    <div class="flex flex-1 flex-col gap-2"><rj-skeleton class="h-5 w-32" /><rj-skeleton class="h-4 w-16" /></div>
                    <rj-skeleton class="h-7 w-24" />
                  </div>
                  <rj-skeleton class="h-4 w-48 max-w-full" />
                  <rj-skeleton class="h-9 w-40" />
                  <div class="flex flex-col gap-2"><rj-skeleton class="h-4 w-full" /><rj-skeleton class="h-4 w-3/4" /></div>
                  <div class="flex flex-col gap-3 border-t border-line pt-3">
                    <rj-skeleton class="h-4 w-full" /><rj-skeleton class="h-4 w-full" /><rj-skeleton class="h-4 w-full" /><rj-skeleton class="h-4 w-full" /><rj-skeleton class="h-4 w-full" />
                  </div>
                  <rj-skeleton rjCardFooter shape="block" class="h-11" />
                </rj-card>
              }
            </div>
          </div>
        }
      }

      <p class="sr-only" aria-live="polite">{{ announcement() }}</p>

      <footer class="flex flex-col gap-3 border-t border-line pt-6">
        @if (status() === 'ready' && items().length > 0) {
          <ul class="flex flex-col gap-2 text-body-sm text-ink-muted" aria-label="À savoir" data-notes>
            <li class="flex items-start gap-2">
              <rj-icon name="warn" [size]="16" class="mt-0.5 shrink-0" />
              <span>Un token très récent est presque toujours en Prudence : le recul manque pour juger son pool.</span>
            </li>
            <li class="flex items-start gap-2">
              <rj-icon name="unavailable" [size]="16" class="mt-0.5 shrink-0" />
              <span>La revente possible n’est pas vérifiée par le radar : l’analyse complète la simule.</span>
            </li>
          </ul>
        }
        <p class="text-label text-ink-muted" data-attribution-footer>
          Contrôles du radar : données RugCheck et DexScreener, lues par Raijin. Chaque carte renvoie vers la page RugCheck du token.
        </p>
        <p class="text-label text-ink-muted" data-disclaimer-bottom>
          {{ disclaimer }} Raijin informe, il ne recommande aucun token. Les memecoins sont extrêmement risqués : ne mise que ce que tu peux perdre.
        </p>
      </footer>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RjRadarView {
  readonly status = input.required<RadarStatus>();
  readonly items = input<readonly RadarItem[]>([]);
  readonly meta = input<RadarMeta | null>(null);
  readonly verdict = input<RadarVerdictFilter | null>(null);
  readonly error = input<ClientError | null>(null);
  readonly refreshError = input<ClientError | null>(null);
  readonly hasMore = input(false);
  readonly loadingMore = input(false);
  readonly moreError = input<ClientError | null>(null);
  readonly retrying = input(false);
  /** Le compte a accès au radar : filtre affiché (même pendant le chargement d'un filtre). */
  readonly showFilters = input(false);
  readonly teaser = input<RadarTeaser>('free');
  readonly trialDays = input<number | undefined>(undefined);
  readonly windowHours = input<number | null>(null);
  readonly refreshMinutes = input<number | null>(null);
  readonly troubledSources = input<readonly RadarSourceState[]>([]);
  /** Horloge (ms) des durées relatives, rafraîchie par la page. */
  readonly now = input.required<number>();

  readonly verdictChange = output<RadarVerdictFilter | null>();
  readonly loadMore = output<void>();
  readonly retry = output<void>();

  protected readonly disclaimer = RADAR_DISCLAIMER;
  protected readonly coverageText = RADAR_COVERAGE_TEXT;
  protected readonly features = RADAR_FEATURES;
  protected readonly filters = VERDICT_FILTERS;
  protected readonly skeletonCards = SKELETON_CARDS;
  protected readonly redirect = { redirect: '/radar' };

  protected readonly degraded = computed(() => this.meta()?.status === 'degraded');
  protected readonly paused = computed(() => this.meta()?.status === 'paused');
  protected readonly troubledText = computed(() => troubledSourcesText(this.troubledSources()));
  private readonly hours = computed(() => this.windowHours() ?? 24);

  protected readonly updatedText = computed(() => {
    if (this.status() !== 'ready') return '';
    const meta = this.meta();
    if (!meta) return '';
    const every = this.refreshMinutes() ?? meta.refreshMinutes;
    const frequency = `Rafraîchi toutes les ${every}\u00a0min.`;
    return meta.refreshedAt ? `Mis à jour ${formatRelative(meta.refreshedAt, this.now())}. ${frequency}` : `Pas encore mis à jour. ${frequency}`;
  });
  protected readonly updatedFull = computed(() => {
    const at = this.meta()?.refreshedAt;
    return at ? formatFullDate(at) : null;
  });

  protected readonly errorText = computed(
    () => this.error()?.message || 'Vérifie ta connexion puis réessaie. Si ça continue, le radar est peut-être indisponible pour quelques minutes.',
  );

  protected readonly emptyTitle = computed(() => {
    const verdict = this.verdict();
    return verdict === null
      ? `Aucun nouveau token dans les dernières ${this.hours()}\u00a0h`
      : `Aucun token « ${filterLabel(verdict)} » dans les dernières ${this.hours()}\u00a0h`;
  });
  protected readonly emptyText = computed(() =>
    this.verdict() === null
      ? 'Raijin n’a découvert aucun token récent sur DexScreener pour l’instant. La liste se met à jour toute seule.'
      : 'Aucun token de la liste ne correspond à ce filtre pour l’instant.',
  );
  protected readonly endText = computed(() => `Plus ancien que ${this.hours()}\u00a0h : hors du radar.`);

  protected readonly teaserText = computed(() => {
    const offer = trialOfferText(this.trialDays());
    switch (this.teaser()) {
      case 'signed-out':
        return `Crée un compte gratuit et confirme ton e-mail : ton essai Pro démarre automatiquement et inclut le radar. ${offer}`;
      case 'verify-email':
        return `Confirme ton adresse e-mail : ton essai Pro démarre alors automatiquement et inclut le radar. ${offer}`;
      case 'trial-ended':
        return 'Ton essai Pro est terminé. Le radar reste disponible avec le plan Pro, que tu peux activer depuis la page Abonnement quand tu le souhaites.';
      default:
        return 'Le plan Pro ajoute le radar des nouveaux tokens, le scan de wallet et les alertes push. Tu peux l’activer depuis la page Abonnement quand tu le souhaites.';
    }
  });

  protected readonly announcement = computed(() => {
    switch (this.status()) {
      case 'loading':
        return 'Chargement du radar.';
      case 'ready': {
        const count = this.items().length;
        const filter = this.verdict() === null ? '' : ` (filtre ${filterLabel(this.verdict())})`;
        return count === 0 ? `Aucun token${filter}.` : `${plural(count, 'token affiché', 'tokens affichés')}${filter}.`;
      }
      default:
        return '';
    }
  });
}
