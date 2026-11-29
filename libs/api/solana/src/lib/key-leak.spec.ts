import type { LogFields, SolanaLogger } from './core/ports';
import { SolanaDataService } from './solana-data.service';
import { headersFor, type RestTransport } from './clients/rest';
import { RugCheckClient } from './clients/rugcheck';
import { SILENT_LOGGER, type FetchLike } from './core/ports';
import { UpstreamGate } from './core/upstream-gate';
import { createFixtureFetch, loadAllFixtures } from './testing/fixture-fetch';

const KEY = 'leak-check-KEY-9f8e7d6c5b4a';
const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

/** Test anti-fuite (ARCHITECTURE.md §9.3) : la clé Helius n'apparaît ni dans les journaux, ni dans les résultats, ni dans les erreurs. */
describe('anti-fuite de la clé Helius', () => {
  it('erreurs réseau contenant l’URL : clé absente des journaux, du résultat et des statuts', async () => {
    const lines: string[] = [];
    const logger: SolanaLogger = {
      debug: (event: string, fields: LogFields) => lines.push(JSON.stringify({ event, fields })),
      warn: (event: string, fields: LogFields) => lines.push(JSON.stringify({ event, fields })),
    };
    // Helius injoignable (erreur undici simulée avec l'URL complète), autres sources rejouées.
    const fixtureFetch = createFixtureFetch(loadAllFixtures(), undefined, (url) => {
      if (url.includes('helius')) throw new TypeError(`fetch failed: ${url}`);
      return undefined;
    });
    const service = new SolanaDataService({
      heliusApiKey: KEY,
      logger,
      fetch: fixtureFetch.fetch,
      config: { maxAttempts: 1, signaturePageLimit: 100, maxSignaturePages: 1 },
    });
    const result = await service.collectFacts(MINT);

    expect(fixtureFetch.urls.some((url) => url.includes(KEY))).toBe(true);
    const everything = [JSON.stringify(result), ...lines, JSON.stringify(service.breakerStates()), JSON.stringify(service.config)].join('\n');
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain('api-key');
    expect(lines.length).toBeGreaterThan(0);
    expect(JSON.stringify(service)).not.toContain('api-key=');
  });

  it('erreur remontée à l’appelant : ni clé, ni URL, ni cause', async () => {
    const service = new SolanaDataService({
      heliusApiKey: KEY,
      fetch: async (url) => {
        throw new TypeError(`fetch failed: ${url}`);
      },
      config: { maxAttempts: 1 },
    });
    const error = (await service.collectFacts(MINT).catch((e: unknown) => e)) as Error;
    expect(error.name).toBe('UpstreamError');
    expect(error.cause).toBeUndefined();
    expect(`${error.message} ${error.stack ?? ''} ${JSON.stringify(error)}`).not.toContain(KEY);
    expect(`${error.message} ${JSON.stringify(error)}`).not.toContain('helius-rpc');
  });
});

const RUGCHECK_KEY = ['rc', 'test', 'cle'].join('-') + 'x'.repeat(16);

function headerOf(init: RequestInit | undefined, name: string): string | null {
  return new Headers(init?.headers).get(name);
}

