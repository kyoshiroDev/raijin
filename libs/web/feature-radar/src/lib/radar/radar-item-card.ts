import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { RadarItem } from '@raijin/shared-contracts';
import { SAFE_VERDICT_REMINDER } from './labels';
import { RjAddressChip, RjButton, RjCard, RjIcon, RjVerdictBadge } from '@raijin/web-ui';
import { rugcheckTokenUrl, coverageText, formatFullDate, formatRelative, hasName, keyChecks, originText, pendingText, tokenLabel, tokenSymbol } from './format';

/**
 * Carte d'un token du radar : nom et symbole (non fiables, texte), date de découverte, provenance,
 * verdict Raijin (icône + mot) ou « En attente », 5 contrôles clés (icône + mot, « Non vérifié »
 * avec son motif), mention « Données RugCheck » avec lien vers la page RugCheck du token (reconstruit depuis le mint
 * validé), autres sources publiques et lien vers l'analyse complète. Aucun prix, volume ni market cap.
 * Pleine hauteur de sa cellule : les cartes d'une même rangée ont la même hauteur.
 */
@Component({
  selector: 'rj-radar-item-card',
  imports: [RouterLink, RjAddressChip, RjButton, RjCard, RjIcon, RjVerdictBadge],
  template: `
    <rj-card>
      <div class="flex items-start justify-between gap-3">
        <h3 class="flex min-w-0 flex-col" [id]="headingId()">
          <span
            [class]="'truncate font-display text-h3 ' + (named() ? 'text-ink' : 'font-mono text-body text-ink-muted')"
            [attr.title]="name()"
            data-token-name
            >{{ name() }}</span
          >
          @if (symbol(); as symbol) {
            <span class="truncate text-body-sm text-ink-muted" [attr.title]="symbol" data-token-symbol>{{ symbol }}</span>
          }
        </h3>
        @if (assessed(); as assessed) {
          <rj-verdict-badge [verdict]="assessed.verdict" />
        } @else {
          <span
            role="status"
            aria-label="Verdict : en attente"
            class="inline-flex shrink-0 items-center gap-1.5 rounded-sm border border-line-strong px-2 py-1 text-body-sm font-semibold text-ink-muted"
            data-verdict="pending"
          >
            <rj-icon name="clock" [size]="16" />En attente
          </span>
        }
      </div>

      <div class="-mt-1 flex flex-col gap-0.5 text-label text-ink-muted" data-origin>
        <p class="flex items-center gap-1.5">
          <rj-icon name="clock" [size]="16" class="shrink-0" />
          <time [attr.datetime]="item().discoveredAt" [attr.title]="discoveredFull()">Découvert {{ discovered() }}</time>
        </p>
        <p class="pl-5.5">{{ origin() }}</p>
      </div>

      <rj-address-chip [address]="item().mint" label="Adresse du token" />

      @if (assessed(); as assessed) {
        <div class="flex flex-col gap-1.5">
          <p class="flex flex-wrap items-center gap-x-1.5 text-label font-medium text-ink-muted" data-coverage>
            <rj-icon name="circleCheck" [size]="16" class="shrink-0" />
            <span>{{ coverage() }}</span>
            @if (assessed.degraded) {
              <span aria-hidden="true">·</span><span>données partielles</span>
            }
          </p>
          <p class="line-clamp-3 text-body-sm text-ink" [attr.title]="assessed.explanation" data-explanation>{{ assessed.explanation }}</p>
          @if (assessed.verdict === 'safe') {
            <p class="text-body-sm text-ink-muted" data-safe-reminder>{{ safeReminder }}</p>
          }
        </div>
      } @else {
        <p class="text-body-sm text-ink-muted" data-pending>{{ pending() }}</p>
      }

      <ul class="flex flex-col divide-y divide-line border-t border-line" [attr.aria-label]="'Contrôles clés de ' + name()" data-checks>
        @for (check of checks(); track check.id) {
          <li class="flex flex-col gap-0.5 py-2 last:pb-0" [attr.data-check]="check.id" [attr.data-status]="check.status">
            <div class="flex items-start justify-between gap-3">
              <span class="min-w-0 text-body-sm text-ink">{{ check.label }}</span>
              <span [class]="'inline-flex shrink-0 items-center gap-1.5 text-body-sm font-semibold ' + check.tone">
                <rj-icon [name]="check.icon" [size]="16" />{{ check.statusLabel }}
              </span>
            </div>
            @if (check.reason; as reason) {
              <span class="text-label text-ink-muted" data-reason>{{ reason }}</span>
            }
          </li>
        }
      </ul>

      <div rjCardFooter class="flex flex-col gap-2 pt-1">
        <a
          rjButton="secondary"
          [block]="true"
          iconEnd="arrowRight"
          [routerLink]="['/analyse', item().mint]"
          [attr.aria-label]="'Voir l’analyse complète de ' + name()"
          data-analysis-link
        >
          Voir l’analyse complète
        </a>
        <div class="flex flex-col items-center text-center text-label text-ink-muted" data-sources>
          <p class="pt-1" data-attribution>{{ attribution() }}</p>
          <p class="flex flex-wrap items-center justify-center gap-x-4">
            @if (rugcheckUrl(); as url) {
              <a
                [href]="url"
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex min-h-11 items-center gap-1 rounded-sm font-medium text-info underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                [attr.aria-label]="'Voir ' + name() + ' sur RugCheck (nouvel onglet)'"
                data-rugcheck-link
                >Voir sur RugCheck<rj-icon name="external" [size]="16" /></a>
            }
            @for (source of otherSources(); track source.id) {
              <a
                [href]="source.url"
                target="_blank"
                rel="noopener noreferrer nofollow"
                class="inline-flex min-h-11 items-center gap-1 rounded-sm font-medium text-info underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                [attr.aria-label]="source.name + ' (nouvel onglet)'"
                >{{ source.name }}<rj-icon name="external" [size]="16" /></a>
            }
          </p>
        </div>
      </div>
    </rj-card>
  `,
  host: { class: 'block h-full min-w-0' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RjRadarItemCard {
  readonly item = input.required<RadarItem>();
  /** Horloge de l'écran (ms), pour « il y a 12 min » (rafraîchie par la page). */
  readonly now = input.required<number>();

  protected readonly safeReminder = SAFE_VERDICT_REMINDER;
  protected readonly headingId = computed(() => `rj-radar-${this.item().mint}`);
  protected readonly name = computed(() => tokenLabel(this.item().token, this.item().mint));
  protected readonly named = computed(() => hasName(this.item().token));
  protected readonly symbol = computed(() => tokenSymbol(this.item().token));
  protected readonly discovered = computed(() => formatRelative(this.item().discoveredAt, this.now()));
  protected readonly discoveredFull = computed(() => formatFullDate(this.item().discoveredAt));
  protected readonly origin = computed(() => originText(this.item()));
  protected readonly assessed = computed(() => {
    const assessment = this.item().assessment;
    return assessment.status === 'assessed' ? assessment : null;
  });
  protected readonly pending = computed(() => {
    const assessment = this.item().assessment;
    return assessment.status === 'pending' ? pendingText(assessment.reason) : '';
  });
  protected readonly coverage = computed(() => coverageText(this.assessed()?.checksEvaluated ?? 0));
  protected readonly checks = computed(() => keyChecks(this.item().assessment));
  /** Lien RugCheck reconstruit à partir du mint validé (attribution des contrôles). */
  protected readonly rugcheckUrl = computed(() => rugcheckTokenUrl(this.item().mint));
  /** Autres sources publiques (DexScreener) : RugCheck est déjà cité par le lien ci-dessus. */
  protected readonly otherSources = computed(() => this.item().sources.filter((source) => source.id !== 'rugcheck' && source.url !== null));
  /** Mention d'attribution : RugCheck toujours (source des contrôles), plus les autres sources citées. */
  protected readonly attribution = computed(() => ['Données RugCheck', ...this.otherSources().map((source) => source.name)].join(' et '));
}
