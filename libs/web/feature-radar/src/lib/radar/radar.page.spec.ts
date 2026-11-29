import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, type TestRequest } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { RADAR_DISCLAIMER, findForbiddenRadarWords, type PublicUser, type RadarListResponse } from '@raijin/shared-contracts';
import { AUTH_INTERCEPTORS, AuthStore, CsrfToken, RadarAvailability, SKIP_SESSION_REFRESH, fakeRadarAccess, fakeRadarDisabledAccess, fakeRadarItems, fakeRadarPage, fakeSession, loadContracts } from '@raijin/web-data-access';
import { webFeatureRadarRoutes } from '../lib.routes';

vi.setConfig({ testTimeout: 30_000 });

@Component({ template: '<h1>Autre écran</h1>' })
class Blank {}

const API = '/api/v1';
const ACCESS = `${API}/radar/access`;
const LIST = `${API}/radar`;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function waitFor(condition: () => boolean, what = 'condition attendue'): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Délai dépassé : ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function expectRequest(ctrl: HttpTestingController, url: string): Promise<TestRequest> {
  let request: TestRequest | undefined;
  await waitFor(() => (request ??= ctrl.match((r) => r.url === url)[0]) !== undefined, `requête ${url}`);
  return request as TestRequest;
}

/** `session-error` : `GET auth/session` en échec (5xx), à répondre par le test. */
type Auth = 'anonymous' | 'session-error' | Partial<PublicUser>;

async function open(auth: Auth = { plan: 'PRO' }) {
  await loadContracts();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([
        { path: 'radar', children: webFeatureRadarRoutes },
        { path: '**', component: Blank },
      ]),
      provideHttpClient(withInterceptors([...AUTH_INTERCEPTORS])),
      provideHttpClientTesting(),
    ],
  });
  const store = TestBed.inject(AuthStore);
  if (auth === 'anonymous') store.clear();
  else if (auth === 'session-error') void store.init();
  else store.applySession(fakeSession(auth));
  if (auth !== 'session-error') store.whenReady = () => Promise.resolve();
  TestBed.inject(CsrfToken).set('csrf-session-token-0123456789abcdef');
  const harness = await RouterTestingHarness.create();
  void harness.navigateByUrl('/radar');
  const ctrl = TestBed.inject(HttpTestingController);
  const host = () => harness.routeNativeElement as HTMLElement;
  const stable = async () => {
    await settle();
    await harness.fixture.whenStable();
    await settle();
  };
  const $ = <T extends Element = HTMLElement>(selector: string) => host().querySelector<T>(selector);
  const $$ = <T extends Element = HTMLElement>(selector: string) => Array.from(host().querySelectorAll<T>(selector));
  return { harness, ctrl, host, stable, $, $$ };
}

/** Pro : droits puis première page. */
async function openPro(page: RadarListResponse = fakeRadarPage()) {
  const env = await open();
  (await expectRequest(env.ctrl, ACCESS)).flush(fakeRadarAccess(true));
  (await expectRequest(env.ctrl, LIST)).flush(page);
  await waitFor(() => env.$('[data-items], rj-empty-state') !== null, 'liste');
  await env.stable();
  return env;
}

/** Tous les textes lus (contenu, aria-label, title) : aucun mot interdit. */
function allTexts(host: HTMLElement): string {
  const attributes = Array.from(host.querySelectorAll('[aria-label],[title]')).flatMap((el) => [el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? '']);
  return [host.textContent ?? '', ...attributes].join(' \n ');
}

