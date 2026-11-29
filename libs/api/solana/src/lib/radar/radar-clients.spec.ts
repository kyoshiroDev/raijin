import { DexScreenerClient } from '../clients/dexscreener';
import { RugCheckClient } from '../clients/rugcheck';
import type { UpstreamId } from '../core/errors';
import { SILENT_LOGGER, type FetchLike } from '../core/ports';
import { UpstreamGate } from '../core/upstream-gate';

const MINT = '7VQWUya2Rb8dSVqq6eRn3qLQ9WFyaxnYqgamuyrspump';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function rest(source: UpstreamId, fetchFn: FetchLike) {
  const gate = new UpstreamGate({ source, ratePerSecond: 1_000, maxQueue: 10, maxAttempts: 1, backoffBaseMs: 0, maxRetryAfterMs: 0, breakerThreshold: 99, breakerCooldownMs: 1 });
  return { source, baseUrl: 'https://example.test', gate, fetch: fetchFn, timeoutMs: 1_000, maxBytes: 100_000, logger: SILENT_LOGGER };
}

describe('DexScreenerClient — routes de découverte du radar', () => {
  it('appelle uniquement les routes publiques profils / reprises (jamais boosts ni publicités)', async () => {
    const urls: string[] = [];
    const client = new DexScreenerClient(
      rest('dexscreener', async (url) => {
        urls.push(url);
        return json([{ chainId: 'solana', tokenAddress: MINT }]);
      }),
    );
    expect(await client.getLatestProfiles()).toEqual([{ mint: MINT }]);
    expect(await client.getLatestTakeovers()).toEqual([{ mint: MINT }]);
    expect(urls).toEqual(['https://example.test/token-profiles/latest/v1', 'https://example.test/community-takeovers/latest/v1']);
  });

  it('404 : erreur (route attendue toujours présente)', async () => {
    const client = new DexScreenerClient(rest('dexscreener', async () => json({}, 404)));
    await expect(client.getLatestProfiles()).rejects.toMatchObject({ kind: 'http_error', status: 404 });
  });
});

describe('RugCheckClient — champs lus par le radar', () => {
  it('garde token, tokenProgram, token_extensions, detectedAt et insider', async () => {
    const client = new RugCheckClient(
      rest(
        'rugcheck',
        async () =>
          json({
            token: { mintAuthority: null, freezeAuthority: null, decimals: 6 },
            tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
            token_extensions: { permanentDelegate: null },
            detectedAt: '2026-11-26T05:00:00Z',
            topHolders: [{ address: MINT, owner: MINT, pct: 3, insider: true }],
          }),
      ),
    );
    const report = await client.getReport(MINT);
    expect(report?.token).toEqual({ mintAuthority: null, freezeAuthority: null, decimals: 6 });
    expect(Object.prototype.hasOwnProperty.call(report?.token, 'mintAuthority')).toBe(true);
    expect(report?.token_extensions).toEqual({ permanentDelegate: null });
    expect(report?.detectedAt).toBe('2026-11-26T05:00:00Z');
    expect(report?.topHolders?.[0]?.insider).toBe(true);
  });

  it('formes hostiles : champ du radar illisible → null, le reste du rapport reste lisible', async () => {
    const tooMany = Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`k${index}`, null]));
    const client = new RugCheckClient(
      rest(
        'rugcheck',
        async () =>
          json({
            token: ['mintAuthority', null],
            tokenProgram: 'x'.repeat(500),
            token_extensions: tooMany,
            detectedAt: { evil: true },
            score_normalised: 12,
          }),
      ),
    );
    const report = await client.getReport(MINT);
    expect(report).toMatchObject({ token: null, tokenProgram: null, token_extensions: null, detectedAt: null, score_normalised: 12 });
  });
});
