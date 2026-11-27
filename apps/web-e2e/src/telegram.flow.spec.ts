import AxeBuilder from '@axe-core/playwright';
import { workspaceRoot } from '@nx/devkit';
import { expect as baseExpect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { useFreshIp } from './support/analysis';
import { createVerifiedAccount, loginViaApi } from './support/auth';
import { MIN_TARGET, findSmallTargets, horizontalOverflow } from './support/pages';

/**
 * Carte Telegram de l'écran Compte (docs/BOT.md §6, §13 « Web ») contre l'API réelle : non relié → « Connecter
 * Telegram » (deep link t.me à usage unique) → le bot consomme le code (`POST internal/bot/links`, jeton de service,
 * sans en-tête de proxy, comme sur le réseau interne) → « Vérifier la liaison » → relié ; alertes coupées puis
 * rétablies ; déliaison. Largeurs, cibles tactiles, axe et captures (`docs/screenshots/v1.1/`). L'API de test doit être
 * lancée avec `BOT_SERVICE_TOKEN` = `E2E_BOT_SERVICE_TOKEN` et `TELEGRAM_BOT_USERNAME` (playwright.config.mts).
 * `/_design/telegram?etat=…` (fausse API) : chaque état aux 5 largeurs.
 */
const expect = baseExpect.configure({ timeout: 15_000 });
test.describe.configure({ timeout: 90_000 });
test.use({ viewport: { width: 390, height: 844 } });

const API_ORIGIN = process.env['API_ORIGIN'] ?? 'http://localhost:3100';
const E2E_BOT_SERVICE_TOKEN = process.env['E2E_BOT_SERVICE_TOKEN'] ?? 'e2e-bot-service-token-banc-local-0123456789abcdef';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const WIDTHS = [320, 390, 768, 1024, 1440] as const;
const SHOTS = join(workspaceRoot, 'docs', 'screenshots', 'v1.1');
const DEMO_STATES = ['non-relie', 'lien', 'expire', 'relie', 'alertes-coupees', 'indisponible', 'chargement', 'erreur'] as const;

const card = (page: Page) => page.locator('rj-telegram-settings');
const state = (page: Page, name: string) => card(page).locator(`[data-telegram-state="${name}"]`);

async function axe(page: Page, include: string) {
  const results = await new AxeBuilder({ page }).include(include).withTags(TAGS).analyze();
  return results.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(' ')) }));
}

/** Requête du bot vers l'API (réseau interne : aucun X-Forwarded-For). */
async function botRequest(method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${API_ORIGIN}/api/v1/internal/bot${path}`, {
    method,
    headers: { Authorization: `Bearer ${E2E_BOT_SERVICE_TOKEN}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

function telegramId(): string {
  return String(1_000_000_000 + Math.floor(Math.random() * 8_000_000_000));
}

async function expectLayout(page: Page, label: string): Promise<void> {
  expect(await horizontalOverflow(page), `${label} : pas de défilement horizontal`).toBeLessThanOrEqual(0);
  const small = await findSmallTargets(page, MIN_TARGET);
  expect(small, `${label} : cibles ≥ ${MIN_TARGET} px`).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await useFreshIp(page);
});

