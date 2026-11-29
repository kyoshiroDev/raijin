import { BreakerAwareRadarRateLimiter, MemoryKeyValueStore, RadarBreaker } from '@raijin/api-analysis';
import { MemoryRadarRateLimiter, SolanaDataService, type RadarCheckResult, type RadarDiscovery } from '@raijin/api-solana';
import { createFixtureFetch, loadAllFixtures } from '@raijin/api-solana/testing';
import { radarAssessmentSchema } from '@raijin/shared-contracts';
import { fakeAssessedAssessment } from '../../testing/fake-radar-collector';
import { sanitizeCheck } from '../jobs/radar-schedule';
import { SolanaRadarCollector, toPortResult, type RadarFactsSource } from './solana-radar-collector';

const NOW = Date.parse('2026-11-26T06:00:00.000Z');
const clock = { now: () => NOW };
/** Mints des fixtures enregistrées (`libs/api/solana/src/fixtures`, radar). */
const MINTS = ['ECo9r1kL57zB2XHuoew5dGE3GjMhVND48cAtvSpGBpgs', '3EoToNPW4mifRCZrNFkk7pLe86vmeBqdqbW1TLPoqst5', '7VQWUya2Rb8dSVqq6eRn3qLQ9WFyaxnYqgamuyrspump'];
const MINT = MINTS[0] as string;
const fast = { ratePerSecond: 1_000, maxQueue: 200 };
const solanaConfig = {
  maxAttempts: 1,
  backoffBaseMs: 0,
  breakerThreshold: 1_000,
  limits: { helius_rpc: fast, helius_das: fast, solana_rpc: fast, dexscreener: fast, geckoterminal: fast, jupiter: fast, rugcheck: fast },
};

function radarStack(fetch: (input: string, init?: RequestInit) => Promise<Response>) {
  const store = new MemoryKeyValueStore(() => NOW);
  const breaker = new RadarBreaker(store, () => NOW);
  const limiter = new BreakerAwareRadarRateLimiter(new MemoryRadarRateLimiter(undefined, clock), breaker);
  // Clé Helius factice configurée exprès : le radar ne doit jamais l'utiliser.
  const solana = new SolanaDataService({ config: solanaConfig, fetch, clock, heliusApiKey: 'fausse-cle-helius', random: () => 0, radarRateLimiter: limiter });
  return { breaker, collector: new SolanaRadarCollector(solana.radar, breaker) };
}

class ScriptedSource implements RadarFactsSource {
  discovery: RadarDiscovery = { candidates: [], calls: { dexscreener_profile: { outcome: 'ok', errorKind: null }, dexscreener_takeover: { outcome: 'ok', errorKind: null } } };
  results: RadarCheckResult[] = [];
  async discover(): Promise<RadarDiscovery> {
    return this.discovery;
  }
  async check(): Promise<RadarCheckResult[]> {
    return this.results;
  }
}

function solanaResult(mint: string, overrides: Partial<RadarCheckResult> = {}): RadarCheckResult {
  return {
    mint,
    status: 'checked',
    token: { mint, name: 'Jeton', symbol: 'JT', decimals: 6, tokenProgram: null, untrusted: true },
    pool: { dexId: 'pumpswap', url: null, createdAt: '2026-11-26T05:00:00.000Z', liquidityUsd: 1_000 },
    pairAddress: MINTS[1] as string,
    facts: null,
    assessment: fakeAssessedAssessment('warn'),
    calls: { dexscreener: { outcome: 'ok', errorKind: null }, rugcheck: { outcome: 'ok', errorKind: null } },
    ...overrides,
  };
}

