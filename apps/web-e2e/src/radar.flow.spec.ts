import AxeBuilder from '@axe-core/playwright';
import { workspaceRoot } from '@nx/devkit';
import { expect as baseExpect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { useFreshIp } from './support/analysis';
import { createVerifiedAccount, loginViaApi, registerViaApi } from './support/auth';
import { MIN_TARGET, findSmallTargets, horizontalOverflow } from './support/pages';
import {
  RADAR_DEMO_STATES,
  RADAR_DISCLAIMER,
  RADAR_ERROR_TITLE,
  RADAR_TEASER_TITLE,
  deleteRadarRows,
  endTrial,
  expectNoForbiddenRadarWords,
  mockItems,
  mockPage,
  mockRadarList,
  openRadar,
  radarTrialAccount,
  radarView,
  recordRadarListRequests,
  seedRadarRows,
} from './support/radar';
import { api, startTrial } from './support/watch';

/**
 * Radar des nouveaux tokens (v1.1, docs/RADAR.md §9, §11, §12) : app de dev (4200, proxy /api), API réelle en mode
 * fixtures (droits, session ; collecteur du radar indisponible, jamais de réseau). Les listes viennent soit de lignes
 * posées en base (`RadarEntry`, comme le job `radar-check`), soit de réponses simulées de `GET radar` (états vide,
 * erreur, dégradé, en pause, pagination). `/_design/radar?etat=…` (données fictives, sans API) : axe, largeurs,
 * vocabulaire et captures de chaque état.
 */
const expect = baseExpect.configure({ timeout: 15_000 });

test.describe.configure({ timeout: 90_000 });
test.use({ viewport: { width: 390, height: 844 } });

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const WIDTHS = [320, 390, 768, 1024, 1440] as const;
/** Hauteurs d'écran de support/pages.ts (`VIEWPORTS`) pour les captures dans la coque. */
const VIEWPORT_HEIGHTS: Record<(typeof WIDTHS)[number], number> = { 320: 568, 390: 844, 768: 1024, 1024: 768, 1440: 900 };
const SHOTS = join(workspaceRoot, 'docs', 'screenshots', 'v1.1');

async function axe(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.map((n) => `${n.target.join(' ')} — ${n.failureSummary?.replace(/\s+/g, ' ')}`),
  }));
}

const cards = (page: Page) => page.locator('[data-items] > li');
const teaser = (page: Page, kind: string) => page.locator(`[data-access="${kind}"]`);
/** Carte du token nommé `name` (nom affiché, non fiable). */
const cardOf = (page: Page, name: string | undefined) => cards(page).filter({ has: page.locator('[data-token-name]', { hasText: name ?? '(aucun)' }) });

/** Mentions obligatoires visibles en haut et en bas de l'écran. */
async function expectDisclaimers(page: Page): Promise<void> {
  await expect(page.locator('[data-disclaimer-top]')).toHaveText(RADAR_DISCLAIMER);
  await expect(page.locator('[data-disclaimer-bottom]')).toContainText(RADAR_DISCLAIMER);
}

/** Accroche Pro sans aucune donnée de token : pas de liste, pas de filtre, aucune requête `GET radar`. */
async function expectTeaserWithoutData(page: Page, kind: string, listRequests: URL[]): Promise<void> {
  const card = teaser(page, kind);
  await expect(card.getByRole('heading', { name: RADAR_TEASER_TITLE })).toBeVisible();
  await expect(card.locator('[data-features] li')).toHaveCount(3);
  await expect(page.locator('[data-items]')).toHaveCount(0);
  await expect(page.locator('[data-filters]')).toHaveCount(0);
  await expect(page.locator('rj-radar-item-card')).toHaveCount(0);
  await expectDisclaimers(page);
  await expectNoForbiddenRadarWords(page, `accroche ${kind}`);
  expect(listRequests.map((url) => url.toString()), 'aucune requête GET /api/v1/radar').toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await useFreshIp(page);
});

