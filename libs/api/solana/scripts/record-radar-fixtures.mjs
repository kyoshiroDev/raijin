#!/usr/bin/env node
/**
 * Enregistrement manuel des fixtures du radar (v1.1, docs/RADAR.md) :
 *
 *   node libs/api/solana/scripts/record-radar-fixtures.mjs
 *
 * - API publiques en lecture seule, sans clé : DexScreener (profils, reprises communautaires,
 *   `tokens/v1`) et RugCheck (`/v1/tokens/{mint}/report`). **Aucun appel Helius ni RPC.**
 * - Débit prudent : 2 s entre deux appels DexScreener, 4 s entre deux rapports RugCheck (6 rapports
 *   au plus), jamais de rafale.
 * - Les champs ignorés par le client (`icon`, `header`, `openGraph`, `links`, `description`) ne
 *   sont pas conservés. Format identique à `record-fixtures.mjs` (ni URL complète ni en-tête).
 * - Jamais lancé en CI.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'fixtures');
const DEX = 'https://api.dexscreener.com';
const RUGCHECK = 'https://api.rugcheck.xyz/v1';
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function save(source, scenario, request, status, body) {
  const dir = join(OUT, source);
  mkdirSync(dir, { recursive: true });
  const fixture = { recordedAt: new Date().toISOString(), source, request, status, body };
  writeFileSync(join(dir, `${scenario}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`fixture ${source}/${scenario}.json (${status})`);
}

async function getJson(url) {
  const response = await fetch(url, { headers: { accept: 'application/json' }, redirect: 'error' });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

function trimDiscovery(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  const { url, chainId, tokenAddress, updatedAt, cto, claimDate } = entry;
  return { url, chainId, tokenAddress, updatedAt, cto, claimDate };
}

/** URI de métadonnées et images (données des projets, jamais lues par le radar) : remplacées. */
function scrubUris(value) {
  if (Array.isArray(value)) return value.map(scrubUris);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) =>
      (key === 'uri' || key === 'image') && typeof entry === 'string' && entry !== '' ? [key, 'https://example.invalid/metadata'] : [key, scrubUris(entry)],
    ),
  );
}

function trimDexPair(pair) {
  if (!pair || typeof pair !== 'object') return pair;
  const { chainId, dexId, pairAddress, labels, baseToken, quoteToken, liquidity, pairCreatedAt } = pair;
  return { chainId, dexId, pairAddress, labels, baseToken, quoteToken, liquidity, pairCreatedAt };
}

const profiles = await getJson(`${DEX}/token-profiles/latest/v1`);
save('dexscreener', 'radar-profiles', { method: 'GET', path: '/token-profiles/latest/v1', params: {} }, profiles.status,
  Array.isArray(profiles.body) ? profiles.body.map(trimDiscovery) : profiles.body);
await sleep(2_000);
const takeovers = await getJson(`${DEX}/community-takeovers/latest/v1`);
save('dexscreener', 'radar-takeovers', { method: 'GET', path: '/community-takeovers/latest/v1', params: {} }, takeovers.status,
  Array.isArray(takeovers.body) ? takeovers.body.map(trimDiscovery) : takeovers.body);
await sleep(2_000);

const solana = (list) =>
  (Array.isArray(list) ? list : []).filter((e) => e?.chainId === 'solana' && BASE58.test(e?.tokenAddress ?? '')).map((e) => e.tokenAddress);
const mints = [...new Set([...solana(profiles.body).slice(0, 5), ...solana(takeovers.body).slice(0, 1)])];
const path = `/tokens/v1/solana/${mints.map(encodeURIComponent).join(',')}`;
const tokens = await getJson(`${DEX}${path}`);
save('dexscreener', 'radar-tokens', { method: 'GET', path, params: {} }, tokens.status,
  Array.isArray(tokens.body) ? tokens.body.map(trimDexPair) : tokens.body);

for (const [index, mint] of mints.entries()) {
  await sleep(4_000);
  const reportPath = `/tokens/${encodeURIComponent(mint)}/report`;
  const report = await getJson(`${RUGCHECK}${reportPath}`);
  save('rugcheck', `radar-${index}.report`, { method: 'GET', path: reportPath, params: {} }, report.status, scrubUris(report.body));
}
console.log(JSON.stringify(mints));