describe('SolanaRadarCollector (adaptateur du port sur api-solana)', () => {
  it('fixtures enregistrées : découverte et contrôles DexScreener + RugCheck seulement, résultats conformes au port', async () => {
    const fixtures = createFixtureFetch(loadAllFixtures(), undefined);
    const { collector } = radarStack(fixtures.fetch);
    const discovery = await collector.discover();
    expect(discovery.failures).toEqual([]);
    expect(discovery.candidates.length).toBeGreaterThan(0);
    const batch = await collector.check(MINTS);
    expect(batch.results.map((result) => result.mint)).toEqual(MINTS);
    for (const result of batch.results) {
      expect(radarAssessmentSchema.safeParse(result.assessment).success).toBe(true);
      expect(sanitizeCheck(result)).not.toBeNull();
      if (result.pool?.createdAt) expect(result.pool.createdAt).toBeInstanceOf(Date);
    }
    // Aucun crédit Helius ni RPC (docs/RADAR.md §8.1).
    expect(fixtures.urls.every((url) => /dexscreener|rugcheck/.test(url))).toBe(true);
    expect(fixtures.urls.some((url) => url.includes('fausse-cle-helius'))).toBe(false);
  });

  it('429 de DexScreener : échec RATE_LIMITED, source en pause ; passe suivante sans aucun appel (BREAKER_OPEN)', async () => {
    const urls: string[] = [];
    const fetch = async (input: string) => (urls.push(input), new Response('{}', { status: 429, headers: { 'content-type': 'application/json' } }));
    const { collector, breaker } = radarStack(fetch);
    const first = await collector.discover();
    expect(first.candidates).toEqual([]);
    expect(first.failures).toEqual([{ source: 'dexscreener', code: 'RATE_LIMITED' }]);
    expect(await breaker.state('dexscreener')).toBe('down');
    const calls = urls.length;
    const second = await collector.discover();
    expect(urls.length).toBe(calls);
    expect(second.failures).toEqual([{ source: 'dexscreener', code: 'BREAKER_OPEN' }]);
  });

  it('RugCheck en panne répétée : coupe-circuit ouvert après 3 échecs, mints suivants différés (aucun contrôle consommé)', async () => {
    const fixtures = createFixtureFetch(loadAllFixtures(), undefined);
    const fetch = async (input: string, init?: RequestInit) =>
      input.includes('rugcheck') ? new Response('oops', { status: 500 }) : fixtures.fetch(input, init);
    const { collector, breaker } = radarStack(fetch);
    const batch = await collector.check(MINTS);
    expect(batch.failures).toContainEqual({ source: 'rugcheck', code: 'UPSTREAM_HTTP_ERROR' });
    expect(await breaker.state('rugcheck')).toBe('down');
    const again = await collector.check(MINTS);
    expect(again.results.every((result) => result.deferred === true)).toBe(true);
    expect(again.failures).toContainEqual({ source: 'rugcheck', code: 'BREAKER_OPEN' });
  });

  it('traduction des issues : erreurs codées et dédoublonnées, appel différé (plafond) → DEFERRED, résultat différé marqué', async () => {
    const source = new ScriptedSource();
    const breaker = new RadarBreaker(new MemoryKeyValueStore());
    const collector = new SolanaRadarCollector(source, breaker);
    source.discovery = {
      candidates: [{ mint: MINT, source: 'dexscreener_profile' }],
      calls: { dexscreener_profile: { outcome: 'error', errorKind: 'timeout' }, dexscreener_takeover: { outcome: 'deferred', errorKind: null } },
    };
    expect(await collector.discover()).toEqual({
      candidates: [{ mint: MINT, source: 'dexscreener_profile' }],
      failures: [
        { source: 'dexscreener', code: 'UPSTREAM_TIMEOUT' },
        { source: 'dexscreener', code: 'DEFERRED' },
      ],
    });
    const dex = { outcome: 'error' as const, errorKind: 'invalid_response' as const };
    source.results = [
      solanaResult(MINTS[0] as string, { calls: { dexscreener: dex, rugcheck: { outcome: 'error', errorKind: 'timeout' } } }),
      solanaResult(MINTS[1] as string, { calls: { dexscreener: dex, rugcheck: { outcome: 'error', errorKind: 'timeout' } } }),
      solanaResult(MINTS[2] as string, { status: 'deferred', facts: null, assessment: { status: 'pending', reason: 'budget' }, calls: { dexscreener: dex, rugcheck: { outcome: 'deferred', errorKind: null } } }),
    ];
    const batch = await collector.check(MINTS);
    expect(batch.failures).toEqual([
      { source: 'dexscreener', code: 'UPSTREAM_INVALID_RESPONSE' },
      { source: 'rugcheck', code: 'UPSTREAM_TIMEOUT' },
      { source: 'rugcheck', code: 'DEFERRED' },
    ]);
    expect(batch.results.map((result) => result.deferred === true)).toEqual([false, false, true]);
    // DexScreener : un seul appel (lot) compté ; RugCheck : deux échecs.
    expect(await breaker.state('dexscreener')).toBe('degraded');
    expect(await breaker.isOpen('rugcheck')).toBe(false);
    expect(await collector.check([])).toEqual({ results: [], failures: [] });
  });

  it('toPortResult : dates en Date, identité réduite, version du moteur seulement avec un verdict', () => {
    const assessed = toPortResult(solanaResult(MINT));
    expect(assessed).toMatchObject({
      mint: MINT,
      pool: { pairAddress: MINTS[1], dexId: 'pumpswap', createdAt: new Date('2026-11-26T05:00:00.000Z'), liquidityUsd: 1_000 },
      token: { name: 'Jeton', symbol: 'JT' },
      engineVersion: expect.any(String),
    });
    expect(assessed.deferred).toBeUndefined();
    const pending = toPortResult(solanaResult(MINT, { pool: null, pairAddress: null, assessment: { status: 'pending', reason: 'source_unavailable' } }));
    expect(pending.pool).toBeNull();
    expect(pending.engineVersion).toBeNull();
  });
});
