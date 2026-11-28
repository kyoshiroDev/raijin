import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import type { TelegramLinkCodeResponse, TelegramLinkStatus } from '@raijin/shared-contracts';
import { TelegramLinkService, toClientError } from '@raijin/web-data-access';
import { RjBottomSheet, RjButton, RjCard, RjIcon, RjSkeleton, RjSwitch, RjToastService } from '@raijin/web-ui';

const DATE = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** États affichés par la carte (un attribut `data-telegram-state` par état, pour les tests et les captures). */
export type TelegramCardState = 'loading' | 'error' | 'unavailable' | 'unlinked' | 'pending' | 'expired' | 'linked';

/**
 * Carte « Telegram » de l'écran Compte (docs/BOT.md §6, tâche B8) : relier le compte au bot par un
 * deep link `t.me/<bot>?start=link_<code>` (10 min, usage unique), voir l'état, couper ou rétablir
 * les alertes dans Telegram (actives par défaut à la liaison, décision D3) et délier.
 * Bot non configuré côté serveur (`available: false`) : état « Bientôt disponible », sans bouton.
 * Le nom du bot n'est jamais dans le front : il arrive dans le deep link renvoyé par l'API.
 * Retour depuis Telegram (onglet de nouveau visible) : l'état est relu sans clic.
 */