test.describe('accroche Pro (aucune donnée)', () => {
  test('visiteur : accroche, inscription et connexion avec retour sur /radar', async ({ page }) => {
    const listRequests = recordRadarListRequests(page);
    await openRadar(page);
    await expectTeaserWithoutData(page, 'signed-out', listRequests);
    const card = teaser(page, 'signed-out');
    await expect(card.getByRole('link', { name: 'Créer un compte' })).toHaveAttribute('href', '/compte/inscription?redirect=%2Fradar');
    await expect(card.getByRole('link', { name: 'Se connecter' })).toHaveAttribute('href', '/compte/connexion?redirect=%2Fradar');
  });

  test('Gratuit : accroche « Voir l’offre Pro », l’API répond 403 RADAR_PLAN_REQUIRED', async ({ page, context }) => {
    const listRequests = recordRadarListRequests(page);
    await createVerifiedAccount(context, 'radar-gratuit');
    await openRadar(page);
    await expectTeaserWithoutData(page, 'free', listRequests);
    await expect(teaser(page, 'free').getByRole('link', { name: 'Voir l’offre Pro' })).toHaveAttribute('href', '/abonnement');

    expect(await api(context.request, 'GET', '/radar/access')).toMatchObject({ status: 200, body: { enabled: true, allowed: false } });
    const res = await api(context.request, 'GET', '/radar');
    expect(res.status).toBe(403);
    expect(res.body['code']).toBe('RADAR_PLAN_REQUIRED');
    expect(res.body).not.toHaveProperty('items');
  });

  test('e-mail non vérifié (essai actif) : accroche « Confirmer mon adresse », aucune donnée', async ({ page, context }) => {
    const listRequests = recordRadarListRequests(page);
    const { email, password } = await registerViaApi(context, 'radar-non-verifie');
    await startTrial(email);
    await loginViaApi(context, email, password);
    await openRadar(page);
    await expectTeaserWithoutData(page, 'verify-email', listRequests);
    await expect(teaser(page, 'verify-email').getByRole('link', { name: 'Confirmer mon adresse' })).toHaveAttribute('href', '/compte/verifier-email');
    expect((await api(context.request, 'GET', '/radar')).status).toBe(403);
  });

  test('essai Pro terminé : accroche dédiée, aucune donnée', async ({ page, context }) => {
    const listRequests = recordRadarListRequests(page);
    const { email } = await createVerifiedAccount(context, 'radar-essai-fini');
    await endTrial(email);
    await openRadar(page);
    await expectTeaserWithoutData(page, 'trial-ended', listRequests);
    await expect(teaser(page, 'trial-ended').locator('[data-plan-text]')).toContainText('Ton essai Pro est terminé');
  });
});

