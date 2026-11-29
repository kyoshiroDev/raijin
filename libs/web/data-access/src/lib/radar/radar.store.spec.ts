import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { findForbiddenRadarWords, radarAccessResponseSchema, radarListResponseSchema } from '@raijin/shared-contracts';
import { loadContracts } from '../contracts';
import { SKIP_SESSION_REFRESH } from '../http/context';
import { fakeRadarAccess, fakeRadarDisabledAccess, fakeRadarItem, fakeRadarItems, fakeRadarMeta, fakeRadarPage } from '../testing/radar-fixtures';
import { radarListParams } from './radar-api';
import { RadarAvailability } from './radar-availability';
import { adoptEarlyRadarAccess, takeEarlyRadarAccess } from './radar-prefetch';
import {
  RADAR_PAGE_SIZE,
  RADAR_REFRESH_FALLBACK_MS,
  RADAR_REFRESH_MARGIN_MS,
  RADAR_REFRESH_MAX_MS,
  RADAR_REFRESH_MIN_MS,
  RadarStore,
  mergeRadarRefresh,
  radarRefreshDelayMs,
} from './radar.store';

const API = '/api/v1';
const listUrl = (req: { url: string }) => req.url === `${API}/radar`;
const accessUrl = `${API}/radar/access`;
const planRequired = { code: 'RADAR_PLAN_REQUIRED', message: 'Plan Pro requis.' };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function setup() {
  await loadContracts();
  TestBed.configureTestingModule({ providers: [RadarStore, provideHttpClient(), provideHttpClientTesting()] });
  return { store: TestBed.inject(RadarStore), ctrl: TestBed.inject(HttpTestingController) };
}

