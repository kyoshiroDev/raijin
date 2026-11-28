import { expect, request, type Page, type Request, type Route } from '@playwright/test';
import { randomMint } from './analysis';
import { APP_ORIGIN, createVerifiedAccount } from './auth';
import { startTrial, withPg } from './watch';

/**
 * Radar des nouveaux tokens (v1.1, docs/RADAR.md §9, §11). web-e2e n'a pas de tag Nx et n'importe aucune lib
 * (frontières de modules) : vocabulaire interdit, mention et textes copiés des contrats (`@raijin/shared-contracts`,
 * radar/radar.ts) et de `libs/web/feature-radar` (radar-view.ts). **À tenir synchronisés.**
 */
export const RADAR_FORBIDDEN_WORDS = [
  'opportunite',
  'top',
  'acheter',
  'achat',
  'pepite',
  'gem',
  'moon',
  'pump it',
  'x10',
  'x100',
  'gain',
  'rentable',
  'hot',
  'trending',
  'tendance',
  'meilleur',
] as const;

/** Copie de `normaliseForWordCheck` (minuscules, sans diacritiques). */
function normaliseForWordCheck(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

/** Copie de `findForbiddenRadarWords` : mots interdits trouvés (mots entiers). Liste vide = conforme. */
export function findForbiddenRadarWords(text: string): string[] {
  const normalised = normaliseForWordCheck(text);
  return RADAR_FORBIDDEN_WORDS.filter((word) =>
    new RegExp(`(^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(normalised),
  );
}

export const RADAR_DISCLAIMER = 'Liste informative des tokens récents, triée par date. Pas un conseil en investissement.';
export const RADAR_H1 = 'Radar des nouveaux tokens';
export const RADAR_TEASER_TITLE = 'Le radar fait partie de Raijin Pro';
export const RADAR_ERROR_TITLE = 'Raijin n’a pas pu charger le radar';

/** Écran radar seul (vue + en-tête), jamais la coque ni la landing (le guide de la landing cite « top 10 »). */
export const radarView = (page: Page) => page.locator('main rj-radar-view');

/**
 * Texte de l'écran radar, tel que lu à l'écran et par un lecteur d'écran : `innerText`, plus les `aria-label`,
 * `title` et `alt` de ses éléments (libellés des liens, des puces et des listes).
 */
export function radarScreenText(page: Page): Promise<string> {
  return radarView(page).evaluate((root) => {
    const parts = [(root as HTMLElement).innerText];
    for (const el of Array.from(root.querySelectorAll('[aria-label], [title], [alt]'))) {
      for (const name of ['aria-label', 'title', 'alt']) {
        const value = el.getAttribute(name);
        if (value) parts.push(value);
      }
    }
    return parts.join('\n');
  });
}

/** Aucun mot de `RADAR_FORBIDDEN_WORDS` dans l'écran radar. */
export async function expectNoForbiddenRadarWords(page: Page, label = 'écran radar'): Promise<void> {
  const text = await radarScreenText(page);
  expect(text.length, `${label} : texte lu`).toBeGreaterThan(50);
  expect(findForbiddenRadarWords(text), `${label} : vocabulaire interdit`).toEqual([]);
}

/** Écran radar ouvert : titre `h1` visible, polices chargées. */
export async function openRadar(page: Page, path = '/radar'): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: RADAR_H1 })).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/** Requêtes de liste (`GET /api/v1/radar`, hors `/radar/access`) émises par la page. */
export function recordRadarListRequests(page: Page): URL[] {
  const seen: URL[] = [];
  page.on('request', (req: Request) => {
    const url = new URL(req.url());
    if (url.pathname === '/api/v1/radar') seen.push(url);
  });
  return seen;
}

// ---------------------------------------------------------------------------------------------------------------
// Réponses simulées (`GET radar`), conformes à `radarListResponseSchema` (copie de libs/web/data-access radar-fixtures)
// ---------------------------------------------------------------------------------------------------------------

const CHECK_IDS = [
  'mint_authority',
  'freeze_authority',
  'liquidity',
  'holder_concentration',
  'sell_simulation',
  'metadata_mutable',
  'token_age',
  'creator_history',
  'rugcheck',
] as const;

type Verdict = 'safe' | 'warn' | 'danger';
type CheckId = (typeof CHECK_IDS)[number];

export interface MockCheck {
  id: CheckId;
  status: 'ok' | 'warn' | 'danger' | 'unverified';
  unverifiedReason: 'not_in_radar' | 'source_unavailable' | 'pending' | null;
  reasonCodes: string[];
}

function checks(overrides: Partial<Record<CheckId, Omit<MockCheck, 'id'>>> = {}): MockCheck[] {
  return CHECK_IDS.map((id): MockCheck => {
    const override = overrides[id];
    if (override) return { id, ...override };
    if (id === 'sell_simulation') return { id, status: 'unverified', unverifiedReason: 'not_in_radar', reasonCodes: [] };
    return { id, status: 'ok', unverifiedReason: null, reasonCodes: [] };
  });
}

const EXPLANATIONS: Readonly<Record<Verdict, string>> = {
  safe: 'Aucun signal d’alerte sur les contrôles du radar.',
  warn: 'Pool très récent : le recul manque pour juger.',
  danger: 'L’autorité de mint est encore active : de nouveaux tokens peuvent être créés.',
};

function assessment(verdict: Verdict, list: MockCheck[] = checks()) {
  return {
    status: 'assessed' as const,
    verdict,
    explanation: EXPLANATIONS[verdict],
    checks: list,
    checksEvaluated: list.filter((check) => check.status !== 'unverified').length,
    degraded: list.some((check) => check.unverifiedReason === 'source_unavailable'),
    engineVersion: '1.0.0',
    assessedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
  };
}

export interface MockItem {
  mint: string;
  name: string;
  verdict: Verdict | 'pending';
  discoveredAt: string;
  body: Record<string, unknown>;
}

/** Ligne du radar découverte il y a `minutesAgo` minutes. */
export function mockItem(index: number, verdict: Verdict | 'pending', minutesAgo: number, mint = randomMint()): MockItem {
  const discoveredAt = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const name = `Jeton simulé ${index + 1}`;
  const assessed =
    verdict === 'pending'
      ? { status: 'pending', reason: 'awaiting_checks' }
      : verdict === 'danger'
        ? assessment('danger', checks({ mint_authority: { status: 'danger', unverifiedReason: null, reasonCodes: ['MINT_AUTHORITY_ACTIVE'] } }))
        : verdict === 'warn' && index % 2 === 1
          ? assessment(
              'warn',
              checks({
                holder_concentration: { status: 'unverified', unverifiedReason: 'source_unavailable', reasonCodes: [] },
                rugcheck: { status: 'unverified', unverifiedReason: 'source_unavailable', reasonCodes: [] },
              }),
            )
          : assessment(verdict);
  return {
    mint,
    name,
    verdict,
    discoveredAt,
    body: {
      mint,
      token: { mint, name, symbol: `SIM${index + 1}`, decimals: 6, tokenProgram: 'spl-token', untrusted: true },
      discoveredAt,
      discoverySource: index % 3 === 2 ? 'dexscreener_takeover' : 'dexscreener_profile',
      pool: { dexId: index % 3 === 2 ? 'pumpfun' : 'pumpswap', url: `https://dexscreener.com/solana/${mint}`, createdAt: discoveredAt },
      assessment: assessed,
      sources: [
        { id: 'dexscreener', name: 'DexScreener', url: `https://dexscreener.com/solana/${mint}` },
        { id: 'rugcheck', name: 'RugCheck', url: `https://rugcheck.xyz/tokens/${mint}` },
      ],
    },
  };
}

/** Jeu de lignes triées par date décroissante (Sain, Prudence, Danger, En attente…). */
export function mockItems(count: number, offset = 0): MockItem[] {
  const verdicts: (Verdict | 'pending')[] = ['safe', 'warn', 'danger', 'pending'];
  return Array.from({ length: count }, (_, i) => mockItem(offset + i, verdicts[(offset + i) % verdicts.length] ?? 'warn', 3 + (offset + i) * 7));
}

export type MockMetaStatus = 'ok' | 'degraded' | 'paused';

export function mockMeta(status: MockMetaStatus = 'ok') {
  return {
    status,
    refreshedAt: new Date(Date.now() - 60_000).toISOString(),
    nextRefreshAt: status === 'paused' ? null : new Date(Date.now() + 4 * 60_000).toISOString(),
    windowHours: 24,
    refreshMinutes: 5,
    sources: [
      { id: 'dexscreener', state: 'ok' },
      { id: 'rugcheck', state: status === 'degraded' ? 'down' : 'ok' },
    ],
  };
}

export function mockPage(items: MockItem[], nextCursor: string | null = null, status: MockMetaStatus = 'ok') {
  return { items: items.map((item) => item.body), nextCursor, meta: mockMeta(status) };
}

/** Intercepte `GET /api/v1/radar` (jamais `/radar/access`, servi par l'API réelle) ; `handler` reçoit l'URL. */
export async function mockRadarList(page: Page, handler: (url: URL, route: Route) => Promise<void> | void): Promise<void> {
  await page.route(
    (url) => url.pathname === '/api/v1/radar',
    (route) => handler(new URL(route.request().url()), route),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Comptes et lignes réelles (API en mode fixtures : collecteur radar indisponible, lignes posées en base)
// ---------------------------------------------------------------------------------------------------------------

let sharedTrial: Promise<{ email: string; password: string }> | undefined;

/** Compte en essai Pro partagé par les tests d'un worker (écrans responsive, axe, états simulés). */
export function radarTrialAccount(): Promise<{ email: string; password: string }> {
  sharedTrial ??= (async () => {
    const api = await request.newContext({ baseURL: APP_ORIGIN, extraHTTPHeaders: { 'X-Forwarded-For': `10.252.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` } });
    try {
      const created = await createVerifiedAccount(api, 'ecran-radar');
      await startTrial(created.email);
      return created;
    } finally {
      await api.dispose();
    }
  })();
  return sharedTrial;
}

export interface SeededRadarRow {
  mint: string;
  name: string;
  verdict: Verdict | null;
}

/**
 * Pose des lignes `RadarEntry` comme le job `radar-check` (découvertes il y a 1, 2, 3… min, contrôlées, prochain
 * contrôle dans 6 h) : `GET radar` les sert telles quelles. À retirer par `deleteRadarRows`.
 */
export function seedRadarRows(prefix: string, verdicts: (Verdict | null)[]): Promise<SeededRadarRow[]> {
  return withPg(async (pg) => {
    const rows: SeededRadarRow[] = [];
    for (const [index, verdict] of verdicts.entries()) {
      const row = { mint: randomMint(), name: `${prefix} ${index + 1}`, verdict };
      await pg.query(
        `INSERT INTO "RadarEntry" ("mint", "discoveredAt", "discoverySource", "status", "pairAddress", "dexId", "poolCreatedAt", "liquidityUsd", "name", "symbol", "assessment", "engineVersion", "checkCount", "lastCheckedAt", "nextCheckAt", "updatedAt")
         VALUES ($1, now() - ($2 || ' seconds')::interval, 'dexscreener_profile', $3, $4, 'pumpswap', now() - interval '10 minutes', 18000, $5, $6, $7::jsonb, '1.0.0', 1, now(), now() + interval '6 hours', now())`,
        [row.mint, String(10 + index * 30), verdict ? 'CHECKED' : 'NEW', randomMint(), row.name, `E2E${index + 1}`, verdict ? JSON.stringify(assessment(verdict)) : null],
      );
      rows.push(row);
    }
    return rows;
  });
}

export function deleteRadarRows(rows: readonly SeededRadarRow[]): Promise<void> {
  return withPg(async (pg) => {
    await pg.query(`DELETE FROM "RadarEntry" WHERE "mint" = ANY($1)`, [rows.map((row) => row.mint)]);
  });
}

/** Essai Pro terminé, posé en base (accroche « essai terminé »). */
export function endTrial(email: string): Promise<void> {
  return withPg(async (pg) => {
    await pg.query(
      `UPDATE "User" SET "trialStatus" = 'ENDED', "trialStartedAt" = now() - interval '8 days', "trialEndsAt" = now() - interval '1 day' WHERE "email" = $1`,
      [email],
    );
  });
}

/** États de la page `/_design/radar?etat=<id>` (radar-demo.page.ts), sans API. */
export const RADAR_DEMO_STATES = [
  'liste',
  'chargement',
  'vide',
  'vide-filtre',
  'erreur',
  'degrade',
  'pause',
  'rafraichissement',
  'charger-plus',
  'fin',
  'visiteur',
  'gratuit',
  'email',
  'essai-termine',
] as const;