test.describe('essai Pro : liste', () => {
  test('lignes réelles (GET radar) triées par date, contrôles clés, clic → /analyse/<mint>', async ({ page, context }) => {
    const rows = await seedRadarRows(`Radar e2e ${Date.now().toString(36)}`, ['warn', 'danger', null]);
    try {
      const { email } = await createVerifiedAccount(context, 'radar-essai');
      await startTrial(email);
      const listRequests = recordRadarListRequests(page);
      await openRadar(page);
      await expect(cards(page).first()).toBeVisible();
      await expectDisclaimers(page);
      await expect(page.locator('[data-coverage-text]')).toContainText('La liste n’est pas exhaustive.');
      await expect(page.locator('[data-updated]')).toContainText('Rafraîchi toutes les 5');

      // Nos lignes, dans l'ordre de découverte (de la plus récente à la plus ancienne), parmi celles de la base.
      const names = await page.locator('[data-items] [data-token-name]').allInnerTexts();
      const ours = names.filter((name) => rows.some((row) => row.name === name.trim()));
      expect(ours.map((name) => name.trim())).toEqual(rows.map((row) => row.name));

      const [warnRow, dangerRow, pendingRow] = rows;
      const warn = cardOf(page, warnRow?.name);
      const danger = cardOf(page, dangerRow?.name);
      await expect(warn.getByRole('status', { name: /^Verdict : Prudence/ })).toBeVisible();
      await expect(danger.getByRole('status', { name: /^Verdict : Danger/ })).toBeVisible();
      await expect(cardOf(page, pendingRow?.name).getByRole('status', { name: 'Verdict : en attente' })).toBeVisible();
      // 5 contrôles clés, icône + mot ; aucune valeur de prix, volume ni market cap.
      await expect(warn.locator('[data-check]')).toHaveCount(5);
      expect(await warn.locator('[data-check]').evaluateAll((els) => els.map((el) => el.getAttribute('data-check')))).toEqual([
        'mint_authority',
        'freeze_authority',
        'liquidity',
        'holder_concentration',
        'rugcheck',
      ]);
      await expect(radarView(page)).not.toContainText(/\$\s?\d|prix|volume|market cap|capitalisation/i);
      await expectNoForbiddenRadarWords(page, 'liste réelle');

      // Aucun paramètre de tri n'est jamais envoyé.
      for (const url of listRequests) expect([...url.searchParams.keys()].filter((key) => !['limit', 'cursor', 'verdict'].includes(key))).toEqual([]);

      // Clic → analyse complète existante.
      await danger.getByRole('link', { name: `Voir l’analyse complète de ${dangerRow?.name}` }).click();
      await expect(page).toHaveURL(new RegExp(`/analyse/${dangerRow?.mint}$`));
    } finally {
      await deleteRadarRows(rows);
    }
  });

  test('filtre par verdict (chips) et « Charger plus » jusqu’à la fin de liste (réponses simulées)', async ({ page, context }) => {
    const { email, password } = await radarTrialAccount();
    await loginViaApi(context, email, password);
    const first = mockItems(4);
    const second = mockItems(3, 4);
    const seen: URL[] = [];
    await mockRadarList(page, async (url, route) => {
      seen.push(url);
      const verdict = url.searchParams.get('verdict');
      if (verdict) return route.fulfill({ json: mockPage([...first, ...second].filter((item) => item.verdict === verdict)) });
      if (url.searchParams.get('cursor') === 'page2') return route.fulfill({ json: mockPage(second) });
      return route.fulfill({ json: mockPage(first, 'page2') });
    });
    await openRadar(page);
    await expect(cards(page)).toHaveCount(4);
    await expect(page.locator('[data-end]')).toHaveCount(0);

    // « Charger plus » : la page suivante est ajoutée à la suite, puis la fin de liste est annoncée.
    await page.locator('[data-load-more]').click();
    await expect(cards(page)).toHaveCount(7);
    await expect(page.locator('[data-end]')).toHaveText(/Plus ancien que 24\sh : hors du radar\./);
    await expect(page.locator('[data-load-more]')).toHaveCount(0);
    expect(seen.some((url) => url.searchParams.get('cursor') === 'page2')).toBe(true);

    // Filtre Danger : requête `verdict=danger`, seules les lignes Danger, puce pressée.
    const filters = page.locator('[data-filters]');
    await filters.locator('[data-filter="danger"]').click();
    await expect(filters.locator('[data-filter="danger"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(filters.locator('[data-filter="all"]')).toHaveAttribute('aria-pressed', 'false');
    const dangers = [...first, ...second].filter((item) => item.verdict === 'danger');
    await expect(cards(page)).toHaveCount(dangers.length);
    await expect(cards(page).getByRole('status', { name: /^Verdict : Danger/ })).toHaveCount(dangers.length);
    expect(seen.some((url) => url.searchParams.get('verdict') === 'danger')).toBe(true);

    // Filtre « En attente » sans résultat simulé → état vide du filtre, retour à tous les verdicts.
    await page.unroute((url) => url.pathname === '/api/v1/radar');
    await mockRadarList(page, (url, route) =>
      route.fulfill({ json: url.searchParams.get('verdict') === 'pending' ? mockPage([]) : mockPage(first, 'page2') }),
    );
    await filters.locator('[data-filter="pending"]').click();
    await expect(page.getByRole('heading', { name: /Aucun token « .+ » dans les dernières 24\sh/ })).toBeVisible();
    await page.getByRole('button', { name: 'Voir tous les verdicts' }).click();
    await expect(cards(page)).toHaveCount(4);
    for (const url of seen) expect([...url.searchParams.keys()].filter((key) => !['limit', 'cursor', 'verdict'].includes(key))).toEqual([]);
    await expectNoForbiddenRadarWords(page, 'liste filtrée');
  });

  test('« Charger plus » en échec : liste gardée, Réessayer', async ({ page, context }) => {
    const { email, password } = await radarTrialAccount();
    await loginViaApi(context, email, password);
    const first = mockItems(4);
    let failMore = true;
    await mockRadarList(page, (url, route) => {
      if (url.searchParams.get('cursor')) {
        if (failMore) return route.fulfill({ status: 503, json: { code: 'UPSTREAM_UNAVAILABLE', message: 'Indisponible.' } });
        return route.fulfill({ json: mockPage(mockItems(2, 4)) });
      }
      return route.fulfill({ json: mockPage(first, 'page2') });
    });
    await openRadar(page);
    await page.locator('[data-load-more]').click();
    await expect(page.locator('[data-more-error]')).toBeVisible();
    await expect(cards(page)).toHaveCount(4);
    failMore = false;
    await page.getByRole('button', { name: 'Réessayer' }).click();
    await expect(cards(page)).toHaveCount(6);
    await expect(page.locator('[data-end]')).toBeVisible();
  });

  const STATES = [
    {
      name: 'vide',
      body: () => mockPage([]),
      check: async (page: Page) => {
        await expect(page.getByRole('heading', { name: /Aucun nouveau token dans les dernières 24\sh/ })).toBeVisible();
        await expect(cards(page)).toHaveCount(0);
      },
    },
    {
      name: 'dégradé',
      body: () => mockPage(mockItems(3), null, 'degraded'),
      check: async (page: Page) => {
        await expect(page.locator('[data-degraded]')).toContainText('Liste partielle.');
        await expect(cards(page)).toHaveCount(3);
      },
    },
    {
      name: 'en pause',
      body: () => mockPage(mockItems(3), null, 'paused'),
      check: async (page: Page) => {
        await expect(page.locator('[data-paused]')).toContainText('Radar en pause.');
        await expect(cards(page)).toHaveCount(3);
      },
    },
  ] as const;

  for (const state of STATES) {
    test(`état ${state.name} (réponse simulée)`, async ({ page, context }) => {
      const { email, password } = await radarTrialAccount();
      await loginViaApi(context, email, password);
      await mockRadarList(page, (_url, route) => route.fulfill({ json: state.body() }));
      await openRadar(page);
      await state.check(page);
      await expectDisclaimers(page);
      await expectNoForbiddenRadarWords(page, `état ${state.name}`);
      expect(await axe(page), `axe état ${state.name}`).toEqual([]);
    });
  }

  test('erreur réseau : écran d’erreur, Réessayer recharge la liste', async ({ page, context }) => {
    const { email, password } = await radarTrialAccount();
    await loginViaApi(context, email, password);
    let fail = true;
    await mockRadarList(page, (_url, route) => (fail ? route.abort('connectionrefused') : route.fulfill({ json: mockPage(mockItems(2)) })));
    await openRadar(page);
    await expect(page.getByRole('heading', { name: RADAR_ERROR_TITLE })).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
    expect(await axe(page), 'axe état erreur').toEqual([]);
    fail = false;
    await page.getByRole('button', { name: 'Réessayer' }).click();
    await expect(cards(page)).toHaveCount(2);
  });

  test('erreur serveur (500) : écran d’erreur sans 5xx affiché brut', async ({ page, context }) => {
    const { email, password } = await radarTrialAccount();
    await loginViaApi(context, email, password);
    await mockRadarList(page, (_url, route) => route.fulfill({ status: 500, json: { code: 'INTERNAL_ERROR', message: 'Erreur interne.' } }));
    await openRadar(page);
    await expect(page.getByRole('heading', { name: RADAR_ERROR_TITLE })).toBeVisible();
    await expect(radarView(page)).not.toContainText('500');
  });
});

test.describe('largeurs, axe et cibles (liste simulée)', () => {
  for (const width of WIDTHS) {
    test(`/radar ${width}px : pas de scroll horizontal, cibles ≥ ${MIN_TARGET} px, mots autorisés`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: width < 768 ? 800 : 900 });
      const { email, password } = await radarTrialAccount();
      await loginViaApi(context, email, password);
      await mockRadarList(page, (_url, route) => route.fulfill({ json: mockPage(mockItems(6), 'page2') }));
      await openRadar(page);
      await expect(cards(page)).toHaveCount(6);
      expect(await horizontalOverflow(page), 'scroll horizontal').toBeLessThanOrEqual(0);
      expect(await findSmallTargets(page, MIN_TARGET), 'cibles trop petites').toEqual([]);
      await expectNoForbiddenRadarWords(page, `/radar ${width}px`);
    });
  }

  for (const width of [390, 1440]) {
    test(`axe /radar liste ${width}px et accroche visiteur ${width}px : zéro violation`, async ({ page, context, browser }) => {
      await page.setViewportSize({ width, height: 900 });
      const { email, password } = await radarTrialAccount();
      await loginViaApi(context, email, password);
      await mockRadarList(page, (_url, route) => route.fulfill({ json: mockPage(mockItems(6), 'page2') }));
      await openRadar(page);
      await expect(cards(page)).toHaveCount(6);
      expect(await axe(page), 'axe liste').toEqual([]);

      // @axe-core/playwright exige une page issue de browser.newContext() (browser.newPage() refusé : « Please use
      // browser.newContext() »).
      const visitorContext = await browser.newContext({ viewport: { width, height: 900 } });
      try {
        const visitor = await visitorContext.newPage();
        await openRadar(visitor);
        await expect(teaser(visitor, 'signed-out')).toBeVisible();
        expect(await axe(visitor), 'axe accroche visiteur').toEqual([]);
      } finally {
        await visitorContext.close();
      }
    });
  }
});

