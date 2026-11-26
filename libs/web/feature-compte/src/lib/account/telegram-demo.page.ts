import { ChangeDetectionStrategy, Component, Injectable, computed, effect, inject, input, viewChild } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import type { TelegramLinkCodeResponse, TelegramLinkStatus } from '@raijin/shared-contracts';
import { TelegramLinkService, fakeTelegramLinkCode, fakeTelegramLinkStatus, fakeTelegramLinked } from '@raijin/web-data-access';
import { RjTelegramSettings } from './telegram-settings';

interface DemoState {
  readonly id: string;
  readonly label: string;
  /** `null` : chargement sans fin ; `'error'` : API injoignable. */
  readonly status: TelegramLinkStatus | 'error' | null;
  /** Deep link demandé à l'ouverture (`'expired'` : lien déjà périmé). */
  readonly code?: 'valid' | 'expired';
}

/** Variantes de la carte Telegram de l'écran Compte (`?etat=<id>` pour les captures). */
export const TELEGRAM_DEMO_STATES: readonly DemoState[] = [
  { id: 'non-relie', label: 'Non relié', status: fakeTelegramLinkStatus() },
  { id: 'lien', label: 'Lien ouvert', status: fakeTelegramLinkStatus(), code: 'valid' },
  { id: 'expire', label: 'Lien expiré', status: fakeTelegramLinkStatus(), code: 'expired' },
  { id: 'relie', label: 'Relié', status: fakeTelegramLinked() },
  { id: 'alertes-coupees', label: 'Alertes coupées', status: fakeTelegramLinked({ alertsEnabled: false }) },
  { id: 'indisponible', label: 'Bientôt disponible', status: fakeTelegramLinkStatus({ available: false }) },
  { id: 'chargement', label: 'Chargement', status: null },
  { id: 'erreur', label: 'Erreur', status: 'error' },
];

const NETWORK_ERROR = () => new HttpErrorResponse({ status: 0, statusText: 'Unknown Error', error: new ProgressEvent('error') });

/** Fausse API : répond selon l'état choisi, sans aucun appel réseau. */
@Injectable()
class DemoTelegramLinkService {
  state: DemoState = TELEGRAM_DEMO_STATES[0] as DemoState;
  private current: TelegramLinkStatus | null = null;

  async status(): Promise<TelegramLinkStatus> {
    // L'état (entrée de la carte) est posé après la création de la carte : lecture au tour suivant.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const status = this.current ?? this.state.status;
    if (status === null) return new Promise(() => undefined);
    if (status === 'error') return Promise.reject(NETWORK_ERROR());
    return Promise.resolve(status);
  }
  createLinkCode(): Promise<TelegramLinkCodeResponse> {
    const offset = this.state.code === 'expired' ? -60_000 : 600_000;
    return Promise.resolve(fakeTelegramLinkCode({ expiresAt: new Date(Date.now() + offset).toISOString() }));
  }
  unlink(): Promise<void> {
    this.current = fakeTelegramLinkStatus();
    return Promise.resolve();
  }
  setAlerts(alertsEnabled: boolean): Promise<TelegramLinkStatus> {
    const base = this.current ?? (typeof this.state.status === 'object' && this.state.status ? this.state.status : fakeTelegramLinked());
    this.current = { ...base, alertsEnabled };
    return Promise.resolve(this.current);
  }
}

/** Une carte par état : la fausse API est propre à chaque instance (recréée au changement d'état). */
@Component({
  selector: 'rj-telegram-demo-card',
  imports: [RjTelegramSettings],
  template: `<rj-telegram-settings />`,
  providers: [DemoTelegramLinkService, { provide: TelegramLinkService, useExisting: DemoTelegramLinkService }],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class RjTelegramDemoCard {
  readonly state = input.required<DemoState>();
  private readonly api = inject(DemoTelegramLinkService);
  private readonly card = viewChild.required(RjTelegramSettings);
  private opened = false;

  constructor() {
    effect(() => {
      this.api.state = this.state();
    });
    // États « lien ouvert » et « lien expiré » : clic simulé sur « Connecter Telegram » une fois l'état lu.
    effect(() => {
      if (!this.state().code || this.opened || this.card().state() !== 'unlinked') return;
      this.opened = true;
      void this.card().startLink();
    });
  }
}

/**
 * Démonstration de la carte Telegram de l'écran Compte avec une fausse API (développement
 * seulement : `/_design/telegram`). Un seul état à la fois, choisi par les puces ou `?etat=`.
 */
@Component({
  selector: 'rj-telegram-demo-page',
  imports: [RjTelegramDemoCard],
  template: `
    <div class="flex flex-col gap-8 md:gap-12">
      <nav class="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4" aria-labelledby="rj-telegram-demo-title">
        <p id="rj-telegram-demo-title" class="text-label font-semibold uppercase tracking-widest text-ink-muted">Référence interne · carte Telegram du compte</p>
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

      <div class="grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6">
        @for (current of [state()]; track current.id) {
          <rj-telegram-demo-card class="md:col-span-2" [state]="current" />
        }
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TelegramDemoPage {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  protected readonly states = TELEGRAM_DEMO_STATES;
  /** `?etat=<id>` (liaison des paramètres de route aux entrées). */
  readonly etat = input<string>();
  protected readonly state = computed(() => TELEGRAM_DEMO_STATES.find((s) => s.id === this.etat()) ?? (TELEGRAM_DEMO_STATES[0] as DemoState));

  protected select(id: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { etat: id }, replaceUrl: true });
  }
}
