import { RADAR_NOT_EVALUATED_CHECK_IDS, findForbiddenRadarWords, radarItemSchema, type RadarItem } from '@raijin/shared-contracts';
import { createRiskEngine, explainVerdict } from '@raijin/shared-risk-engine';
import { resolveSolanaDataConfig } from '../config';
import type { DexScreenerClient } from '../clients/dexscreener';
import type { RugCheckClient } from '../clients/rugcheck';
import type { Clock, LogFields, SolanaLogger } from '../core/ports';
import { SolanaDataService, type SolanaDataOptions } from '../solana-data.service';
import { createFixtureFetch, loadAllFixtures, type FixtureFetch } from '../testing/fixture-fetch';
import { buildRadarItem, evaluateRadar, toRadarAssessment } from './radar-assessment';
import { RadarFactsCollector, type RadarCheckResult } from './radar-collector';
import { MemoryRadarRateLimiter } from './rate-limiter';

/*
 * Fixtures enregistrées le 26/11/2026 (scripts/record-radar-fixtures.mjs) : DexScreener (profils,
 * reprises, `tokens/v1`) et RugCheck (rapports). Aucun appel réseau : tout est rejoué.
 */
const NOW = Date.parse('2026-11-26T06:00:00.000Z');
const clock: Clock = { now: () => NOW };

const M = {
  launchlab: 'ECo9r1kL57zB2XHuoew5dGE3GjMhVND48cAtvSpGBpgs',
  noReport: 'DMXm1gSmAZn1RV4fGXGG8Y1cXfKWXMDYaiKF4B6Cpump',
  pumpswap: '3EoToNPW4mifRCZrNFkk7pLe86vmeBqdqbW1TLPoqst5',
  curve1: '7VQWUya2Rb8dSVqq6eRn3qLQ9WFyaxnYqgamuyrspump',
  curve2: 'EqcppeYRZeAL4GUMMwQgi4WBikvjw3iZfjgkzeEApump',
  takeover: 'AUaCHxCoJoPS3815hndnh5AG4Veu9pzX5S1kcTcUpump',
} as const;
/** Ordre du lot `tokens/v1` enregistré. */
const MINTS = [M.launchlab, M.noReport, M.pumpswap, M.curve1, M.curve2, M.takeover];

const fast = { ratePerSecond: 1_000, maxQueue: 200 };
const testConfig = {
  maxAttempts: 1,
  backoffBaseMs: 0,
  breakerThreshold: 1_000,
  limits: { helius_rpc: fast, helius_das: fast, solana_rpc: fast, dexscreener: fast, geckoterminal: fast, jupiter: fast, rugcheck: fast },
};
const KEY = 'radar-test-helius-key-SECRET';