/**
 * Référence `/_design/radar` (données fictives, aucune API) : chaque état aux 5 largeurs (pas de scroll horizontal,
 * cibles ≥ 44 px, aucun mot interdit), axe à 390 et 1440 px, et captures dans docs/screenshots/v1.1/.
 */
test.describe('référence /_design/radar', () => {
  test.use({ colorScheme: 'dark', reducedMotion: 'reduce' });

  for (const state of RADAR_DEMO_STATES) {
    for (const width of WIDTHS) {
      test(`_design radar ${state} ${width}px : largeur, cibles, vocabulaire, capture`, async ({ page }) => {
        await page.setViewportSize({ width, height: width < 768 ? 800 : 900 });
        await openRadar(page, `/_design/radar?etat=${state}`);
        await expect(page.locator(`button[aria-pressed="true"]`).first()).toBeVisible();
        await expect(page.locator('[data-loading]')).toHaveCount(state === 'chargement' ? 1 : 0);
        expect(await horizontalOverflow(page), 'scroll horizontal').toBeLessThanOrEqual(0);
        expect(await findSmallTargets(page, MIN_TARGET), 'cibles trop petites').toEqual([]);
        await expectNoForbiddenRadarWords(page, `_design ${state}`);
        // Capture de l'écran radar seul (sans le sélecteur d'états de la page de référence).
        // La coque fixe (header, barre d'onglets) se superposerait à la capture d'un élément plus haut que l'écran.
        await radarView(page).screenshot({
          path: join(SHOTS, `radar-${state}-${width}.png`),
          animations: 'disabled',
          style: 'rj-app-shell > rj-tab-bar, rj-app-shell header:not(rj-radar-view *) { visibility: hidden !important; }',
        });
      });
    }
    for (const width of [390, 1440]) {
      test(`axe _design radar ${state} ${width}px : zéro violation`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await openRadar(page, `/_design/radar?etat=${state}`);
        expect(await axe(page)).toEqual([]);
      });
    }
  }
});

