import { workspaceRoot } from '@nx/devkit';
import { expect as baseExpect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { adminScreenReady } from './support/admin-pages';
import { loginVerifiedAdmin } from './support/admin';
import { LANDING_BOT_ORIGIN, LANDING_ORIGIN, interceptGoogle, presetConsent } from './support/landing';
import { MIN_TARGET, VIEWPORTS, findSmallTargets, horizontalOverflow } from './support/pages';
import { useFreshIp } from './support/analysis';

/**
 * Relecture finale v1.1 (docs/REVIEW.md, points 5a et 5b) : captures aux 5 largeurs, thème sombre, dans
 * docs/screenshots/v1.1/ :
 * - carte « Bot Telegram » de l'écran admin Produit (`telegram-card.ts`), écran entier et carte seule, chiffres
 *   simulés (`GET /api/v1/admin/telegram` intercepté, réponse conforme à `adminTelegramStatsSchema`) ;
 * - section `/faq#telegram` de la landing, sans bot (build de test habituel : « bientôt disponible ») et avec bot
 *   (build `TELEGRAM_BOT_USERNAME=RaijinShieldBot`, port 4331), et bloc Telegram de l'accueil (seulement avec bot).
 * Chaque capture vérifie aussi l'absence de scroll horizontal et les cibles ≥ 44 px.
 */
const expect = baseExpect.configure({ timeout: 15_000 });
const OUT = join(workspaceRoot, 'docs', 'screenshots', 'v1.1');
const WIDTHS = [320, 390, 768, 1024, 1440] as const;

test.describe.configure({ timeout: 90_000 });
test.use({ colorScheme: 'dark', reducedMotion: 'reduce' });

const viewportOf = (width: number) => VIEWPORTS.find((v) => v.width === width) ?? { width, height: 900 };

/** Réponse simulée de la carte Telegram (contrat `adminTelegramStatsSchema`, agrégats seulement). */
function fakeTelegramStats(days: number) {
  const today = new Date();
  const perDay = Array.from({ length: days }, (_, index) => {
    const date = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (days - 1 - index)));
    return { date: date.toISOString().slice(0, 10), privateScans: 18 + ((index * 7) % 23), groupScans: 6 + ((index * 5) % 13) };
  });
  return {
    days,
    activeUsers: 342,
    activeGroups: 27,
    linkedAccounts: 118,
    privateShare: 0.64,
    perDay,
    fullAnalysisClicks: 212,
    proClicks: 41,
    trialsFromBot: 19,
    proFromBot: 6,
    generatedAt: today.toISOString(),
  };
}

const telegramCard = (page: Page) => page.locator('rj-admin-telegram-card');
/** En-tête collant de la landing (`SiteHeader.astro`), masqué pour les captures d'élément (il s'y superposerait). */
const HIDE_LANDING_HEADER = 'header.sticky { visibility: hidden !important; }';

test.describe('admin Produit : carte Bot Telegram', () => {
  for (const width of WIDTHS) {
    test(`capture admin-produit-telegram ${width}px`, async ({ page }) => {
      await page.setViewportSize(viewportOf(width));
      await useFreshIp(page);
      await loginVerifiedAdmin(page);
      await page.route('**/api/v1/admin/telegram?**', (route) => {
        const days = Number(new URL(route.request().url()).searchParams.get('days') ?? 7);
        return route.fulfill({ json: fakeTelegramStats(days) });
      });
      await page.goto('/admin/produit');
      await expect(page.locator('main h1').first()).toHaveText('Produit');
      await adminScreenReady(page);
      const card = telegramCard(page);
      await expect(card.getByRole('heading', { name: 'Bot Telegram' })).toBeVisible();
      await expect(card.getByText('Utilisateurs actifs')).toBeVisible();
      await expect(card.getByText('Abonnés Pro venus du bot')).toBeVisible();
      await expect(card.getByTestId('telegram-groups-note')).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      expect(await horizontalOverflow(page), 'scroll horizontal').toBeLessThanOrEqual(0);
      expect(await findSmallTargets(page, MIN_TARGET), 'cibles trop petites').toEqual([]);

      await page.screenshot({ path: join(OUT, `admin-ecran-produit-${width}.png`), fullPage: true, animations: 'disabled' });
      // Carte seule : la barre du haut collante (< 1024 px) se superposerait à une capture d'élément.
      const png = await card.screenshot({
        path: join(OUT, `admin-produit-telegram-${width}.png`),
        animations: 'disabled',
        style: 'rj-admin-shell header.sticky { visibility: hidden !important; }',
      });
      expect(png.byteLength).toBeGreaterThan(1000);
    });
  }
});

