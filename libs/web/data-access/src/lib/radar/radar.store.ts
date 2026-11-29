import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import type { RadarAccessResponse, RadarItem, RadarMeta, RadarSourceState, RadarVerdictFilter } from '@raijin/shared-contracts';
import type { ClientError } from '../http/api-error';
import { RadarApi } from './radar-api';
import { readRadarAccess } from './radar-access-shape';
import { RadarAvailability } from './radar-availability';
import { takeEarlyRadarAccess, type EarlyResponse } from './radar-prefetch';

/**
 * États de l'écran radar :
 * - `idle` : rien demandé ;
 * - `loading` : premier chargement (squelettes) ;
 * - `ready` : liste reçue (éventuellement vide : voir `isEmpty`) ;
 * - `error` : échec du premier chargement (bouton Réessayer) ;
 * - `plan-required` : Gratuit ou visiteur, écran d'accroche **sans aucune donnée** de token ;
 * - `disabled` : radar coupé (décision D3, `enabled: false` ou 404 `RADAR_DISABLED`) : aucun écran radar, l'écran
 *   redirige vers `/analyse` (ni accroche Pro, ni écran vide).
 */
export type RadarStatus = 'idle' | 'loading' | 'ready' | 'error' | 'plan-required' | 'disabled';

/** Taille de page du radar (≤ `RADAR_PAGE_LIMIT_MAX`). */
export const RADAR_PAGE_SIZE = 20;

/** Bornes du rafraîchissement automatique : jamais plus d'une requête par minute, au moins une par heure. */
export const RADAR_REFRESH_MIN_MS = 60_000;
export const RADAR_REFRESH_MAX_MS = 60 * 60_000;
/** Fréquence annoncée par défaut (`RADAR_REFRESH_MINUTES`) quand l'API n'en donne pas. */
export const RADAR_REFRESH_FALLBACK_MS = 5 * 60_000;
/** Marge après `nextRefreshAt` : laisse le job terminer son instantané avant de relire. */
export const RADAR_REFRESH_MARGIN_MS = 15_000;

/**
 * Délai avant la prochaine relecture : suit `meta.nextRefreshAt` (plus une marge) ; à défaut, ou si
 * l'échéance est passée (job en retard), la fréquence annoncée `meta.refreshMinutes`. Toujours borné
 * entre 1 min et 1 h : aucun polling agressif.
 */
export function radarRefreshDelayMs(meta: RadarMeta | null, nowMs: number): number {
  const clamp = (value: number) => Math.min(RADAR_REFRESH_MAX_MS, Math.max(RADAR_REFRESH_MIN_MS, value));
  if (!meta) return RADAR_REFRESH_FALLBACK_MS;
  const period = meta.refreshMinutes * 60_000;
  const next = meta.nextRefreshAt ? Date.parse(meta.nextRefreshAt) : Number.NaN;
  if (Number.isFinite(next) && next > nowMs) return clamp(next - nowMs + RADAR_REFRESH_MARGIN_MS);
  return clamp(period);
}

/** Droits d'une réponse lancée avec le HTML : seul un 200 conforme au contrat est retenu (`null` sinon). */
function earlyAccess(response: EarlyResponse): RadarAccessResponse | null {
  if (response.status !== 200) return null;
  try {
    return readRadarAccess(response.body);
  } catch {
    return null;
  }
}

/** Vrai si `a` vient après `b` dans l'ordre du radar (date de découverte décroissante, puis mint). */
function comesAfter(a: RadarItem, b: RadarItem): boolean {
  return a.discoveredAt < b.discoveredAt || (a.discoveredAt === b.discoveredAt && a.mint > b.mint);
}

/**
 * Fusion d'un rafraîchissement : la première page fraîche remplace le début de la liste (verdicts
 * recontrôlés compris) ; les pages déjà chargées par « Charger plus » sont conservées au-delà.
 */
export function mergeRadarRefresh(fresh: readonly RadarItem[], previous: readonly RadarItem[]): RadarItem[] {
  const last = fresh.at(-1);
  if (!last) return [];
  const known = new Set(fresh.map((item) => item.mint));
  return [...fresh, ...previous.filter((item) => !known.has(item.mint) && comesAfter(item, last))];
}

/**
 * Radar des nouveaux tokens (docs/RADAR.md §9), fourni au niveau de l'écran `/radar`.
 *
 * `start()` lit d'abord les droits (`GET radar/access`) : Gratuit et visiteur passent en
 * `plan-required` sans jamais appeler `GET radar`. Pro et essai : première page, puis
 * rafraîchissement silencieux au rythme annoncé par l'API (`meta.nextRefreshAt`, borné 1 min – 1 h),
 * suspendu tant que l'onglet est caché et rattrapé à son retour. Un 403 `RADAR_PLAN_REQUIRED` (essai
 * terminé en cours de route) efface la liste et bascule sur l'écran d'accroche.
 */