/**
 * Relecture finale v1.1 (docs/REVIEW.md, point 5c) : `/radar` dans la coque réelle de l'app (en-tête, barre d'onglets
 * sous 1024 px, barre latérale au-delà, entrée « Radar · Pro » active), aux 5 largeurs, hauteur d'écran. États :
 * liste et vide (réponses simulées de `GET radar`, compte en essai Pro), accès refusé Gratuit et visiteur (API réelle).
 * Captures `radar-coque-<état>-<largeur>.png` dans docs/screenshots/v1.1/.
 */
const SHELL_STATES: { name: string; open: (page: Page) => Promise<void> }[] = [
  {
    name: 'liste',
    open: async (page) => {
      const { email, password } = await radarTrialAccount();
      await loginViaApi(page.context(), email, password);
      await mockRadarList(page, (_url, route) => route.fulfill({ json: mockPage(mockItems(6), 'page2') }));
      await openRadar(page);
      await expect(cards(page)).toHaveCount(6);
      // Cartes visibles sous la coque (en-tête collant, barre d'onglets) : attribution RugCheck et DexScreener comprise.
      await expect(cards(page).first().getByRole('link', { name: /^Voir sur RugCheck/ })).toBeVisible();
      await page.locator('[data-items]').evaluate((list) => {
        list.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -88);
      });
    },
  },
  {
    name: 'vide',
    open: async (page) => {
      const { email, password } = await radarTrialAccount();
      await loginViaApi(page.context(), email, password);
      await mockRadarList(page, (_url, route) => route.fulfill({ json: mockPage([]) }));
      await openRadar(page);
      await expect(page.getByRole('heading', { name: /Aucun nouveau token dans les dernières 24\sh/ })).toBeVisible();
    },
  },
  {
    name: 'gratuit',
    open: async (page) => {
      await createVerifiedAccount(page.context(), 'radar-coque-gratuit');
      await openRadar(page);
      await expect(teaser(page, 'free').getByRole('heading', { name: RADAR_TEASER_TITLE })).toBeVisible();
    },
  },
  {
    name: 'visiteur',
    open: async (page) => {
      await openRadar(page);
      await expect(teaser(page, 'signed-out').getByRole('heading', { name: RADAR_TEASER_TITLE })).toBeVisible();
    },
  },
];

