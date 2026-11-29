import { workspaceRoot } from '@nx/devkit';
import { expect as baseExpect, test, type Page, type Route } from '@playwright/test';
import { join } from 'node:path';
import { useFreshIp } from './support/analysis';
import { DESKTOP_MIN, MIN_TARGET, findSmallTargets, horizontalOverflow, shellSidebar, shellTabBar } from './support/pages';
import { RADAR_H1, RADAR_TEASER_TITLE } from './support/radar';

/**
 * Radar coupé (décision D3, docs/RADAR.md §2), côté app. L'app n'a aucun drapeau propre : elle lit `enabled` dans
 * `GET radar/access` (`RadarAvailability`, préchargement `analyse-prefetch.js`, `RadarStore`). L'API des e2e tourne
 * radar ouvert (`RADAR_ENABLED=1`, playwright.config.mts) : ici, `GET radar/access` est remplacé par la réponse d'une
 * API coupée (même forme que `radarAccessResponseSchema`, `enabled: false`) et `GET radar` par son 404
 * `RADAR_DISABLED`. Le comportement serveur du cas coupé est vérifié contre une vraie API `RADAR_ENABLED=0` par
 * apps/api-e2e/src/api/radar-disabled.e2e.spec.ts.
 *
 * Attendu aux 5 largeurs : aucune entrée « Radar » (barre latérale ≥ 1024 px, raccourcis du header en dessous), seule
 * « Scan de wallet » reste ; `/radar` remplacé par `/analyse` (sans entrée d'historique), jamais l'accroche Pro ni un
 * écran radar. Captures `radar-coupe-navigation-<largeur>.png` dans docs/screenshots/v1.1/.
 */
const expect = baseExpect.configure({ timeout: 15_000 });

test.describe.configure({ timeout: 60_000 });

const WIDTHS = [320, 390, 768, 1024, 1440] as const;
const VIEWPORT_HEIGHTS: Record<(typeof WIDTHS)[number], number> = { 320: 568, 390: 844, 768: 1024, 1024: 768, 1440: 900 };
const SHOTS = join(workspaceRoot, 'docs', 'screenshots', 'v1.1');

const DISABLED_ACCESS = { enabled: false, allowed: false, windowHours: 24, refreshMinutes: 5 };
const DISABLED_LIST = { code: 'RADAR_DISABLED', message: 'Cette fonctionnalité n’est pas disponible.' };

/** Réponses d'une API radar coupé ; renvoie le nombre de lectures de `radar/access` servies. */
async function radarOff(page: Page): Promise<{ accessCalls: () => number }> {
  let calls = 0;
  await page.context().route(
    (url) => url.pathname === '/api/v1/radar/access',
    (route: Route) => {
      calls += 1;
      return route.fulfill({ json: DISABLED_ACCESS });
    },
  );
  await page.context().route(
    (url) => url.pathname === '/api/v1/radar',
    (route: Route) => route.fulfill({ status: 404, json: DISABLED_LIST }),
  );
  return { accessCalls: () => calls };
}

/** Navigation de la coque affichée et « Scan de wallet » rendu (raccourcis du header chargés `@defer (on idle)`). */
async function expectShellWithoutRadar(page: Page, width: number): Promise<void> {
  const desktop = width >= DESKTOP_MIN;
  const secondary = desktop ? shellSidebar(page) : page.locator('rj-app-shell header rj-header-shortcuts');
  if (desktop) await expect(shellSidebar(page)).toBeVisible();
  else await expect(shellTabBar(page)).toBeVisible();
  await expect(secondary.locator('a[href="/wallet"]')).toBeVisible();
  await expect(page.locator('rj-app-shell a[href="/radar"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Radar\b/ })).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await useFreshIp(page);
});

test.describe('radar coupé (enabled: false)', () => {
  test.use({ colorScheme: 'dark', reducedMotion: 'reduce' });

  for (const width of WIDTHS) {
    test(`navigation sans « Radar » ${width}px (capture radar-coupe-navigation)`, async ({ page }) => {
      await page.setViewportSize({ width, height: VIEWPORT_HEIGHTS[width] });
      const off = await radarOff(page);
      await page.goto('/analyse');
      await expect(page.locator('main h1').first()).toBeVisible();
      // La décision vient bien de l'API (lecture au repos après le premier rendu), pas d'un état par défaut figé.
      await expect.poll(off.accessCalls, 'GET radar/access lu par l’app').toBeGreaterThan(0);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await expectShellWithoutRadar(page, width);
      expect(await horizontalOverflow(page), 'scroll horizontal').toBeLessThanOrEqual(0);
      expect(await findSmallTargets(page, MIN_TARGET), `cibles < ${MIN_TARGET} px`).toEqual([]);
      const png = await page.screenshot({ path: join(SHOTS, `radar-coupe-navigation-${width}.png`), animations: 'disabled' });
      expect(png.byteLength).toBeGreaterThan(1000);
    });

    test(`/radar → /analyse sans écran radar ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: VIEWPORT_HEIGHTS[width] });
      await radarOff(page);
      await page.goto('/analyse');
      await expect(page.locator('main h1').first()).toBeVisible();
      await page.goto('/radar');
      await expect(page).toHaveURL(/\/analyse$/);
      await expect(page.locator('main h1').first()).toBeVisible();
      await expect(page.getByRole('heading', { name: RADAR_H1 })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: RADAR_TEASER_TITLE })).toHaveCount(0);
      await expect(page.locator('rj-radar-view')).toHaveCount(0);
      await expectShellWithoutRadar(page, width);
      // `replaceUrl` : `/radar` ne reste pas dans l'historique (retour = page précédente, jamais un nouvel aller-retour).
      await page.goBack();
      await expect(page).not.toHaveURL(/\/radar$/);
      expect(await horizontalOverflow(page), 'scroll horizontal').toBeLessThanOrEqual(0);
    });
  }
});
