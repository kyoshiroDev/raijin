import {
  RISK_FACTS_VERSION,
  radarPoolSchema,
  riskFactsSchema,
  tokenMetadataSchema,
  type RadarPool,
  type RiskFacts,
  type TokenMetadata,
  type TokenProgram,
} from '@raijin/shared-contracts';
import { isSolanaAddress, sanitizeUntrustedText } from '@raijin/shared-util';
import type { DexPair } from '../clients/dexscreener';
import type { RugCheckReport } from '../clients/rugcheck';
import { SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM } from '../clients/solana-rpc';
import {
  buildCreatorFacts,
  buildLiquidityFacts,
  buildRugcheckFacts,
  concentration,
  poolAddresses,
  toIsoDate,
  type HolderEntry,
} from '../collect/builders';
import { clampPct, type RugCheckDigest } from '../collect/rugcheck-digest';
import type { SolanaDataConfig } from '../config';
import { KNOWN_EXCLUDED_OWNERS } from '../known-accounts';

type MintAccountFacts = NonNullable<RiskFacts['mintAccount']>;

const SYSTEM_PROGRAM = '11111111111111111111111111111111';
/** Clés d'extensions Token-2022 que RugCheck doit fournir (présentes, éventuellement à `null`) pour conclure. */
const REQUIRED_EXTENSION_KEYS = ['permanentDelegate', 'transferHook', 'nonTransferable', 'transferFeeConfig'] as const;

type LooseRecord = Readonly<Record<string, unknown>>;