/** Démarre un compte Pro : droits, puis première page. */
async function startPro(store: RadarStore, ctrl: HttpTestingController, page = fakeRadarPage()) {
  const started = store.start();
  ctrl.expectOne(accessUrl).flush(fakeRadarAccess(true));
  await tick();
  ctrl.expectOne(listUrl).flush(page);
  await started;
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('fixtures du radar', () => {
  it('conformes au contrat, triées par date, sans vocabulaire interdit', () => {
    const page = fakeRadarPage();
    expect(radarListResponseSchema.safeParse(page).success).toBe(true);
    expect(radarAccessResponseSchema.safeParse(fakeRadarAccess(false)).success).toBe(true);
    expect(findForbiddenRadarWords(JSON.stringify(page))).toEqual([]);
    expect(new Set(page.items.map((item) => item.assessment.status === 'assessed' ? item.assessment.verdict : 'pending')).size).toBe(4);
  });
});

describe('radarListParams', () => {
  it('taille de page, verdict et curseur ; jamais de tri', () => {
    expect(radarListParams({ verdict: null, cursor: null, limit: 20 }).toString()).toBe('limit=20');
    const params = radarListParams({ verdict: 'danger', cursor: 'abc_DEF-1', limit: 20 });
    expect(params.get('verdict')).toBe('danger');
    expect(params.get('cursor')).toBe('abc_DEF-1');
    expect(params.keys().sort()).toEqual(['cursor', 'limit', 'verdict']);
  });
});

describe('radarRefreshDelayMs', () => {
  const now = Date.parse('2026-11-26T10:00:00.000Z');

  it('suit nextRefreshAt plus une marge, borné entre 1 min et 1 h', () => {
    expect(radarRefreshDelayMs(fakeRadarMeta({ nextRefreshAt: '2026-11-26T10:04:00.000Z' }), now)).toBe(4 * 60_000 + RADAR_REFRESH_MARGIN_MS);
    expect(radarRefreshDelayMs(fakeRadarMeta({ nextRefreshAt: '2026-11-26T10:00:05.000Z' }), now)).toBe(RADAR_REFRESH_MIN_MS);
    expect(radarRefreshDelayMs(fakeRadarMeta({ nextRefreshAt: '2026-11-27T10:00:00.000Z' }), now)).toBe(RADAR_REFRESH_MAX_MS);
  });

  it('échéance passée ou absente : fréquence annoncée ; sans meta : 5 min', () => {
    expect(radarRefreshDelayMs(fakeRadarMeta({ nextRefreshAt: '2026-11-26T09:00:00.000Z', refreshMinutes: 10 }), now)).toBe(10 * 60_000);
    expect(radarRefreshDelayMs(fakeRadarMeta({ nextRefreshAt: null, refreshMinutes: 1 }), now)).toBe(RADAR_REFRESH_MIN_MS);
    expect(radarRefreshDelayMs(null, now)).toBe(RADAR_REFRESH_FALLBACK_MS);
  });
});

describe('mergeRadarRefresh', () => {
  it('la page fraîche remplace le début, les pages suivantes déjà chargées restent', () => {
    const [a, b, c, d] = fakeRadarItems();
    if (!a || !b || !c || !d) throw new Error('fixtures');
    const recheckedB = { ...b, assessment: { status: 'pending' as const, reason: 'budget' as const } };
    expect(mergeRadarRefresh([a, recheckedB], [b, c, d]).map((item) => item.mint)).toEqual([a.mint, b.mint, c.mint, d.mint]);
    expect(mergeRadarRefresh([a, recheckedB], [b, c, d])[1]?.assessment.status).toBe('pending');
    expect(mergeRadarRefresh([], [a, b])).toEqual([]);
  });
});

describe('RadarStore', () => {
  afterEach(() => {
    vi.useRealTimers();
    setVisibility('visible');
    TestBed.inject(HttpTestingController).verify();
  });

  it('Gratuit ou visiteur : accroche sans jamais appeler GET radar', async () => {
    const { store, ctrl } = await setup();
    const started = store.start();
    expect(store.status()).toBe('loading');
    ctrl.expectOne(accessUrl).flush(fakeRadarAccess(false));
    await started;
    ctrl.expectNone(listUrl);
    expect(store.status()).toBe('plan-required');
    expect(store.items()).toEqual([]);
    expect(store.windowHours()).toBe(24);
  });

  it('droits anticipés : repris pour un visiteur ou si allowed, relus pour un compte connecté refusé', async () => {
    const { store, ctrl } = await setup();
    // Visiteur : la réponse anticipée (sans refresh de session) fait foi, une seule requête.
    store.prefetchAccess();
    store.prefetchAccess();
    const early = ctrl.expectOne(accessUrl);
    expect(early.request.context.get(SKIP_SESSION_REFRESH)).toBe(true);
    early.flush(fakeRadarAccess(false));
    await store.start({ anonymous: true });
    expect(store.status()).toBe('plan-required');

    // Connecté, `allowed: false` anticipé (access token peut-être expiré) : droits relus avec refresh.
    store.prefetchAccess();
    ctrl.expectOne(accessUrl).flush(fakeRadarAccess(false));
    const relu = store.start();
    await tick();
    const second = ctrl.expectOne(accessUrl);
    expect(second.request.context.get(SKIP_SESSION_REFRESH)).toBe(false);
    second.flush(fakeRadarAccess(true));
    await tick();
    ctrl.expectOne(listUrl).flush(fakeRadarPage());
    await relu;
    expect(store.status()).toBe('ready');

    // Anticipée en échec (401 sans refresh) : droits relus normalement.
    store.prefetchAccess();
    ctrl.expectOne(accessUrl).flush({ code: 'AUTH_SESSION_EXPIRED' }, { status: 401, statusText: 'Unauthorized' });
    const again = store.start();
    await tick();
    ctrl.expectOne(accessUrl).flush(fakeRadarAccess(false));
    await again;
    ctrl.expectNone(listUrl);
    expect(store.status()).toBe('plan-required');
  });

  it('droits lancés avec le HTML : repris sans seconde requête, appliqués sans attendre une fois reçus', async () => {
    const { store, ctrl } = await setup();
    adoptEarlyRadarAccess(Promise.resolve({ status: 200, body: fakeRadarAccess(false) }));
    await tick();
    store.prefetchAccess();
    // Visiteur : accroche appliquée de façon synchrone (premier rendu), aucune requête.
    void store.start({ anonymous: true });
    expect(store.status()).toBe('plan-required');
    expect(store.windowHours()).toBe(24);
    ctrl.expectNone(accessUrl);

    // Réponse anticipée en erreur (ex. 401) : droits relus normalement.
    adoptEarlyRadarAccess(Promise.resolve({ status: 401, body: null }));
    store.prefetchAccess();
    expect(takeEarlyRadarAccess()).toBeNull();
    const started = store.start({ anonymous: true });
    await tick();
    ctrl.expectOne(accessUrl).flush(fakeRadarAccess(false));
    await started;
    expect(store.status()).toBe('plan-required');
  });

  it('Pro : première page validée, filtre par verdict, « Charger plus » sans doublon', async () => {
    const { store, ctrl } = await setup();
    const [a, b, c] = fakeRadarItems();
    if (!a || !b || !c) throw new Error('fixtures');
    const started = store.start();
    ctrl.expectOne(accessUrl).flush(fakeRadarAccess(true));
    await tick();
    const first = ctrl.expectOne(listUrl);
    expect(first.request.params.get('limit')).toBe(String(RADAR_PAGE_SIZE));
    expect(first.request.params.has('cursor')).toBe(false);
    first.flush(fakeRadarPage([a, b], 'cursor-2'));
    await started;
    expect(store.status()).toBe('ready');
    expect(store.items()).toHaveLength(2);
    expect(store.hasMore()).toBe(true);

    const more = store.loadMore();
    expect(store.loadingMore()).toBe(true);
    const next = ctrl.expectOne(listUrl);
    expect(next.request.params.get('cursor')).toBe('cursor-2');
    next.flush(fakeRadarPage([b, c], null));
    await more;
    expect(store.items().map((item) => item.mint)).toEqual([a.mint, b.mint, c.mint]);
    expect(store.hasMore()).toBe(false);

    const filtered = store.setVerdict('danger');
    const req = ctrl.expectOne(listUrl);
    expect(req.request.params.get('verdict')).toBe('danger');
    req.flush(fakeRadarPage([], null));
    await filtered;
    expect(store.verdict()).toBe('danger');
    expect(store.isEmpty()).toBe(true);
  });

  it('dégradé et en pause : bandeaux et sources en cause', async () => {
    const { store, ctrl } = await setup();
    await startPro(store, ctrl, fakeRadarPage(fakeRadarItems(), null, { status: 'degraded', sources: [{ id: 'dexscreener', state: 'ok' }, { id: 'rugcheck', state: 'down' }] }));
    expect(store.degraded()).toBe(true);
    expect(store.paused()).toBe(false);
    expect(store.troubledSources()).toEqual([{ id: 'rugcheck', state: 'down' }]);
    const reloaded = store.load();
    ctrl.expectOne(listUrl).flush(fakeRadarPage(fakeRadarItems(), null, { status: 'paused' }));
    await reloaded;
    expect(store.paused()).toBe(true);
  });

  it('erreur réseau puis Réessayer ; réponse hors contrat = erreur', async () => {
    const { store, ctrl } = await setup();
    const started = store.start();
    ctrl.expectOne(accessUrl).error(new ProgressEvent('error'));
    await started;
    expect(store.status()).toBe('error');
    expect(store.error()?.code).toBe('NETWORK_ERROR');

    const retried = store.retry();
    ctrl.expectOne(accessUrl).flush(fakeRadarAccess(true));
    await tick();
    const unsorted = fakeRadarPage([fakeRadarItem(1), fakeRadarItem(0)]);
    ctrl.expectOne(listUrl).flush(unsorted);
    await retried;
    expect(store.status()).toBe('error');

    const again = store.retry();
    ctrl.expectNone(accessUrl);
    ctrl.expectOne(listUrl).flush(fakeRadarPage());
    await again;
    expect(store.status()).toBe('ready');
  });

  it('403 RADAR_PLAN_REQUIRED (essai terminé) : liste effacée, accroche', async () => {
    const { store, ctrl } = await setup();
    await startPro(store, ctrl, fakeRadarPage(fakeRadarItems(), 'cursor-2'));
    const more = store.loadMore();
    ctrl.expectOne(listUrl).flush(planRequired, { status: 403, statusText: 'Forbidden' });
    await more;
    expect(store.status()).toBe('plan-required');
    expect(store.items()).toEqual([]);
    expect(store.meta()).toBeNull();
    expect(store.access()?.allowed).toBe(false);
  });

  it('rafraîchit au rythme de l’API, jamais quand l’onglet est caché, rattrape au retour', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-26T10:00:00.000Z'), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { store, ctrl } = await setup();
    const started = store.start();
    ctrl.expectOne(accessUrl).flush(fakeRadarAccess(true));
    await vi.advanceTimersByTimeAsync(0);
    ctrl.expectOne(listUrl).flush(fakeRadarPage(fakeRadarItems(), null, { nextRefreshAt: '2026-11-26T10:04:00.000Z' }));
    await started;

    await vi.advanceTimersByTimeAsync(4 * 60_000);
    ctrl.expectNone(listUrl);
    await vi.advanceTimersByTimeAsync(RADAR_REFRESH_MARGIN_MS);
    const [fresh] = fakeRadarItems();
    if (!fresh) throw new Error('fixtures');
    ctrl.expectOne(listUrl).flush(fakeRadarPage([fresh], null, { nextRefreshAt: null, refreshMinutes: 5 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.items()).toHaveLength(1);

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    ctrl.expectNone(listUrl);
    setVisibility('visible');
    const back = ctrl.expectOne(listUrl);
    expect(back.request.params.has('cursor')).toBe(false);
    back.error(new ProgressEvent('error'));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.status()).toBe('ready');
    expect(store.items()).toHaveLength(1);
    expect(store.refreshError()?.code).toBe('NETWORK_ERROR');
  });
});

describe('RadarStore : radar coupé (décision D3)', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('enabled: false → état « disabled », aucun GET radar, navigation sans radar', async () => {
    const { store, ctrl } = await setup();
    const started = store.start();
    ctrl.expectOne(accessUrl).flush(fakeRadarDisabledAccess());
    await started;
    expect(store.status()).toBe('disabled');
    expect(store.access()).toBeNull();
    expect(TestBed.inject(RadarAvailability).open()).toBe(false);
    await store.retry();
    ctrl.expectNone(listUrl);
    ctrl.expectNone(accessUrl);
  });

  it('droits anticipés coupés : connecté, aucune relecture', async () => {
    const { store, ctrl } = await setup();
    store.prefetchAccess();
    ctrl.expectOne(accessUrl).flush(fakeRadarDisabledAccess());
    await tick();
    await store.start();
    expect(store.status()).toBe('disabled');
    ctrl.expectNone(accessUrl);
  });

  it('droits anticipés coupés, sans start() (session en erreur) : « disabled » d’emblée, start() sans requête', async () => {
    const { store, ctrl } = await setup();
    store.prefetchAccess();
    ctrl.expectOne(accessUrl).flush(fakeRadarDisabledAccess());
    await tick();
    expect(store.status()).toBe('disabled');
    await store.start();
    expect(store.status()).toBe('disabled');
    ctrl.expectNone(accessUrl);
    ctrl.expectNone(listUrl);
  });

  it('droits lancés avec le HTML déjà reçus et coupés : « disabled » dès prefetchAccess()', async () => {
    const { store, ctrl } = await setup();
    adoptEarlyRadarAccess(Promise.resolve({ status: 200, body: fakeRadarDisabledAccess() }));
    await tick();
    store.prefetchAccess();
    expect(store.status()).toBe('disabled');
    await store.start();
    ctrl.expectNone(accessUrl);
    expect(TestBed.inject(RadarAvailability).open()).toBe(false);
  });

  it('404 RADAR_DISABLED sur la liste ou au rafraîchissement : liste effacée, état « disabled »', async () => {
    const { store, ctrl } = await setup();
    await startPro(store, ctrl);
    expect(TestBed.inject(RadarAvailability).open()).toBe(true);
    const refreshed = store.refresh();
    await tick();
    ctrl.expectOne(listUrl).flush({ code: 'RADAR_DISABLED', message: 'Radar indisponible.' }, { status: 404, statusText: 'Not Found' });
    await refreshed;
    expect(store.status()).toBe('disabled');
    expect(store.items()).toEqual([]);
    expect(TestBed.inject(RadarAvailability).open()).toBe(false);
  });
});