test.describe('captures /radar dans la coque', () => {
  test.use({ colorScheme: 'dark', reducedMotion: 'reduce' });

  for (const state of SHELL_STATES) {
    for (const width of WIDTHS) {
      test(`capture radar-coque-${state.name} ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: VIEWPORT_HEIGHTS[width] });
        await state.open(page);
        // La coque est bien là : barre latérale (≥ 1024 px) ou barre d'onglets + raccourcis du header, entrée « Radar »
        // active (barre latérale, ou raccourci du header sous 1024 px, chargé `@defer (on idle)`).
        await expect(page.locator('rj-app-shell header').first()).toBeVisible();
        const desktop = width >= 1024;
        await expect(desktop ? page.locator('rj-app-shell > rj-sidebar > aside') : page.locator('rj-app-shell > rj-tab-bar > nav')).toBeVisible();
        const radarLink = desktop
          ? page.locator('rj-app-shell > rj-sidebar > aside a[href="/radar"]')
          : page.locator('rj-app-shell header rj-header-shortcuts a[href="/radar"]');
        await expect(radarLink).toHaveAttribute('aria-current', 'page');
        expect(await horizontalOverflow(page), 'scroll horizontal').toBeLessThanOrEqual(0);
        await expectDisclaimers(page);
        await expectNoForbiddenRadarWords(page, `coque ${state.name} ${width}px`);
        const png = await page.screenshot({ path: join(SHOTS, `radar-coque-${state.name}-${width}.png`), animations: 'disabled' });
        expect(png.byteLength).toBeGreaterThan(1000);
      });
    }
  }
});