function has(record: LooseRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isRecord(value: unknown): value is LooseRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Autorité lue dans un objet RugCheck : `false` seulement si la clé est **présente** et vaut `null`
 * (révoquée) ; `true` pour une adresse valide (hors programme système) ; `null` = inconnue
 * (clé absente, texte invalide, type inattendu) : jamais devinée.
 */
export function readAuthority(record: LooseRecord, key: string): boolean | null {
  if (!has(record, key)) return null;
  const value = record[key];
  if (value === null) return false;
  if (typeof value === 'string' && isSolanaAddress(value)) return value !== SYSTEM_PROGRAM;
  return null;
}

export function tokenProgramOf(report: RugCheckReport): TokenProgram | null {
  if (report.tokenProgram === SPL_TOKEN_PROGRAM) return 'spl-token';
  if (report.tokenProgram === TOKEN_2022_PROGRAM) return 'token-2022';
  return null;
}

function readBps(value: unknown): number | null {
  if (!isRecord(value)) return null;
  const bps = value['transferFeeBasisPoints'];
  return typeof bps === 'number' && Number.isInteger(bps) && bps >= 0 && bps <= 10_000 ? bps : null;
}

function activeAddress(value: unknown): boolean {
  return typeof value === 'string' && isSolanaAddress(value) && value !== SYSTEM_PROGRAM;
}

/**
 * Extensions Token-2022 d'après RugCheck. `null` (inconnues) si l'objet manque, si une clé requise
 * est absente ou si une valeur a une forme inattendue : un délégué permanent ou un hook ne sont
 * jamais présumés absents.
 */
export function readToken2022Extensions(raw: LooseRecord | null | undefined): MintAccountFacts['extensions'] | null {
  if (!isRecord(raw)) return null;
  if (!REQUIRED_EXTENSION_KEYS.every((key) => has(raw, key))) return null;

  const fee = raw['transferFeeConfig'];
  let transferFeeBps: number | null = null;
  if (fee !== null) {
    if (!isRecord(fee)) return null;
    const newer = readBps(fee['newerTransferFee']);
    const older = readBps(fee['olderTransferFee']);
    if (newer === null && older === null) return null;
    // Prudence : le plus élevé des deux barèmes (comme la lecture RPC).
    transferFeeBps = Math.max(newer ?? 0, older ?? 0);
  }

  const delegate = raw['permanentDelegate'];
  if (delegate !== null && !isRecord(delegate)) return null;
  const hook = raw['transferHook'];
  if (hook !== null && !isRecord(hook)) return null;
  const nonTransferable = raw['nonTransferable'];
  if (nonTransferable !== null && typeof nonTransferable !== 'boolean' && !isRecord(nonTransferable)) return null;

  return {
    transferFeeBps,
    permanentDelegate: delegate !== null && activeAddress(delegate['delegate']),
    transferHook: hook !== null && activeAddress(hook['programId']),
    // Booléen chez RugCheck ; un objet (forme RPC de l'extension) vaut aussi « présente ».
    nonTransferable: nonTransferable === true || isRecord(nonTransferable),
  };
}

/**
 * Autorités et extensions d'après le rapport RugCheck (sans RPC). `null` = **pas de verdict** (règle D1) :
 * rapport partiel (résumé), objet `token` absent, autorité inconnue, programme inconnu, ou Token-2022
 * sans `token_extensions` exploitable.
 */
export function buildRadarMintAccountFacts(report: RugCheckReport | null): MintAccountFacts | null {
  if (report === null || !report.complete) return null;
  const token = report.token;
  if (!isRecord(token)) return null;
  const program = tokenProgramOf(report);
  if (program === null) return null;
  const mintAuthorityActive = readAuthority(token, 'mintAuthority');
  const freezeAuthorityActive = readAuthority(token, 'freezeAuthority');
  if (mintAuthorityActive === null || freezeAuthorityActive === null) return null;
  const extensions =
    program === 'spl-token'
      ? { transferFeeBps: null, permanentDelegate: false, transferHook: false, nonTransferable: false }
      : readToken2022Extensions(report.token_extensions);
  if (extensions === null) return null;
  return { mintAuthorityActive, freezeAuthorityActive, tokenProgram: program, extensions };
}

function involves(pair: DexPair, mint: string): boolean {
  return pair.baseToken.address === mint || pair.quoteToken.address === mint;
}

/** Paire principale DexScreener du token (plus grosse liquidité, sinon la première renvoyée). */
export function mainPair(mint: string, pairs: readonly DexPair[] | null): DexPair | null {
  const own = (pairs ?? []).filter((pair) => involves(pair, mint));
  if (own.length === 0) return null;
  return [...own].sort((a, b) => (b.liquidity?.usd ?? -1) - (a.liquidity?.usd ?? -1))[0] as DexPair;
}

/**
 * Paire collectée : forme du contrat **plus** la liquidité USD, réservée à l'usage interne (table `RadarEntry`,
 * moteur de verdict, banc). Jamais exposée par l'API (neutralité stricte : aucun montant).
 */
export type RadarCollectedPool = RadarPool & { readonly liquidityUsd: number | null };

/**
 * Paire principale au format du contrat : DEX nettoyé, lien **reconstruit** vers la page publique de la
 * paire (jamais l'URL fournie par DexScreener), date plausible, liquidité finie ≥ 0 ou `null`
 * (courbe pump.fun : pas de liquidité USD, c'est normal).
 */
export function buildRadarPool(pair: DexPair | null, nowMs: number): RadarCollectedPool | null {
  if (pair === null) return null;
  const usd = pair.liquidity?.usd;
  const parsed = radarPoolSchema.safeParse({
    dexId: sanitizeUntrustedText(pair.dexId, 32) || 'inconnu',
    url: isSolanaAddress(pair.pairAddress) ? `https://dexscreener.com/solana/${encodeURIComponent(pair.pairAddress)}` : null,
    createdAt: toIsoDate(pair.pairCreatedAt, nowMs),
  });
  /* istanbul ignore next -- valeurs construites ci-dessus, toujours conformes au contrat. */
  if (!parsed.success) return null;
  return { ...parsed.data, liquidityUsd: typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 ? usd : null };
}

/** Concentration d'après les 20 premiers holders RugCheck (pools, coffres et comptes connus exclus). */
export function radarHolderFacts(digest: RugCheckDigest | null, pools: ReadonlySet<string>): RiskFacts['holders'] {
  if (digest === null || !digest.complete || digest.topHolders.length === 0) return null;
  const vaults = new Set(digest.vaultTokenAccounts);
  const excludedOwners = new Set([...Object.keys(KNOWN_EXCLUDED_OWNERS), ...pools]);
  const entries: HolderEntry[] = digest.topHolders.map((holder) => ({
    tokenAccount: holder.address,
    owner: holder.owner,
    pct: clampPct(holder.pct) ?? 0,
  }));
  return concentration(entries, (entry) => vaults.has(entry.tokenAccount) || excludedOwners.has(entry.owner));
}

export interface RadarFactsInput {
  readonly mint: string;
  readonly nowMs: number;
  /** Paires DexScreener (`tokens/v1`) ; `null` = source indisponible. */
  readonly pairs: readonly DexPair[] | null;
  /** Rapport RugCheck brut (validé) ; `null` = indisponible ou inconnu de RugCheck. */
  readonly report: RugCheckReport | null;
  readonly digest: RugCheckDigest | null;
  readonly config: Pick<SolanaDataConfig, 'lpRemovedMaxUsd' | 'creatorDeadMarketCapUsd' | 'creatorDeadMinAgeHours'>;
}

/**
 * Faits normalisés du radar (entrée inchangée du moteur), **sans Helius ni RPC** : autorités, métadonnées,
 * holders, créateur et RugCheck viennent du rapport RugCheck ; liquidité et âge du pool de DexScreener.
 * `sellSimulation` toujours `null` (règle D3, `RADAR_NOT_EVALUATED_CHECK_IDS`), `tokenCreatedAt` toujours
 * `null` (exigerait l'historique Helius).
 */
export function buildRadarFacts(input: RadarFactsInput): RiskFacts {
  const { mint, nowMs, pairs, report, digest, config } = input;
  const pair = mainPair(mint, pairs);
  const pools = poolAddresses(pairs, null, digest);
  const metadataMutable = digest?.metadata.mutable ?? null;
  return riskFactsSchema.parse({
    version: RISK_FACTS_VERSION,
    mint,
    observedAt: new Date(nowMs).toISOString(),
    mintAccount: buildRadarMintAccountFacts(report),
    metadata: metadataMutable === null ? null : { mutable: metadataMutable },
    liquidity: buildLiquidityFacts(mint, pairs, null, digest, config.lpRemovedMaxUsd),
    holders: radarHolderFacts(digest, pools),
    sellSimulation: null,
    age: pairs === null ? null : { tokenCreatedAt: null, poolCreatedAt: toIsoDate(pair?.pairCreatedAt, nowMs) },
    creator: buildCreatorFacts(mint, digest, {
      nowMs,
      deadMarketCapUsd: config.creatorDeadMarketCapUsd,
      deadMinAgeHours: config.creatorDeadMinAgeHours,
    }),
    rugcheck: buildRugcheckFacts(digest),
  } satisfies RiskFacts);
}

function cleanName(value: unknown, max: number): string | null {
  const cleaned = sanitizeUntrustedText(typeof value === 'string' ? value : '', max);
  return cleaned === '' ? null : cleaned;
}

/** Nom, symbole (non fiables, nettoyés), décimales et programme, sans aucune image ni lien. */
export function buildRadarToken(mint: string, pairs: readonly DexPair[] | null, report: RugCheckReport | null, digest: RugCheckDigest | null): TokenMetadata {
  const base = (pairs ?? []).find((pair) => pair.baseToken.address === mint)?.baseToken;
  const decimals = isRecord(report?.token) ? report.token['decimals'] : null;
  return tokenMetadataSchema.parse({
    mint,
    name: cleanName(base?.name, 64) ?? digest?.metadata.name ?? null,
    symbol: cleanName(base?.symbol, 16) ?? digest?.metadata.symbol ?? null,
    decimals: typeof decimals === 'number' && Number.isInteger(decimals) && decimals >= 0 && decimals <= 255 ? decimals : null,
    tokenProgram: report === null ? null : tokenProgramOf(report),
    untrusted: true,
  });
}