@Injectable()
export class RadarStore {
  private readonly api = inject(RadarApi);
  private readonly availability = inject(RadarAvailability);
  private readonly view = inject(DOCUMENT).defaultView;
  private sequence = 0;
  private pagesLoaded = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Échéance passée pendant que l'onglet était caché : relecture au retour. */
  private due = false;
  private refreshing: Promise<void> | null = null;
  /** Droits demandés par `prefetchAccess()`, repris (une fois) par `start()` ; `earlyValue` dès qu'ils sont connus. */
  private early: Promise<RadarAccessResponse> | null = null;
  private earlyValue: RadarAccessResponse | null = null;

  private readonly currentStatus = signal<RadarStatus>('idle');
  private readonly currentItems = signal<readonly RadarItem[]>([]);
  private readonly currentMeta = signal<RadarMeta | null>(null);
  private readonly currentAccess = signal<RadarAccessResponse | null>(null);
  private readonly currentVerdict = signal<RadarVerdictFilter | null>(null);
  private readonly currentError = signal<ClientError | null>(null);
  private readonly currentRefreshError = signal<ClientError | null>(null);
  private readonly cursor = signal<string | null>(null);
  private readonly loadingMoreState = signal(false);
  private readonly loadMoreError = signal<ClientError | null>(null);

  readonly status = this.currentStatus.asReadonly();
  readonly items = this.currentItems.asReadonly();
  readonly meta = this.currentMeta.asReadonly();
  /** Droits et textes (fenêtre, fréquence) : seule donnée disponible en `plan-required`. */
  readonly access = this.currentAccess.asReadonly();
  readonly verdict = this.currentVerdict.asReadonly();
  readonly error = this.currentError.asReadonly();
  /** Dernier rafraîchissement automatique en échec (la liste affichée reste la précédente). */
  readonly refreshError = this.currentRefreshError.asReadonly();
  readonly loadingMore = this.loadingMoreState.asReadonly();
  readonly moreError = this.loadMoreError.asReadonly();

  readonly hasMore = computed(() => this.cursor() !== null);
  readonly isEmpty = computed(() => this.currentStatus() === 'ready' && this.currentItems().length === 0);
  readonly degraded = computed(() => this.currentMeta()?.status === 'degraded');
  readonly paused = computed(() => this.currentMeta()?.status === 'paused');
  /** Sources en cause dans le bandeau « dégradé ». */
  readonly troubledSources = computed<readonly RadarSourceState[]>(() => (this.currentMeta()?.sources ?? []).filter((source) => source.state !== 'ok'));
  readonly windowHours = computed(() => this.currentMeta()?.windowHours ?? this.currentAccess()?.windowHours ?? null);
  readonly refreshMinutes = computed(() => this.currentMeta()?.refreshMinutes ?? this.currentAccess()?.refreshMinutes ?? null);