/** Clé RugCheck (FluxRPC) : en-tête `X-API-KEY` seulement, vers l'hôte de `rugcheckBaseUrl`, jamais dans l'URL ni les journaux. */
describe('clé API RugCheck', () => {
  const isRugCheck = (url: string) => url.startsWith('https://api.rugcheck.xyz/');

  async function collectWith(rugcheckApiKey: string | null) {
    const lines: string[] = [];
    const logger: SolanaLogger = {
      debug: (event: string, fields: LogFields) => lines.push(JSON.stringify({ event, fields })),
      warn: (event: string, fields: LogFields) => lines.push(JSON.stringify({ event, fields })),
    };
    const seen: Array<{ url: string; key: string | null }> = [];
    const fixtureFetch = createFixtureFetch(loadAllFixtures(), undefined, (url, init) => {
      seen.push({ url, key: headerOf(init, 'x-api-key') });
      return undefined;
    });
    const service = new SolanaDataService({
      rugcheckApiKey,
      logger,
      fetch: fixtureFetch.fetch,
      config: { maxAttempts: 1, signaturePageLimit: 100, maxSignaturePages: 1 },
    });
    const result = await service.collectFacts(MINT);
    return { service, result, lines, seen };
  }

  it('avec clé : en-tête X-API-KEY sur les appels RugCheck seulement, jamais dans l’URL, les journaux ni le service', async () => {
    const { service, result, lines, seen } = await collectWith(RUGCHECK_KEY);
    const rugcheckCalls = seen.filter((call) => isRugCheck(call.url));
    expect(rugcheckCalls.length).toBeGreaterThan(0);
    expect(rugcheckCalls.every((call) => call.key === RUGCHECK_KEY)).toBe(true);
    expect(seen.filter((call) => !isRugCheck(call.url)).every((call) => call.key === null)).toBe(true);
    expect(seen.some((call) => call.url.includes(RUGCHECK_KEY))).toBe(false);
    const everything = [JSON.stringify(result), ...lines, JSON.stringify(service), JSON.stringify(service.config)].join('\n');
    expect(everything).not.toContain(RUGCHECK_KEY);
  });

  it('sans clé : aucun en-tête X-API-KEY (API publique, comportement inchangé)', async () => {
    const { seen } = await collectWith(null);
    expect(seen.some((call) => isRugCheck(call.url))).toBe(true);
    expect(seen.every((call) => call.key === null)).toBe(true);
  });

  it('erreur réseau RugCheck : la clé n’apparaît pas dans l’erreur', async () => {
    const fetchFn: FetchLike = async (url, init) => {
      throw new TypeError(`fetch failed: ${url} ${JSON.stringify(init?.headers)}`);
    };
    const transport: RestTransport = {
      source: 'rugcheck',
      baseUrl: 'https://api.rugcheck.xyz/v1',
      gate: new UpstreamGate({ source: 'rugcheck', ratePerSecond: 1_000, maxQueue: 10, maxAttempts: 1, backoffBaseMs: 0, maxRetryAfterMs: 0, breakerThreshold: 99, breakerCooldownMs: 1 }),
      fetch: fetchFn,
      timeoutMs: 1_000,
      maxBytes: 100_000,
      logger: SILENT_LOGGER,
      authHeaders: () => ({ 'X-API-KEY': RUGCHECK_KEY }),
    };
    const error = (await new RugCheckClient(transport).getReport(MINT).catch((e: unknown) => e)) as Error;
    expect(error).toMatchObject({ kind: 'network' });
    expect(error.cause).toBeUndefined();
    expect(`${error.message} ${error.stack ?? ''} ${JSON.stringify(error)}`).not.toContain(RUGCHECK_KEY);
  });

  it('en-têtes limités à l’hôte de baseUrl, en https', () => {
    const transport = { baseUrl: 'https://api.rugcheck.xyz/v1', authHeaders: () => ({ 'X-API-KEY': RUGCHECK_KEY }) } as unknown as RestTransport;
    expect(headersFor(transport, 'https://api.rugcheck.xyz/v1/tokens/x/report')).toEqual({ 'X-API-KEY': RUGCHECK_KEY });
    expect(headersFor(transport, 'https://evil.example/v1/tokens/x/report')).toBeUndefined();
    expect(headersFor(transport, 'https://api.rugcheck.xyz.evil.example/v1')).toBeUndefined();
    expect(headersFor(transport, 'http://api.rugcheck.xyz/v1/tokens/x/report')).toBeUndefined();
    expect(headersFor(transport, 'pas une url')).toBeUndefined();
    expect(headersFor({ baseUrl: 'https://api.rugcheck.xyz/v1' } as RestTransport, 'https://api.rugcheck.xyz/v1/x')).toBeUndefined();
  });
});
