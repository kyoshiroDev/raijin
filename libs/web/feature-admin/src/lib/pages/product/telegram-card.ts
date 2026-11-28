import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import type { AdminPeriod, AdminTelegramStats } from '@raijin/shared-contracts';
import { createAdminReport } from '@raijin/web-data-access';
import { RjErrorState, RjSkeleton } from '@raijin/web-ui';
import { RjAdminPanel, RjChart, RjKpiCard, RjKpiGrid, formatDay, type RjChartDataset } from '../../ui';
import { reloadOn } from '../shared/page-helpers';
import { AdminTelegramApi, telegramDays } from './telegram-api';

/**
 * Carte « Telegram » de l'écran Produit (docs/BOT.md §9) : usage du bot (utilisateurs actifs, groupes où il est
 * présent, comptes liés, part des analyses en privé), analyses par jour privé / groupe, clics vers l'app et
 * conversions venues du bot. Agrégats seulement : aucun identifiant Telegram ni utilisateur. Se recharge avec la
 * période de l'écran ; une erreur reste locale à la carte.
 */
@Component({
  selector: 'rj-admin-telegram-card',
  imports: [RjAdminPanel, RjKpiGrid, RjKpiCard, RjChart, RjErrorState, RjSkeleton],
  template: `
    <rj-admin-panel title="Bot Telegram" [description]="description()">
      @if (report.data(); as stats) {
        <div class="flex flex-col gap-4" [class.opacity-60]="report.status() === 'loading'" [attr.aria-busy]="report.status() === 'loading'">
          <rj-kpi-grid>
            <rj-kpi-card label="Utilisateurs actifs" [value]="stats.activeUsers" />
            <rj-kpi-card label="Groupes où le bot est présent" [value]="stats.activeGroups" />
            <rj-kpi-card label="Comptes Raijin liés" [value]="stats.linkedAccounts" />
            <rj-kpi-card label="Analyses en privé" unit="ratio" [value]="stats.privateShare" [status]="stats.privateShare === null ? 'unavailable' : 'ok'" />
            <rj-kpi-card label="Clics « Analyse complète »" [value]="stats.fullAnalysisClicks" />
            <rj-kpi-card label="Clics « Passer Pro »" [value]="stats.proClicks" />
            <rj-kpi-card label="Essais venus du bot" [value]="stats.trialsFromBot" />
            <rj-kpi-card label="Abonnés Pro venus du bot" [value]="stats.proFromBot" />
          </rj-kpi-grid>
          <rj-chart type="bar" title="Analyses du bot par jour" unit="count" [labels]="chart().labels" [datasets]="chart().datasets" />
          <p class="text-body-sm text-ink-muted" data-testid="telegram-groups-note">
            Groupes : nombre de groupes où le bot est présent aujourd’hui. Les analyses ne sont pas rattachées à un groupe,
            les groupes actifs sur la période ne sont donc pas mesurés.
          </p>
        </div>
      } @else if (report.status() === 'error') {
        <rj-error-state title="Impossible de charger la carte Telegram" description="L’API n’a pas répondu. Réessaie dans un instant." (retry)="reload()" />
      } @else {
        <div class="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4 xl:grid-cols-4" role="status" aria-busy="true" aria-label="Chargement des chiffres du bot Telegram">
          @for (i of skeletons; track i) {
            <rj-skeleton shape="block" class="h-28 md:h-32" />
          }
        </div>
      }
    </rj-admin-panel>
  `,
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RjAdminTelegramCard {
  private readonly api = inject(AdminTelegramApi);
  readonly period = input.required<AdminPeriod>();
  protected readonly report = createAdminReport<AdminTelegramStats>();
  protected readonly days = computed(() => telegramDays(this.period()));
  protected readonly skeletons = [0, 1, 2, 3];

  protected readonly description = computed(() => `Usage et conversions sur les ${this.days()} derniers jours, aujourd’hui inclus`);

  protected readonly chart = computed<{ labels: string[]; datasets: RjChartDataset[] }>(() => {
    const perDay = this.report.data()?.perDay ?? [];
    return {
      labels: perDay.map((day) => formatDay(day.date)),
      datasets: [
        { label: 'En privé', data: perDay.map((day) => day.privateScans), tone: 'primary' },
        { label: 'En groupe', data: perDay.map((day) => day.groupScans), tone: 'info' },
      ],
    };
  });

  constructor() {
    reloadOn(this.days, this.report, (days) => this.api.stats(days));
  }

  protected reload(): void {
    void this.report.load(() => this.api.stats(this.days()));
  }
}