  constructor() {
    const onVisibility = () => {
      if (this.view?.document.visibilityState === 'visible' && this.due) void this.refresh();
    };
    this.view?.document.addEventListener('visibilitychange', onVisibility);
    inject(DestroyRef).onDestroy(() => {
      this.sequence++;
      this.clearTimer();
      this.view?.document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  /**
   * Lance `GET radar/access` tout de suite, en parallèle de `GET auth/session` (sans rafraîchissement de
   * session : un 401 est simplement ignoré). `start()` reprend cette réponse quand elle vaut pour la session
   * connue : visiteur (aucun cookie, l'API répond comme sans session) ou `allowed: true` (jeton valide).
   * Sinon (compte connecté et `allowed: false`, possible si l'access token avait expiré), les droits sont relus.
   * L'accroche du visiteur s'affiche ainsi un aller-retour plus tôt (élément LCP de `/radar`). Sur une arrivée
   * directe, la requête lancée avec le HTML (`takeEarlyRadarAccess`) est reprise au lieu d'être renvoyée.
   */
  prefetchAccess(): void {
    if (this.early) return;
    const adopted = takeEarlyRadarAccess();
    this.earlyValue = adopted?.response ? earlyAccess(adopted.response) : null;
    if (this.earlyValue) this.availability.report(this.earlyValue);
    // Radar coupé : vaut quelle que soit la session (même en erreur), l'écran redirige sans attendre `start()`.
    if (this.earlyValue && !this.earlyValue.enabled) {
      this.toDisabled();
      return;
    }
    const request = adopted ? adopted.promise.then((response) => earlyAccess(response) ?? Promise.reject(new Error('radar/access'))) : this.api.access({ refresh: false });
    const tracked: Promise<RadarAccessResponse> = request.then((access) => {
      // `enabled` ne dépend pas de la session : il vaut même pour une réponse relue ensuite.
      this.availability.report(access);
      if (this.early === tracked) {
        this.earlyValue = access;
        // Pas encore repris par `start()` (session en cours de lecture ou en erreur) : le radar coupé prime.
        if (!access.enabled) this.toDisabled();
      }
      return access;
    });
    this.early = tracked;
    tracked.catch(() => undefined);
  }

  /**
   * Entrée de l'écran : droits, puis première page si le plan le permet. `anonymous` : la session est
   * connue et vide (visiteur), la réponse anticipée de `prefetchAccess()` fait foi même si `allowed: false`.
   */
  async start(options: { anonymous?: boolean } = {}): Promise<void> {
    // Déjà coupé par les droits anticipés : aucune autre requête.
    if (this.currentStatus() === 'disabled') return;
    const early = this.early;
    const known = this.earlyValue;
    this.early = null;
    this.earlyValue = null;
    // Radar coupé (global, indépendant de la session) : aucun écran, aucune autre requête.
    if (known && !known.enabled) {
      this.toDisabled();
      return;
    }
    // Droits anticipés déjà reçus et valables : appliqués sans attendre (accroche dès le premier rendu).
    if (known && (known.allowed || options.anonymous)) {
      this.currentAccess.set(known);
      if (!known.allowed) {
        this.toPlanRequired();
        return;
      }
      await this.fetchFirstPage(this.begin());
      return;
    }
    const id = this.begin();
    try {
      let access = early ? await early.catch(() => null) : null;
      if (id !== this.sequence) return;
      if (!access || (access.enabled && !access.allowed && !options.anonymous)) access = await this.api.access();
      if (id !== this.sequence) return;
      this.availability.report(access);
      if (!access.enabled) {
        this.toDisabled();
        return;
      }
      this.currentAccess.set(access);
      if (!access.allowed) {
        this.toPlanRequired();
        return;
      }
    } catch (error) {
      const client = await this.toClientError(error);
      if (id !== this.sequence) return;
      if (client.code === 'RADAR_DISABLED') this.toDisabled();
      else this.fail(client);
      return;
    }
    await this.fetchFirstPage(id);
  }

  /** « Réessayer » après une erreur : repart des droits si on ne les connaît pas encore. */
  retry(): Promise<void> {
    if (this.currentStatus() === 'disabled') return Promise.resolve();
    return this.currentAccess()?.allowed ? this.load() : this.start();
  }

  /** Filtre par verdict (`null` = tous) : recharge la première page. */
  setVerdict(verdict: RadarVerdictFilter | null): Promise<void> {
    if (verdict === this.currentVerdict() && this.currentStatus() === 'ready') return Promise.resolve();
    this.currentVerdict.set(verdict);
    return this.load();
  }

  /** Première page (remplace la liste, squelettes affichés). */
  load(): Promise<void> {
    return this.fetchFirstPage(this.begin());
  }

  /** Page suivante (« Charger plus »). Un échec garde la liste et propose de réessayer. */
  async loadMore(): Promise<void> {
    const cursor = this.cursor();
    if (!cursor || this.loadingMoreState() || this.currentStatus() !== 'ready') return;
    const id = this.sequence;
    this.loadingMoreState.set(true);
    this.loadMoreError.set(null);
    try {
      const page = await this.api.list({ verdict: this.currentVerdict(), cursor, limit: RADAR_PAGE_SIZE });
      if (id !== this.sequence) return;
      const known = new Set(this.currentItems().map((item) => item.mint));
      this.currentItems.update((items) => [...items, ...page.items.filter((item) => !known.has(item.mint))]);
      this.cursor.set(page.nextCursor);
      this.currentMeta.set(page.meta);
      this.pagesLoaded++;
    } catch (error) {
      const client = await this.toClientError(error);
      if (id !== this.sequence) return;
      if (client.code === 'RADAR_DISABLED') this.toDisabled();
      else if (client.code === 'RADAR_PLAN_REQUIRED') this.toPlanRequired();
      else this.loadMoreError.set(client);
    } finally {
      if (id === this.sequence) this.loadingMoreState.set(false);
    }
  }

  /**
   * Relecture silencieuse de la première page (automatique, ou au retour sur l'onglet) : la liste
   * reste affichée pendant la requête et en cas d'échec. Sans effet hors de l'état `ready`.
   */
  refresh(): Promise<void> {
    if (this.currentStatus() !== 'ready') return Promise.resolve();
    this.refreshing ??= this.doRefresh().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    const id = this.sequence;
    this.due = false;
    this.clearTimer();
    try {
      const page = await this.api.list({ verdict: this.currentVerdict(), cursor: null, limit: RADAR_PAGE_SIZE });
      if (id !== this.sequence) return;
      const keepTail = this.pagesLoaded > 1;
      const merged = keepTail ? mergeRadarRefresh(page.items, this.currentItems()) : page.items;
      const tailKept = merged.length > page.items.length;
      this.currentItems.set(merged);
      if (!tailKept) {
        this.cursor.set(page.nextCursor);
        this.pagesLoaded = 1;
      }
      this.currentMeta.set(page.meta);
      this.currentRefreshError.set(null);
      this.schedule(radarRefreshDelayMs(page.meta, Date.now()));
    } catch (error) {
      const client = await this.toClientError(error);
      if (id !== this.sequence) return;
      if (client.code === 'RADAR_DISABLED') {
        this.toDisabled();
        return;
      }
      if (client.code === 'RADAR_PLAN_REQUIRED') {
        this.toPlanRequired();
        return;
      }
      this.currentRefreshError.set(client);
      this.schedule(radarRefreshDelayMs(this.currentMeta(), Date.now()));
    }
  }

  private async fetchFirstPage(id: number): Promise<void> {
    this.currentStatus.set('loading');
    try {
      const page = await this.api.list({ verdict: this.currentVerdict(), cursor: null, limit: RADAR_PAGE_SIZE });
      if (id !== this.sequence) return;
      this.currentItems.set(page.items);
      this.cursor.set(page.nextCursor);
      this.currentMeta.set(page.meta);
      this.pagesLoaded = 1;
      this.currentError.set(null);
      this.currentRefreshError.set(null);
      this.currentStatus.set('ready');
      this.schedule(radarRefreshDelayMs(page.meta, Date.now()));
    } catch (error) {
      const client = await this.toClientError(error);
      if (id !== this.sequence) return;
      if (client.code === 'RADAR_DISABLED') this.toDisabled();
      else if (client.code === 'RADAR_PLAN_REQUIRED') this.toPlanRequired();
      else this.fail(client);
    }
  }

  /** Nouvelle demande : invalide les réponses en vol et suspend le rafraîchissement. */
  private begin(): number {
    this.clearTimer();
    this.due = false;
    this.loadMoreError.set(null);
    this.loadingMoreState.set(false);
    this.currentStatus.set('loading');
    return ++this.sequence;
  }

  private fail(client: ClientError): void {
    this.clearTimer();
    this.currentError.set(client);
    this.currentStatus.set('error');
  }

  /** Écran d'accroche : aucune donnée de token conservée en mémoire. */
  private toPlanRequired(): void {
    this.forgetData();
    const access = this.currentAccess();
    if (access?.allowed) this.currentAccess.set({ ...access, allowed: false });
    this.currentStatus.set('plan-required');
  }

  /** Radar coupé (décision D3) : plus aucune donnée ni droit, entrée de navigation retirée, aucune relecture. */
  private toDisabled(): void {
    this.forgetData();
    this.currentAccess.set(null);
    this.availability.report({ enabled: false });
    this.currentStatus.set('disabled');
  }

  /** Invalide les réponses en vol, suspend le rafraîchissement et efface toute donnée de token. */
  private forgetData(): void {
    this.sequence++;
    this.clearTimer();
    this.due = false;
    this.currentItems.set([]);
    this.currentMeta.set(null);
    this.cursor.set(null);
    this.pagesLoaded = 0;
    this.currentError.set(null);
    this.currentRefreshError.set(null);
    this.loadMoreError.set(null);
    this.loadingMoreState.set(false);
  }

  /**
   * Erreur client (code et message) : `http/api-error` importe les schémas Zod des contrats, il est donc
   * chargé à la demande, à la première erreur, et jamais avec l'écran (accroche du visiteur sans Zod).
   */
  private async toClientError(error: unknown): Promise<ClientError> {
    const { toClientError } = await import('../http/api-error');
    return toClientError(error);
  }

  private schedule(delayMs: number): void {
    this.clearTimer();
    if (!this.view) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.view?.document.visibilityState === 'hidden') this.due = true;
      else void this.refresh();
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