/** Section Telegram de la landing : textes corrigés (`97bade1`), `/scan` = analyse, `/watch` = suivi. */
async function expectTelegramTexts(page: Page): Promise<void> {
  const section = page.locator('section#telegram');
  await expect(section.getByRole('heading', { level: 2, name: 'Bot Telegram' })).toBeVisible();
  await expect(section.locator('li', { hasText: '/scan' })).toContainText('analyse ponctuelle d');
  await expect(section.locator('li', { hasText: '/scan' })).not.toContainText('suivi');
  await expect(section.locator('li', { hasText: '/watch' })).toContainText('ajoute un token à tes suivis');
  await expect(section).toContainText('pas un conseil en investissement');
}

async function openLanding(page: Page, url: string, heading: string): Promise<void> {
  await interceptGoogle(page);
  await presetConsent(page, 'denied');
  const res = await page.goto(url);
  expect(res?.status()).toBe(200);
  await expect(page.locator('main h1').first()).toHaveText(heading);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

const LANDING_VARIANTS = [
  { name: 'sans-bot', origin: LANDING_ORIGIN, bot: false },
  { name: 'avec-bot', origin: LANDING_BOT_ORIGIN, bot: true },
] as const;

test.describe('landing : bot Telegram', () => {
  for (const variant of LANDING_VARIANTS) {
    for (const width of WIDTHS) {
      test(`capture landing-faq-telegram-${variant.name} ${width}px`, async ({ page }) => {
        await page.setViewportSize(viewportOf(width));
        await openLanding(page, `${variant.origin}/faq#telegram`, 'Questions fréquentes');
        await expectTelegramTexts(page);
        const section = page.locator('section#telegram');
        const button = section.getByRole('link', { name: 'Ouvrir le bot dans Telegram' });
        if (variant.bot) {
          await expect(button).toHaveAttribute('href', /^https:\/\/t\.me\/RaijinShieldBot\?start=/);
          await expect(section.getByText('Le bot Telegram sera bientôt disponible.')).toHaveCount(0);
        } else {
          await expect(button).toHaveCount(0);
          await expect(section.getByText('Le bot Telegram sera bientôt disponible.')).toBeVisible();
        }
        expect(await horizontalOverflow(page), 'scroll horizontal').toBeLessThanOrEqual(0);
        expect(await findSmallTargets(page, MIN_TARGET), 'cibles trop petites').toEqual([]);
        // Écran tel qu'ouvert par le lien `/faq#telegram`, puis la section entière.
        await page.screenshot({ path: join(OUT, `landing-faq-ancre-telegram-${variant.name}-${width}.png`), animations: 'disabled' });
        const png = await section.screenshot({
          path: join(OUT, `landing-faq-telegram-${variant.name}-${width}.png`),
          animations: 'disabled',
          style: HIDE_LANDING_HEADER,
        });
        expect(png.byteLength).toBeGreaterThan(1000);
      });
    }
  }

  for (const width of WIDTHS) {
    test(`capture landing-accueil-telegram ${width}px (avec bot ; absent sans bot)`, async ({ page }) => {
      await page.setViewportSize(viewportOf(width));
      // Sans bot : aucun bloc Telegram sur l'accueil.
      await openLanding(page, `${LANDING_ORIGIN}/`, 'Vérifie avant de signer.');
      await expect(page.getByRole('heading', { name: 'Vérifie un token directement dans Telegram' })).toHaveCount(0);

      await openLanding(page, `${LANDING_BOT_ORIGIN}/`, 'Vérifie avant de signer.');
      const block = page.locator('section[aria-labelledby="telegram-compact-title"]');
      await expect(block.getByRole('heading', { level: 2, name: 'Vérifie un token directement dans Telegram' })).toBeVisible();
      await expect(block.getByRole('link', { name: 'Ouvrir le bot dans Telegram' })).toHaveAttribute('href', /^https:\/\/t\.me\/RaijinShieldBot\?start=/);
      await expect(block).toContainText('pas un conseil en investissement');
      await block.scrollIntoViewIfNeeded();
      expect(await horizontalOverflow(page), 'scroll horizontal').toBeLessThanOrEqual(0);
      expect(await findSmallTargets(page, MIN_TARGET), 'cibles trop petites').toEqual([]);
      await page.screenshot({ path: join(OUT, `landing-accueil-telegram-avec-bot-${width}.png`), animations: 'disabled' });
      const png = await block.screenshot({
        path: join(OUT, `landing-accueil-bloc-telegram-avec-bot-${width}.png`),
        animations: 'disabled',
        style: HIDE_LANDING_HEADER,
      });
      expect(png.byteLength).toBeGreaterThan(1000);
    });
  }
});