@Component({
  selector: 'rj-telegram-settings',
  imports: [RjBottomSheet, RjButton, RjCard, RjIcon, RjSkeleton, RjSwitch],
  template: `
    <rj-card>
      <div class="flex flex-col gap-1">
        <h2 id="rj-telegram-title" class="font-display text-h3 text-ink">Telegram</h2>
        <p class="text-body text-ink-muted">Vérifie un token et reçois les alertes de tes suivis directement dans Telegram.</p>
      </div>

      @switch (state()) {
        @case ('loading') {
          <div class="flex flex-col gap-3" role="status" aria-label="Chargement de la liaison Telegram" data-telegram-state="loading">
            <rj-skeleton class="h-5 w-48 max-w-full" />
            <rj-skeleton class="h-4 w-72 max-w-full" />
            <rj-skeleton shape="block" class="h-11 w-full sm:w-52" />
          </div>
        }
        @case ('error') {
          <div class="flex flex-col items-start gap-3" role="alert" data-telegram-state="error">
            <p class="flex items-start gap-2 text-body text-ink">
              <rj-icon name="circleAlert" [size]="20" class="mt-0.5 shrink-0 text-danger" /><span>{{ loadError() }}</span>
            </p>
            <button type="button" rjButton="secondary" icon="retry" [loading]="loading()" (click)="load()">Réessayer</button>
          </div>
        }
        @case ('unavailable') {
          <p class="flex items-start gap-2 rounded-md border border-line bg-surface-raised p-3 text-body-sm text-ink md:p-4" data-telegram-state="unavailable">
            <rj-icon name="clock" [size]="20" class="mt-0.5 shrink-0 text-info" />
            <span><strong class="font-semibold">Bientôt disponible.</strong> Le bot Telegram de Raijin arrive : tu pourras y vérifier un token et recevoir tes alertes. Rien à faire de ton côté pour l’instant.</span>
          </p>
        }
        @case ('unlinked') {
          <div class="flex flex-col gap-3" data-telegram-state="unlinked">
            <p class="flex items-center gap-2 text-body text-ink">
              <rj-icon name="unavailable" [size]="16" class="shrink-0 text-ink-muted" />Non relié
            </p>
            <p class="max-w-prose text-body-sm text-ink-muted">
              Une fois relié, le bot utilise les quotas de ton plan et t’envoie les alertes de tes tokens suivis. Raijin ne voit ni tes messages ni tes contacts Telegram.
            </p>
          </div>
        }
        @case ('pending') {
          <div class="flex flex-col gap-3" data-telegram-state="pending">
            <ol class="flex max-w-prose list-decimal flex-col gap-1 pl-5 text-body text-ink marker:text-ink-muted">
              <li>Ouvre Telegram avec le bouton ci-dessous.</li>
              <li>Dans la conversation avec le bot, touche <strong class="font-semibold">Démarrer</strong>.</li>
              <li>Reviens ici : la liaison s’affiche toute seule.</li>
            </ol>
            <p class="flex items-center gap-2 text-body-sm text-ink-muted">
              <rj-icon name="clock" [size]="16" class="shrink-0" />Lien valable jusqu’à {{ expiresAt() }}, une seule fois.
            </p>
            @if (notYet()) {
              <p class="flex items-start gap-2 text-body-sm text-ink" role="status" data-telegram-not-yet>
                <rj-icon name="info" [size]="16" class="mt-0.5 shrink-0 text-info" /><span>Pas encore relié. Touche « Démarrer » dans Telegram, puis vérifie à nouveau.</span>
              </p>
            }
          </div>
        }
        @case ('expired') {
          <p class="flex items-start gap-2 text-body text-ink" role="status" data-telegram-state="expired">
            <rj-icon name="clock" [size]="20" class="mt-0.5 shrink-0 text-warn" /><span>Le lien a expiré. Génère un nouveau lien pour relier ton compte.</span>
          </p>
        }
        @case ('linked') {
          @if (status(); as status) {
            <div class="grid grid-cols-1 gap-x-8 xl:grid-cols-2" data-telegram-state="linked">
              <dl class="flex flex-col divide-y divide-line">
                <div class="flex flex-col gap-0.5 py-3 first:pt-0 xl:first:pt-3">
                  <dt class="text-body-sm text-ink-muted">Statut</dt>
                  <dd class="flex items-center gap-1.5 text-body text-ink"><rj-icon name="circleCheck" [size]="16" class="shrink-0 text-safe" />Relié</dd>
                </div>
                @if (linkedAt(); as linkedAt) {
                  <div class="flex flex-col gap-0.5 py-3">
                    <dt class="text-body-sm text-ink-muted">Relié depuis le</dt>
                    <dd class="text-body text-ink">{{ linkedAt }}</dd>
                  </div>
                }
              </dl>
              <div class="flex flex-col border-t border-line xl:border-t-0">
                <rj-switch
                  label="Alertes dans Telegram"
                  description="Les alertes de tes tokens suivis arrivent aussi dans ta conversation avec le bot."
                  [checked]="status.alertsEnabled"
                  [busy]="savingAlerts()"
                  (checkedChange)="setAlerts($event)"
                  data-telegram-alerts
                />
              </div>
            </div>
          }
        }
      }

      @if (footer(); as footer) {
        <div rjCardFooter class="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          @switch (footer) {
            @case ('connect') {
              <button type="button" rjButton="secondary" icon="external" class="sm:shrink-0" [loading]="connecting()" (click)="connect()" data-telegram-connect>
                {{ state() === 'expired' ? 'Générer un nouveau lien' : 'Connecter Telegram' }}
              </button>
            }
            @case ('pending') {
              <a rjButton="secondary" icon="external" class="sm:shrink-0" [href]="deepLink()" target="_blank" rel="noopener noreferrer" data-telegram-open>Ouvrir Telegram</a>
              <button type="button" rjButton="ghost" icon="retry" class="sm:shrink-0" [loading]="checking()" (click)="check()" data-telegram-check>Vérifier la liaison</button>
            }
            @case ('linked') {
              <button type="button" rjButton="secondary" icon="close" class="sm:shrink-0" (click)="unlinkOpen.set(true)" data-telegram-unlink>Délier Telegram</button>
            }
          }
        </div>
      }
    </rj-card>

    <rj-bottom-sheet
      [(open)]="unlinkOpen"
      title="Délier Telegram ?"
      description="Le bot ne t’enverra plus d’alertes et ses analyses repasseront à la limite des comptes non reliés. Tu pourras relier ton compte à nouveau quand tu veux."
    >
      <p class="pb-2 text-body-sm text-ink-muted">Tes suivis et tes alertes restent dans l’app.</p>
      <ng-container rjSheetFooter>
        <button type="button" rjButton="ghost" (click)="unlinkOpen.set(false)">Annuler</button>
        <button type="button" rjButton="danger" icon="close" [loading]="unlinking()" (click)="unlink()" data-telegram-unlink-confirm>Délier</button>
      </ng-container>
    </rj-bottom-sheet>
  `,
  host: { id: 'telegram', class: 'block scroll-mt-20' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RjTelegramSettings {
  private readonly api = inject(TelegramLinkService);
  private readonly toasts = inject(RjToastService);
  private readonly document = inject(DOCUMENT);

  protected readonly status = signal<TelegramLinkStatus | null>(null);
  protected readonly code = signal<TelegramLinkCodeResponse | null>(null);
  protected readonly expired = signal(false);
  protected readonly loading = signal(false);
  protected readonly loadError = signal('');
  protected readonly connecting = signal(false);
  protected readonly checking = signal(false);
  protected readonly notYet = signal(false);
  protected readonly savingAlerts = signal(false);
  protected readonly unlinkOpen = signal(false);
  protected readonly unlinking = signal(false);

  readonly state = computed<TelegramCardState>(() => {
    const status = this.status();
    if (!status) return this.loadError() ? 'error' : 'loading';
    if (!status.available) return 'unavailable';
    if (status.linked) return 'linked';
    if (this.expired()) return 'expired';
    return this.code() ? 'pending' : 'unlinked';
  });

  protected readonly footer = computed<'connect' | 'pending' | 'linked' | null>(() => {
    switch (this.state()) {
      case 'unlinked':
      case 'expired':
        return 'connect';
      case 'pending':
        return 'pending';
      case 'linked':
        return 'linked';
      default:
        return null;
    }
  });

  protected readonly deepLink = computed(() => this.code()?.deepLink ?? null);
  protected readonly expiresAt = computed(() => {
    const code = this.code();
    return code ? TIME.format(new Date(code.expiresAt)) : '';
  });
  protected readonly linkedAt = computed(() => {
    const linkedAt = this.status()?.linkedAt;
    return linkedAt ? DATE.format(new Date(linkedAt)) : '';
  });

  private expiryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    const view = this.document.defaultView;
    // Retour depuis Telegram : relire l'état une fois l'onglet revenu au premier plan.
    const onVisible = () => {
      if (this.document.visibilityState === 'visible' && this.state() === 'pending') void this.check(true);
    };
    view?.document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => {
      view?.document.removeEventListener('visibilitychange', onVisible);
      clearTimeout(this.expiryTimer);
    });
    void this.load();
  }

  protected async load(): Promise<void> {
    this.loading.set(true);
    this.loadError.set('');
    try {
      this.status.set(await this.api.status());
    } catch (error) {
      this.loadError.set(`Impossible de charger la liaison Telegram. ${toClientError(error).message}`);
    } finally {
      this.loading.set(false);
    }
  }

  /** Demande un deep link (bouton « Connecter Telegram »). */
  async startLink(): Promise<void> {
    await this.connect();
  }

  protected async connect(): Promise<void> {
    if (this.connecting()) return;
    this.connecting.set(true);
    this.notYet.set(false);
    try {
      const code = await this.api.createLinkCode();
      this.code.set(code);
      this.expired.set(false);
      this.scheduleExpiry(code.expiresAt);
    } catch (error) {
      this.toasts.show(toClientError(error).message, { tone: 'error' });
    } finally {
      this.connecting.set(false);
    }
  }

  /** `silent` : relecture automatique au retour sur l'onglet (aucun message si rien n'a changé). */
  protected async check(silent = false): Promise<void> {
    if (this.checking()) return;
    this.checking.set(true);
    try {
      const status = await this.api.status();
      this.status.set(status);
      if (status.linked) {
        this.clearCode();
        this.toasts.show(
          status.alertsEnabled ? 'Telegram est relié. Les alertes de tes suivis y arrivent aussi.' : 'Telegram est relié à ton compte.',
          { tone: 'success' },
        );
      } else if (!silent) {
        this.notYet.set(true);
      }
    } catch (error) {
      if (!silent) this.toasts.show(toClientError(error).message, { tone: 'error' });
    } finally {
      this.checking.set(false);
    }
  }

  protected async setAlerts(enabled: boolean): Promise<void> {
    const previous = this.status();
    if (!previous || this.savingAlerts()) return;
    this.status.set({ ...previous, alertsEnabled: enabled });
    this.savingAlerts.set(true);
    try {
      this.status.set(await this.api.setAlerts(enabled));
    } catch (error) {
      this.status.set(previous);
      this.toasts.show(toClientError(error).message, { tone: 'error' });
    } finally {
      this.savingAlerts.set(false);
    }
  }

  protected async unlink(): Promise<void> {
    const previous = this.status();
    if (!previous || this.unlinking()) return;
    this.unlinking.set(true);
    try {
      await this.api.unlink();
      this.status.set({ ...previous, linked: false, linkedAt: null, alertsEnabled: false });
      this.clearCode();
      this.unlinkOpen.set(false);
      this.toasts.show('Telegram est délié de ton compte.');
    } catch (error) {
      this.toasts.show(toClientError(error).message, { tone: 'error' });
    } finally {
      this.unlinking.set(false);
    }
  }

  private scheduleExpiry(expiresAt: string): void {
    clearTimeout(this.expiryTimer);
    const delay = Date.parse(expiresAt) - Date.now();
    if (delay <= 0) {
      this.expired.set(true);
      return;
    }
    this.expiryTimer = setTimeout(() => this.expired.set(true), Math.min(delay, 2_147_483_647));
  }

  private clearCode(): void {
    clearTimeout(this.expiryTimer);
    this.code.set(null);
    this.expired.set(false);
    this.notYet.set(false);
  }
}