class CapturingLogger implements SolanaLogger {
  readonly lines: string[] = [];
  debug(event: string, fields: LogFields): void {
    this.lines.push(JSON.stringify({ event, ...fields }));
  }
  warn(event: string, fields: LogFields): void {
    this.lines.push(JSON.stringify({ event, ...fields }));
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(options: Partial<SolanaDataOptions> & { overrides?: Parameters<typeof createFixtureFetch>[2] } = {}) {
  const config = resolveSolanaDataConfig(testConfig);
  const fixtureFetch: FixtureFetch = createFixtureFetch(loadAllFixtures(), config, options.overrides);
  const logger = new CapturingLogger();
  // Clé Helius configurée exprès : le radar ne doit **jamais** l'utiliser.
  const svc = new SolanaDataService({ config: testConfig, fetch: fixtureFetch.fetch, clock, logger, heliusApiKey: KEY, random: () => 0, ...options });
  return { svc, fixtureFetch, logger };
}

function byMint(results: readonly RadarCheckResult[]): Record<string, RadarCheckResult> {
  return Object.fromEntries(results.map((result) => [result.mint, result]));
}

function checkOf(result: RadarCheckResult, id: string) {
  if (result.assessment.status !== 'assessed') throw new Error('pas de verdict');
  return result.assessment.checks.find((check) => check.id === id);
}

describe('RadarFactsCollector — découverte', () => {
  it('garde les mints Solana valides des profils puis des reprises, sans tri ni doublon', async () => {
    const { svc, fixtureFetch } = setup();
    const discovery = await svc.radar.discover();
    expect(discovery.calls).toEqual({
      dexscreener_profile: { outcome: 'ok', errorKind: null },
      dexscreener_takeover: { outcome: 'ok', errorKind: null },
    });
    // 30 profils dont 28 Solana (robinhood et elysium exclus) + 11 reprises.
    expect(discovery.candidates).toHaveLength(39);
    expect(discovery.candidates[0]).toEqual({ mint: M.launchlab, source: 'dexscreener_profile' });
    expect(discovery.candidates[28]).toEqual({ mint: M.takeover, source: 'dexscreener_takeover' });
    expect(new Set(discovery.candidates.map((c) => c.mint)).size).toBe(39);
    expect(discovery.candidates.some((c) => c.mint.startsWith('0x'))).toBe(false);
    // Jamais les boosts ni les publicités.
    expect(fixtureFetch.calls.map((call) => call.route)).toEqual(['/token-profiles/latest/v1', '/community-takeovers/latest/v1']);
    expect(fixtureFetch.urls.some((url) => /boost|ads/.test(url))).toBe(false);
  });

  it('réponses hostiles : seuls chainId et tokenAddress sont lus, le reste est ignoré', async () => {
    const hostile = [
      { chainId: 'solana', tokenAddress: '<script>alert(1)</script>', icon: 'javascript:alert(1)' },
      { chainId: 'solana', tokenAddress: 'x'.repeat(100) },
      { chainId: 'ethereum', tokenAddress: M.pumpswap },
      'pas un objet',
      null,
      { chainId: 'solana', tokenAddress: M.curve1, description: '<img src=x onerror=alert(1)>', links: [{ url: 'http://evil.test' }] },
      { chainId: 'solana', tokenAddress: M.curve1 },
      { chainId: 'solana', tokenAddress: M.takeover },
    ];
    const { svc } = setup({
      overrides: (url) => {
        if (url.endsWith('/token-profiles/latest/v1')) return json(hostile);
        if (url.endsWith('/community-takeovers/latest/v1')) return json([{ chainId: 'solana', tokenAddress: M.takeover, claimDate: 'demain' }]);
        return undefined;
      },
    });
    const discovery = await svc.radar.discover();
    expect(discovery.candidates).toEqual([
      { mint: M.curve1, source: 'dexscreener_profile' },
      { mint: M.takeover, source: 'dexscreener_profile' },
    ]);
    expect(JSON.stringify(discovery)).not.toMatch(/script|onerror|evil|javascript/);
  });

  it.each([
    ['HTTP 500', () => json({}, 500), 'http_error'],
    ['corps non tableau', () => json({ data: [] }), 'invalid_response'],
    ['tableau de plus de 200 éléments', () => json(Array.from({ length: 201 }, () => ({}))), 'invalid_response'],
  ])('profils en échec (%s) : reprises quand même lues', async (_name, response, kind) => {
    const { svc, logger } = setup({ overrides: (url) => (url.endsWith('/token-profiles/latest/v1') ? response() : undefined) });
    const discovery = await svc.radar.discover();
    expect(discovery.calls.dexscreener_profile).toEqual({ outcome: 'error', errorKind: kind });
    expect(discovery.calls.dexscreener_takeover.outcome).toBe('ok');
    expect(discovery.candidates).toHaveLength(11);
    expect(logger.lines.some((line) => line.includes('radar_discovery_failed'))).toBe(true);
  });

  it('plafond DexScreener du radar atteint : aucun appel, découverte différée', async () => {
    const { svc, fixtureFetch } = setup({ radarRateLimiter: new MemoryRadarRateLimiter({ dexscreener: 1, rugcheck: 6 }, clock) });
    const discovery = await svc.radar.discover();
    expect(discovery.calls.dexscreener_takeover).toEqual({ outcome: 'deferred', errorKind: null });
    expect(fixtureFetch.calls).toHaveLength(1);
  });
});

describe('RadarFactsCollector — contrôles (fixtures enregistrées)', () => {
  let results: Record<string, RadarCheckResult>;
  let fixtureFetch: FixtureFetch;

  beforeAll(async () => {
    const ctx = setup();
    fixtureFetch = ctx.fixtureFetch;
    results = byMint(await ctx.svc.radar.check([...MINTS, M.curve1, 'pas-une-adresse']));
  });

  it('0 appel Helius ou RPC : seulement DexScreener tokens/v1 (1 lot) et RugCheck (1 par mint)', () => {
    const sources = new Set(fixtureFetch.calls.map((call) => call.source));
    expect([...sources].sort()).toEqual(['dexscreener', 'rugcheck']);
    expect(fixtureFetch.calls.filter((call) => call.source === 'dexscreener')).toHaveLength(1);
    expect(fixtureFetch.calls.filter((call) => call.source === 'rugcheck')).toHaveLength(6);
    expect(fixtureFetch.urls.some((url) => /helius|mainnet-beta|api-key/i.test(url))).toBe(false);
    expect(Object.keys(results)).toEqual(MINTS);
  });

  it('courbe pump.fun : liquidité sans USD (normal), LP 100 %, Prudence par l’âge du pool (POOL_VERY_NEW)', () => {
    const result = results[M.curve1] as RadarCheckResult;
    expect(result.status).toBe('checked');
    expect(result.pool).toEqual({
      dexId: 'pumpfun',
      url: 'https://dexscreener.com/solana/4UpaRmJyr6B3afu6Eu1qwxWmottK8ZB6dKvAvf7w6tRS',
      createdAt: '2026-11-26T05:12:55.000Z',
      liquidityUsd: null,
    });
    expect(result.token).toMatchObject({ name: 'Trump Coin', symbol: 'TRUMP', decimals: 6, tokenProgram: 'token-2022', untrusted: true });
    expect(result.facts?.liquidity).toEqual({ usd: null, samples: [], lpBurnedOrLockedPct: 100, lpRemoved: null });
    expect(result.facts?.mintAccount).toEqual({
      mintAuthorityActive: false,
      freezeAuthorityActive: false,
      tokenProgram: 'token-2022',
      extensions: { transferFeeBps: null, permanentDelegate: false, transferHook: false, nonTransferable: false },
    });
    expect(result.facts?.sellSimulation).toBeNull();
    expect(result.facts?.age).toEqual({ tokenCreatedAt: null, poolCreatedAt: '2026-11-26T05:12:55.000Z' });
    expect(result.assessment).toMatchObject({ status: 'assessed', verdict: 'warn', checksEvaluated: 8, degraded: false });
    expect(checkOf(result, 'token_age')).toEqual({ id: 'token_age', status: 'warn', unverifiedReason: null, reasonCodes: ['POOL_VERY_NEW'] });
    expect(checkOf(result, 'sell_simulation')).toEqual({ id: 'sell_simulation', status: 'unverified', unverifiedReason: 'not_in_radar', reasonCodes: [] });
  });

  it('pool PumpSwap : liquidité DexScreener faible et pool récent → Prudence, holders hors coffre du pool', () => {
    const result = results[M.pumpswap] as RadarCheckResult;
    expect(result.pool?.liquidityUsd).toBe(7760.79);
    expect(result.pairAddress).toBe('CDNJWZV4tyc9WzzrmTAeXkt5xBozknoRPVcxh5SMT8RH');
    expect(result.assessment).toMatchObject({ status: 'assessed', verdict: 'warn' });
    expect(checkOf(result, 'liquidity')?.reasonCodes).toEqual(['LIQUIDITY_LOW']);
    // Le coffre du pool (28 %) est exclu : il ne reste que des holders sous 5 %.
    expect(result.facts?.holders?.maxSingleHolderPct).toBeLessThan(5);
    expect(result.facts?.holders?.excludedAccounts).toBe(1);
  });

  it('token absent de tokens/v1 : liquidité et âge inconnus, jamais « liquidité retirée »', () => {
    const result = results[M.launchlab] as RadarCheckResult;
    expect(result.calls.dexscreener.outcome).toBe('ok');
    expect(result.pool).toBeNull();
    expect(result.pairAddress).toBeNull();
    expect(result.facts?.liquidity?.lpRemoved).toBeNull();
    expect(result.facts?.liquidity?.samples).toEqual([]);
    expect(result.facts?.age).toBeNull();
    expect(result.token.name).toBe('Paragon');
    expect(result.assessment.status === 'assessed' && result.assessment.verdict).not.toBe('danger');
    expect(checkOf(result, 'token_age')).toMatchObject({ status: 'unverified', unverifiedReason: 'source_unavailable' });
    expect(result.assessment).toMatchObject({ degraded: true, checksEvaluated: 7 });
  });

  it('reprise communautaire sans date de paire : âge « non vérifié », jamais deviné', () => {
    const result = results[M.takeover] as RadarCheckResult;
    expect(result.pool?.createdAt).toBeNull();
    expect(result.facts?.age).toEqual({ tokenCreatedAt: null, poolCreatedAt: null });
    expect(checkOf(result, 'token_age')).toMatchObject({ status: 'unverified', unverifiedReason: 'source_unavailable', reasonCodes: ['DATA_UNAVAILABLE'] });
    expect(result.facts?.mintAccount?.tokenProgram).toBe('spl-token');
  });

  it('RugCheck « unable to generate report » (400) : pas de verdict (D1), motif source indisponible', () => {
    const result = results[M.noReport] as RadarCheckResult;
    expect(result.calls.rugcheck).toEqual({ outcome: 'not_found', errorKind: null });
    expect(result.status).toBe('checked');
    expect(result.facts?.mintAccount).toBeNull();
    expect(result.facts?.rugcheck).toBeNull();
    expect(result.assessment).toEqual({ status: 'pending', reason: 'source_unavailable' });
    expect(result.token.name).toBe('Elonmas');
  });

  it('verdict identique au moteur pour les mêmes faits (déterminisme, moteur inchangé)', () => {
    const engine = createRiskEngine({ notEvaluated: RADAR_NOT_EVALUATED_CHECK_IDS });
    for (const result of Object.values(results)) {
      if (result.facts === null) continue;
      expect(toRadarAssessment(result.facts)).toEqual(result.assessment);
      if (result.assessment.status !== 'assessed') continue;
      const reference = engine(result.facts);
      expect(evaluateRadar(result.facts)).toEqual(reference);
      expect(result.assessment.verdict).toBe(reference.verdict);
      expect(result.assessment.explanation).toBe(explainVerdict(reference, { notEvaluated: RADAR_NOT_EVALUATED_CHECK_IDS }));
    }
  });

  it('lignes conformes au contrat, liens reconstruits, aucun mot interdit dans les textes Raijin', () => {
    const items: RadarItem[] = Object.values(results).map((result) =>
      buildRadarItem({
        mint: result.mint,
        token: result.token,
        discoveredAt: new Date(NOW).toISOString(),
        discoverySource: result.mint === M.takeover ? 'dexscreener_takeover' : 'dexscreener_profile',
        pool: result.pool,
        assessment: result.assessment,
      }),
    );
    for (const item of items) {
      expect(radarItemSchema.safeParse(item).success).toBe(true);
      expect(item.sources).toEqual([
        { id: 'dexscreener', name: 'DexScreener', url: `https://dexscreener.com/solana/${item.mint}` },
        { id: 'rugcheck', name: 'RugCheck', url: `https://rugcheck.xyz/tokens/${item.mint}` },
      ]);
      if (item.assessment.status === 'assessed') expect(findForbiddenRadarWords(item.assessment.explanation)).toEqual([]);
      // Aucun prix, volume ni variation dans une ligne.
      expect(JSON.stringify(item)).not.toMatch(/price|volume|marketCap|fdv|change/i);
    }
  });
});

describe('RadarFactsCollector — débit, dégradé et textes hostiles', () => {
  it('plafond RugCheck du radar : au-delà, contrôles différés (pending: budget) sans appel', async () => {
    const { svc, fixtureFetch } = setup({ radarRateLimiter: new MemoryRadarRateLimiter({ dexscreener: 30, rugcheck: 2 }, clock) });
    const results = await svc.radar.check(MINTS);
    expect(results.map((result) => result.status)).toEqual(['checked', 'checked', 'deferred', 'deferred', 'deferred', 'deferred']);
    const deferred = results[2] as RadarCheckResult;
    expect(deferred.facts).toBeNull();
    expect(deferred.assessment).toEqual({ status: 'pending', reason: 'budget' });
    expect(deferred.calls.rugcheck).toEqual({ outcome: 'deferred', errorKind: null });
    expect(deferred.pool?.dexId).toBe('pumpswap');
    expect(fixtureFetch.calls.filter((call) => call.source === 'rugcheck')).toHaveLength(2);
  });

  it('file RugCheck des analyses occupée : le radar cède la place', async () => {
    const getReport = jest.fn();
    const collector = new RadarFactsCollector({
      dexscreener: { getTokensPairs: jest.fn().mockResolvedValue([]) } as unknown as DexScreenerClient,
      rugcheck: { getReport } as unknown as RugCheckClient,
      limiter: new MemoryRadarRateLimiter(undefined, clock),
      config: resolveSolanaDataConfig(),
      clock,
      rugcheckBusy: () => true,
    });
    const [result] = await collector.check([M.curve1]);
    expect(result?.status).toBe('deferred');
    expect(result?.calls.dexscreener.outcome).toBe('ok');
    expect(getReport).not.toHaveBeenCalled();
  });

  it('429 RugCheck : les mints suivants sont différés (pas de rafale), le premier sans verdict', async () => {
    const { svc, fixtureFetch } = setup({
      overrides: (url) => (url.includes('rugcheck') ? new Response('{}', { status: 429, headers: { 'retry-after': '1' } }) : undefined),
    });
    const results = await svc.radar.check(MINTS);
    expect(results[0]?.calls.rugcheck).toEqual({ outcome: 'error', errorKind: 'rate_limited' });
    expect(results[0]?.assessment).toEqual({ status: 'pending', reason: 'source_unavailable' });
    expect(results.slice(1).every((result) => result.status === 'deferred')).toBe(true);
    expect(fixtureFetch.calls.filter((call) => call.source === 'rugcheck')).toHaveLength(1);
  });

  it('RugCheck en panne (500) : chaque mint sans verdict, aucune exception', async () => {
    const { svc, logger } = setup({ overrides: (url) => (url.includes('rugcheck') ? json({ error: 'x' }, 500) : undefined) });
    const results = await svc.radar.check([M.curve1, M.curve2]);
    expect(results.map((result) => result.assessment)).toEqual([
      { status: 'pending', reason: 'source_unavailable' },
      { status: 'pending', reason: 'source_unavailable' },
    ]);
    expect(results[0]?.calls.rugcheck).toEqual({ outcome: 'error', errorKind: 'http_error' });
    expect(logger.lines.some((line) => line.includes('radar_rugcheck_failed'))).toBe(true);
    expect(logger.lines.join('\n')).not.toContain(KEY);
  });

  it('RugCheck inconnu (404) : not_found', async () => {
    const { svc } = setup({ overrides: (url) => (url.includes('rugcheck') ? json({ error: 'not found' }, 404) : undefined) });
    const [result] = await svc.radar.check([M.curve1]);
    expect(result?.calls.rugcheck).toEqual({ outcome: 'not_found', errorKind: null });
  });

  it('DexScreener en panne : liquidité d’après RugCheck seul, âge et paire non vérifiés (dégradé)', async () => {
    const { svc } = setup({ overrides: (url) => (url.includes('/tokens/v1/') ? json({}, 503) : undefined) });
    const [result] = await svc.radar.check([M.pumpswap]);
    expect(result?.calls.dexscreener).toEqual({ outcome: 'error', errorKind: 'http_error' });
    expect(result?.pool).toBeNull();
    expect(result?.facts?.age).toBeNull();
    expect(result?.facts?.liquidity).toEqual({ usd: null, samples: [], lpBurnedOrLockedPct: 100, lpRemoved: null });
    expect(result?.token.symbol).toBe('BLOCK0');
    expect(result?.assessment).toMatchObject({ status: 'assessed', degraded: true });
  });

  it('plafond DexScreener atteint au contrôle : paires différées, RugCheck quand même interrogé', async () => {
    const { svc } = setup({ radarRateLimiter: new MemoryRadarRateLimiter({ dexscreener: 0, rugcheck: 6 }, clock) });
    const [result] = await svc.radar.check([M.curve1]);
    expect(result?.calls.dexscreener).toEqual({ outcome: 'deferred', errorKind: null });
    expect(result?.calls.rugcheck.outcome).toBe('ok');
    expect(result?.pool).toBeNull();
  });

  it('textes et valeurs hostiles de DexScreener nettoyés ; dates et liquidités absurdes ignorées', async () => {
    const pair = {
      chainId: 'solana',
      dexId: '<b>pump</b>\u202Efun'.padEnd(60, 'x'),
      pairAddress: '4UpaRmJyr6B3afu6Eu1qwxWmottK8ZB6dKvAvf7w6tRS',
      baseToken: { address: M.curve1, name: 'Trump\u200B <script>alert(1)</script>\u0000'.padEnd(500, 'y'), symbol: '\u202EPMURT\u202C' },
      quoteToken: { address: 'So11111111111111111111111111111111111111112', name: 'Wrapped SOL', symbol: 'SOL' },
      liquidity: { usd: -5 },
      pairCreatedAt: NOW + 10 * 86_400_000,
      url: 'javascript:alert(1)',
    };
    const { svc } = setup({ overrides: (url) => (url.includes('/tokens/v1/') ? json([pair]) : undefined) });
    const [result] = await svc.radar.check([M.curve1]);
    expect(result?.pool?.liquidityUsd).toBeNull();
    expect(result?.pool?.createdAt).toBeNull();
    expect(result?.pool?.url).toBe('https://dexscreener.com/solana/4UpaRmJyr6B3afu6Eu1qwxWmottK8ZB6dKvAvf7w6tRS');
    expect(Array.from(result?.pool?.dexId ?? '').length).toBeLessThanOrEqual(32);
    expect(result?.pool?.dexId).not.toMatch(/\u202E/);
    expect(Array.from(result?.token.name ?? '').length).toBeLessThanOrEqual(64);
    expect(result?.token.name).not.toContain('\u200B');
    expect(result?.token.name).not.toContain('\u0000');
    expect(result?.token.symbol).toBe('PMURT');
    expect(JSON.stringify(result)).not.toContain('javascript:');
  });

  it('entrée vide ou invalide : aucun appel', async () => {
    const { svc, fixtureFetch } = setup();
    expect(await svc.radar.check([])).toEqual([]);
    expect(await svc.radar.check(['<script>', ''])).toEqual([]);
    expect(fixtureFetch.calls).toHaveLength(0);
  });

  it('erreur inattendue d’un client (hors UpstreamError) : traitée comme une panne réseau', async () => {
    const boom = () => Promise.reject(new Error('boom https://secret.test'));
    const collector = new RadarFactsCollector({
      dexscreener: { getTokensPairs: boom, getLatestProfiles: boom, getLatestTakeovers: boom } as unknown as DexScreenerClient,
      rugcheck: { getReport: boom } as unknown as RugCheckClient,
      limiter: new MemoryRadarRateLimiter(undefined, clock),
      config: resolveSolanaDataConfig(),
      clock,
    });
    const [result] = await collector.check([M.curve1]);
    expect(result?.calls).toEqual({
      dexscreener: { outcome: 'error', errorKind: 'network' },
      rugcheck: { outcome: 'error', errorKind: 'network' },
    });
    expect(result?.assessment).toEqual({ status: 'pending', reason: 'source_unavailable' });
    const discovery = await collector.discover();
    expect(discovery.candidates).toEqual([]);
    expect(discovery.calls.dexscreener_profile).toEqual({ outcome: 'error', errorKind: 'network' });
  });
});