describe('RadarPage', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('visiteur : accroche sans aucune donnée, inscription avec retour, une seule action jaune', async () => {
    const { ctrl, stable, $, $$, host } = await open('anonymous');
    // Une seule requête de droits, lancée sans attendre la session : elle fait foi pour un visiteur.
    (await expectRequest(ctrl, ACCESS)).flush(fakeRadarAccess(false));
    await waitFor(() => $('[data-access="signed-out"]') !== null, 'accroche');
    await stable();
    ctrl.expectNone(LIST);
    expect($('[data-items]')).toBeNull();
    expect($('[data-filters]')).toBeNull();
    expect($('a[href="/compte/inscription?redirect=%2Fradar"]')).not.toBeNull();
    expect($('a[href="/compte/connexion?redirect=%2Fradar"]')).not.toBeNull();
    expect($$('.bg-thunder')).toHaveLength(1);
    expect($('[data-plan-text]')?.textContent).toContain('Sans carte bancaire');
    expect(host().textContent).toContain(RADAR_DISCLAIMER);
    expect(host().textContent).toContain('La liste n’est pas exhaustive');
    expect(findForbiddenRadarWords(allTexts(host()))).toEqual([]);
  });

  it('Gratuit : accroche vers l’offre Pro ; essai terminé : texte dédié', async () => {
    const { ctrl, stable, $ } = await open({ plan: 'FREE', emailVerified: true, trial: { status: 'ended', startedAt: '2026-11-10T10:00:00.000Z', endsAt: '2026-11-17T10:00:00.000Z' } });
    // Requête anticipée (sans refresh), puis relecture : connecté et `allowed: false` peut venir d'un access token expiré.
    const early = await expectRequest(ctrl, ACCESS);
    expect(early.request.context.get(SKIP_SESSION_REFRESH)).toBe(true);
    early.flush(fakeRadarAccess(false));
    (await expectRequest(ctrl, ACCESS)).flush(fakeRadarAccess(false));
    await waitFor(() => $('[data-access="trial-ended"]') !== null, 'accroche');
    await stable();
    ctrl.expectNone(LIST);
    expect($('a[href="/abonnement"]')).not.toBeNull();
    expect($('[data-plan-text]')?.textContent).toContain('Ton essai Pro est terminé');
  });

  it('Pro : liste dans l’ordre de l’API, verdict icône + mot, contrôles « Non vérifié » motivés, lien vers l’analyse', async () => {
    const page = fakeRadarPage();
    const { $, $$, host } = await openPro(page);
    const cards = $$('rj-radar-item-card');
    expect(cards).toHaveLength(page.items.length);
    // Ordre de l'API conservé (date de découverte décroissante), jamais retrié.
    expect($$('[data-analysis-link]').map((a) => a.getAttribute('href'))).toEqual(page.items.map((item) => `/analyse/${item.mint}`));
    const badges = $$('rj-verdict-badge');
    expect(badges.map((b) => b.textContent?.trim())).toEqual(expect.arrayContaining(['Sain', 'Prudence', 'Danger']));
    expect(badges.every((b) => b.querySelector('rj-icon') !== null)).toBe(true);
    expect($('[data-verdict="pending"]')?.textContent).toContain('En attente');
    const unverified = $$('[data-status="unverified"]');
    expect(unverified.length).toBeGreaterThan(0);
    expect(unverified.every((li) => li.textContent?.includes('Non vérifié') && li.querySelector('[data-reason]'))).toBe(true);
    expect($('[data-safe-reminder]')?.textContent).toContain('ne veut pas dire sans risque');
    expect($('[data-coverage]')?.textContent).toContain('contrôles sur 9');
    expect($('[data-updated]')?.textContent).toContain('Rafraîchi toutes les 5');
    // Aucune action jaune, aucun prix, volume ni market cap.
    expect($$('.bg-thunder')).toHaveLength(0);
    expect(host().textContent).not.toMatch(/\$|volume|market cap|prix/i);
    expect($('[data-end]')?.textContent).toContain('hors du radar');
    // Attribution RugCheck : mention texte + lien explicite par token, reconstruit depuis le mint.
    expect($$('[data-attribution]').map((s) => s.textContent?.trim())).toEqual(page.items.map(() => 'Données RugCheck et DexScreener'));
    const rugcheck = $$('[data-rugcheck-link]');
    expect(rugcheck.map((a) => a.getAttribute('href'))).toEqual(page.items.map((item) => `https://rugcheck.xyz/tokens/${item.mint}`));
    expect(rugcheck.every((a) => a.getAttribute('target') === '_blank' && a.getAttribute('rel')?.includes('noopener') && a.getAttribute('rel')?.includes('noreferrer'))).toBe(true);
    expect(rugcheck.every((a) => a.textContent?.trim().startsWith('Voir sur RugCheck') && a.textContent.includes('(nouvel onglet)'))).toBe(true);
    // Nom accessible = texte visible + compléments sr-only, sans aria-label (règle axe label-content-name-mismatch).
    expect($$('[data-sources] a').every((a) => !a.hasAttribute('aria-label') && a.querySelector('.sr-only')?.textContent?.includes('nouvel onglet'))).toBe(true);
    expect($('[data-attribution-footer]')?.textContent).toContain('données RugCheck');
    expect(findForbiddenRadarWords(allTexts(host()))).toEqual([]);
  });

  it('filtre par verdict (aria-pressed) puis « Charger plus »', async () => {
    const env = await openPro(fakeRadarPage(fakeRadarItems().slice(0, 2), 'cursor-2'));
    const danger = env.$<HTMLButtonElement>('[data-filter="danger"]');
    expect(env.$('[data-filter="all"]')?.getAttribute('aria-pressed')).toBe('true');
    danger?.click();
    const filtered = await expectRequest(env.ctrl, LIST);
    expect(filtered.request.params.get('verdict')).toBe('danger');
    expect(filtered.request.params.has('sort')).toBe(false);
    filtered.flush(fakeRadarPage(fakeRadarItems().slice(2, 3), 'cursor-3'));
    await waitFor(() => env.$$('rj-radar-item-card').length === 1, 'liste filtrée');
    await env.stable();
    expect(danger?.getAttribute('aria-pressed')).toBe('true');
    env.$<HTMLButtonElement>('[data-load-more]')?.click();
    const more = await expectRequest(env.ctrl, LIST);
    expect(more.request.params.get('cursor')).toBe('cursor-3');
    more.flush(fakeRadarPage(fakeRadarItems().slice(3, 4), null));
    await waitFor(() => env.$$('rj-radar-item-card').length === 2, 'page suivante');
    await env.stable();
    expect(env.$('[data-load-more]')).toBeNull();
  });

  it('vide : Rai bravo et message 24 h', async () => {
    const { $ } = await openPro(fakeRadarPage([], null));
    expect($('rj-empty-state')?.textContent).toContain('Aucun nouveau token dans les dernières 24');
  });

  it('dégradé : bandeau avec la source en cause ; en pause : bandeau neutre', async () => {
    const degraded = await openPro(fakeRadarPage(fakeRadarItems(), null, { status: 'degraded', sources: [{ id: 'dexscreener', state: 'ok' }, { id: 'rugcheck', state: 'down' }] }));
    expect(degraded.$('[data-degraded]')?.textContent).toContain('RugCheck ne répond pas');
    expect(degraded.$('[data-degraded]')?.textContent).toContain('Liste partielle');
    TestBed.resetTestingModule();
    const paused = await openPro(fakeRadarPage(fakeRadarItems(), null, { status: 'paused' }));
    expect(paused.$('[data-paused]')?.textContent).toContain('Radar en pause');
    expect(paused.$('[data-degraded]')).toBeNull();
  });

  it('erreur réseau : Rai alerte et Réessayer', async () => {
    const env = await open();
    // Requête anticipée en échec : droits relus une fois (avec refresh), puis écran d'erreur.
    (await expectRequest(env.ctrl, ACCESS)).error(new ProgressEvent('error'));
    (await expectRequest(env.ctrl, ACCESS)).error(new ProgressEvent('error'));
    await waitFor(() => env.$('rj-error-state') !== null, 'erreur');
    await env.stable();
    expect(env.$('rj-error-state')?.textContent).toContain('Raijin n’a pas pu charger le radar');
    env.$<HTMLButtonElement>('rj-error-state button')?.click();
    (await expectRequest(env.ctrl, ACCESS)).flush(fakeRadarAccess(true));
    (await expectRequest(env.ctrl, LIST)).flush(fakeRadarPage());
    await waitFor(() => env.$('[data-items]') !== null, 'liste après Réessayer');
  });

  it('radar coupé (visiteur) : aucun écran radar, redirection vers /analyse sans entrée d’historique', async () => {
    const { ctrl, host, harness } = await open('anonymous');
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, 'navigateByUrl');
    (await expectRequest(ctrl, ACCESS)).flush(fakeRadarDisabledAccess());
    await waitFor(() => router.url === '/analyse', 'redirection');
    await harness.fixture.whenStable();
    expect(navigate).toHaveBeenCalledWith('/analyse', { replaceUrl: true });
    expect(host().textContent).toContain('Autre écran');
    expect(host().querySelector('[data-access], [data-items]')).toBeNull();
    expect(TestBed.inject(RadarAvailability).open()).toBe(false);
    // Ni `GET radar`, ni seconde lecture des droits.
    ctrl.expectNone(LIST);
    ctrl.expectNone(ACCESS);
  });

  it('radar coupé et session en erreur : redirection vers /analyse, jamais l’écran d’erreur', async () => {
    const { ctrl, host, stable } = await open('session-error');
    const router = TestBed.inject(Router);
    (await expectRequest(ctrl, `${API}/auth/session`)).flush({ code: 'INTERNAL', message: 'Erreur' }, { status: 503, statusText: 'Service Unavailable' });
    await waitFor(() => TestBed.inject(AuthStore).status() === 'error', 'session en erreur');
    await stable();
    (await expectRequest(ctrl, ACCESS)).flush(fakeRadarDisabledAccess());
    await waitFor(() => router.url === '/analyse', 'redirection');
    expect(host().textContent).not.toContain('Raijin n’a pas pu charger le radar');
    expect(host().querySelector('[data-access], [data-items]')).toBeNull();
    ctrl.expectNone(LIST);
    ctrl.expectNone(ACCESS);
  });

  it('radar coupé (Pro connecté) : pas de relecture des droits, jamais l’accroche Pro', async () => {
    const { ctrl, host } = await open({ plan: 'PRO' });
    const router = TestBed.inject(Router);
    (await expectRequest(ctrl, ACCESS)).flush(fakeRadarDisabledAccess());
    await waitFor(() => router.url === '/analyse', 'redirection');
    expect(host().querySelector('[data-access]')).toBeNull();
    ctrl.expectNone(ACCESS);
    ctrl.expectNone(LIST);
  });

  it('radar coupé en cours de route (404 RADAR_DISABLED) : liste effacée, redirection', async () => {
    const env = await open();
    const router = TestBed.inject(Router);
    (await expectRequest(env.ctrl, ACCESS)).flush(fakeRadarAccess(true));
    const list = await expectRequest(env.ctrl, LIST);
    // Radar ouvert : l'entrée de navigation est affichée.
    expect(TestBed.inject(RadarAvailability).open()).toBe(true);
    list.flush(
      { code: 'RADAR_DISABLED', message: 'Le radar des nouveaux tokens n’est pas disponible pour le moment.' },
      { status: 404, statusText: 'Not Found' },
    );
    await waitFor(() => router.url === '/analyse', 'redirection');
    expect(TestBed.inject(RadarAvailability).open()).toBe(false);
  });
});