test('Compte : relier Telegram de bout en bout, alertes, déliaison (5 largeurs, axe, captures)', async ({ page, context }) => {
  const { email, password } = await createVerifiedAccount(context, 'telegram');
  await loginViaApi(context, email, password);
  await page.goto('/compte#telegram');

  // Non relié.
  await expect(state(page, 'unlinked')).toBeVisible();
  await expect(card(page).getByRole('heading', { name: 'Telegram' })).toBeVisible();
  expect(await axe(page, 'rj-telegram-settings'), 'axe : non relié').toEqual([]);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await card(page).scrollIntoViewIfNeeded();
    await expectLayout(page, `non relié ${width}`);
    await card(page).screenshot({ path: join(SHOTS, `telegram-compte-non-relie-${width}.png`) });
  }

  // Connecter : deep link t.me à usage unique.
  await page.setViewportSize({ width: 390, height: 844 });
  await card(page).locator('[data-telegram-connect]').click();
  await expect(state(page, 'pending')).toBeVisible();
  const open = card(page).locator('[data-telegram-open]');
  const href = (await open.getAttribute('href')) ?? '';
  expect(href).toMatch(/^https:\/\/t\.me\/[A-Za-z0-9_]{5,32}\?start=link_[A-Za-z0-9_-]{32}$/);
  await expect(open).toHaveAttribute('target', '_blank');
  await expect(open).toHaveAttribute('rel', /noopener/);
  expect(await axe(page, 'rj-telegram-settings'), 'axe : lien ouvert').toEqual([]);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expectLayout(page, `lien ${width}`);
    await card(page).screenshot({ path: join(SHOTS, `telegram-compte-lien-${width}.png`) });
  }

  // Pas encore relié : « Vérifier la liaison » le dit.
  await page.setViewportSize({ width: 390, height: 844 });
  await card(page).locator('[data-telegram-check]').click();
  await expect(card(page).locator('[data-telegram-not-yet]')).toBeVisible();

  // Le bot reçoit `/start link_<code>` et consomme le code.
  const tg = telegramId();
  expect((await botRequest('PUT', `/accounts/${tg}`, { languageCode: 'fr' })).status).toBe(200);
  const code = new URL(href).searchParams.get('start')?.slice('link_'.length);
  const linked = await botRequest('POST', '/links', { code, telegramUserId: tg });
  expect(linked.status, JSON.stringify(linked.body)).toBe(200);
  await card(page).locator('[data-telegram-check]').click();
  await expect(state(page, 'linked')).toBeVisible();
  await expect(page.getByText('Telegram est relié. Les alertes de tes suivis y arrivent aussi.')).toBeVisible();
  const alerts = card(page).locator('[data-telegram-alerts] button[role="switch"]');
  await expect(alerts).toBeChecked();
  expect(await axe(page, 'rj-telegram-settings'), 'axe : relié').toEqual([]);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expectLayout(page, `relié ${width}`);
    await card(page).screenshot({ path: join(SHOTS, `telegram-compte-relie-${width}.png`) });
  }

  // Alertes coupées puis rétablies (PATCH telegram/link), état relu après rechargement.
  await page.setViewportSize({ width: 390, height: 844 });
  await alerts.click();
  await expect(alerts).not.toBeChecked();
  await page.reload();
  await expect(state(page, 'linked')).toBeVisible();
  await expect(card(page).locator('[data-telegram-alerts] button[role="switch"]')).not.toBeChecked();
  const watches = await botRequest('GET', `/accounts/${tg}/watches`);
  expect(watches.status).toBe(200);

  // Délier (feuille de confirmation) : le bot voit le compte non relié.
  await card(page).locator('[data-telegram-unlink]').click();
  await page.locator('[data-telegram-unlink-confirm]').click();
  await expect(state(page, 'unlinked')).toBeVisible();
  const after = await botRequest('GET', `/accounts/${tg}/watches`);
  expect(after.status).toBe(403);
  expect(after.body['code']).toBe('BOT_ACCOUNT_NOT_LINKED');
});

test('/_design/telegram : chaque état aux 5 largeurs, axe, sans défilement horizontal', async ({ page }) => {
  test.slow();
  for (const id of DEMO_STATES) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/_design/telegram?etat=${id}`);
    await expect(page.locator('rj-telegram-settings')).toBeVisible();
    expect(await axe(page, 'rj-telegram-settings'), `axe : ${id}`).toEqual([]);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      expect(await horizontalOverflow(page), `${id} ${width} : pas de défilement horizontal`).toBeLessThanOrEqual(0);
      await page.locator('rj-telegram-settings').screenshot({ path: join(SHOTS, `telegram-etat-${id}-${width}.png`) });
    }
  }
});
