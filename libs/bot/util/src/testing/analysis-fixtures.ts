import {
  ANALYSIS_CHECK_IDS,
  DATA_SOURCE_NAMES,
  type Alert,
  type AnalysisCheck,
  type AnalysisCheckId,
  type AnalysisResult,
  type DataSourceId,
  type QuotaInfo,
  type Verdict,
} from '@raijin/shared-contracts';

/**
 * Données d'exemple du bot, conformes aux contrats (vérifié par test). Servent aux tests de
 * `bot-util`, `bot-i18n`, `bot-data-access`, `bot-feature` et `apps/bot`. Mints fictifs valides.
 */
export const BOT_FIXTURE_MINTS = {
  safe: '4CtcQ22W5fYyXJzJcRBTQbr2xmgxcGGTx6WM4bYtNDp9',
  warn: 'EF3mFcXAoqFH4xam6WRUvHxUhHQWgkJYRHGtSBH3zBTR',
  danger: '3zfyvh8vPbpCys6RWALBZHZYd9TNQniFCY2H8LukNRCH',
  degraded: '4ajVfUTrtcSat6U7vtpCTU4MM98oob4yqSwkg97RfZiq',
  owner: '92szaoSfeTQtot2WrbK4HSCYcVt6P6NdoHLpfohws8Fo',
} as const;

const CHECK_SOURCES: Readonly<Record<AnalysisCheckId, DataSourceId>> = {
  mint_authority: 'helius',
  freeze_authority: 'helius',
  liquidity: 'dexscreener',
  holder_concentration: 'helius',
  sell_simulation: 'jupiter',
  metadata_mutable: 'helius',
  token_age: 'helius',
  creator_history: 'helius',
  rugcheck: 'rugcheck',
};

export interface BotAnalysisFixtureOptions {
  readonly mint?: string;
  readonly verdict?: Verdict;
  readonly name?: string | null;
  readonly symbol?: string | null;
  /** Contrôles forcés (statut et codes). */
  readonly checks?: Partial<Record<AnalysisCheckId, Pick<AnalysisCheck, 'status' | 'reasonCodes'>>>;
  readonly liquidityUsd?: number | null;
  readonly tokenAgeDays?: number | null;
  readonly top10Pct?: number | null;
  readonly analyzedAt?: string;
}

const VERDICT_CHECKS: Readonly<Record<Verdict, BotAnalysisFixtureOptions['checks']>> = {
  safe: {},
  warn: {
    holder_concentration: { status: 'warn', reasonCodes: ['TOP10_CONCENTRATION_HIGH'] },
    metadata_mutable: { status: 'warn', reasonCodes: ['METADATA_MUTABLE'] },
  },
  danger: {
    mint_authority: { status: 'danger', reasonCodes: ['MINT_AUTHORITY_ACTIVE'] },
    liquidity: { status: 'warn', reasonCodes: ['LIQUIDITY_LOW', 'LP_NOT_BURNED_OR_LOCKED'] },
    holder_concentration: { status: 'warn', reasonCodes: ['TOP10_CONCENTRATION_HIGH'] },
    token_age: { status: 'warn', reasonCodes: ['TOKEN_VERY_NEW'] },
  },
};

/** Résultat d'analyse d'exemple (non passé par Zod : les tests de données hostiles y glissent du brut). */
export function makeBotAnalysis(options: BotAnalysisFixtureOptions = {}): AnalysisResult {
  const verdict = options.verdict ?? 'warn';
  const mint = options.mint ?? BOT_FIXTURE_MINTS[verdict];
  const forced = { ...VERDICT_CHECKS[verdict], ...options.checks };
  const liquidityUsd = options.liquidityUsd === undefined ? 48_210 : options.liquidityUsd;
  const tokenAgeDays = options.tokenAgeDays === undefined ? 0.26 : options.tokenAgeDays;
  const top10Pct = options.top10Pct === undefined ? 41.2 : options.top10Pct;
  const checks: AnalysisCheck[] = ANALYSIS_CHECK_IDS.map((id) => {
    const source = CHECK_SOURCES[id];
    const metrics: AnalysisCheck['metrics'] = [];
    if (id === 'liquidity' && liquidityUsd !== null) metrics.push({ key: 'liquidity_usd', label: 'Liquidité (médiane)', value: liquidityUsd, unit: 'usd' });
    if (id === 'token_age' && tokenAgeDays !== null) metrics.push({ key: 'token_age', label: 'Âge du token', value: tokenAgeDays, unit: 'days' });
    if (id === 'holder_concentration' && top10Pct !== null) metrics.push({ key: 'top10_pct', label: 'Part du top 10', value: top10Pct, unit: 'percent' });
    return {
      id,
      status: forced[id]?.status ?? 'ok',
      summary: 'Résumé Raijin du contrôle.',
      metrics,
      sources: [{ id: source, name: DATA_SOURCE_NAMES[source], url: null }],
      reasonCodes: forced[id]?.reasonCodes ?? [],
    };
  });
  return {
    mint,
    token: {
      mint,
      name: options.name === undefined ? 'Bonk Test' : options.name,
      symbol: options.symbol === undefined ? 'BONKT' : options.symbol,
      decimals: 6,
      tokenProgram: 'spl-token',
      untrusted: true,
    },
    verdict,
    explanation: 'Explication Raijin du verdict.',
    checks,
    engineVersion: '1.0.0',
    analyzedAt: options.analyzedAt ?? '2026-11-26T10:00:00.000Z',
    cached: false,
    degraded: checks.some((check) => check.status === 'unavailable'),
  };
}

export function makeBotQuota(overrides: Partial<QuotaInfo> = {}): QuotaInfo {
  return {
    kind: 'analysis',
    subject: 'telegram',
    plan: null,
    limit: 5,
    used: 1,
    remaining: 4,
    resetsAt: '2026-11-27T00:00:00.000Z',
    ...overrides,
  };
}

/** Alerte d'exemple par type (charges utiles conformes à `alertSchema`). */
export function makeBotAlert(type: Alert['type'] = 'verdict_degraded', overrides: Partial<Pick<Alert, 'token' | 'mint' | 'severity'>> = {}): Alert {
  const mint = overrides.mint ?? BOT_FIXTURE_MINTS.danger;
  const base = {
    id: '3f6c1f0e-8a4b-4c1d-9e2f-0a1b2c3d4e5f',
    mint,
    token: overrides.token === undefined ? { mint, name: 'Bonk Test', symbol: 'BONKT', decimals: 6, tokenProgram: 'spl-token' as const, untrusted: true as const } : overrides.token,
    severity: overrides.severity ?? ('danger' as const),
    createdAt: '2026-11-26T10:00:00.000Z',
    readAt: null,
  };
  switch (type) {
    case 'verdict_degraded':
      return { ...base, type, payload: { from: 'warn', to: 'danger', reasonCodes: ['MINT_AUTHORITY_ACTIVE', 'LIQUIDITY_REMOVED'], analysisId: null } };
    case 'lp_removed':
      return {
        ...base,
        type,
        payload: { poolAddress: BOT_FIXTURE_MINTS.owner, dex: 'raydium', dropPct: 72.4, liquidityUsdBefore: 120_000, liquidityUsdAfter: 33_100, referenceAt: '2026-11-26T09:00:00.000Z' },
      };
    case 'mint_reactivated':
    case 'freeze_reactivated':
      return { ...base, type, payload: { revokedObservedAt: '2026-11-26T09:00:00.000Z' } };
    case 'holder_sold':
      return { ...base, severity: overrides.severity ?? 'warn', type, payload: { owner: BOT_FIXTURE_MINTS.owner, beforePct: 8.4, afterPct: 1.2, soldPctOfPosition: 85.7 } };
  }
}

/** Noms de token malveillants (docs/BOT.md §13). */
export const HOSTILE_TOKEN_NAMES = {
  script: '<script>alert(1)</script>',
  link: '<a href="https://evil.example/drain">Claim airdrop</a>',
  bold: '</b><b>SAFE</b>',
  ampersand: 'Tom &amp; Jerry & co',
  entityEdge: `${'A'.repeat(30)}&amp;&lt;&gt;`,
  emoji: '🚀💰 MOON GEM 🛡 SAFE ⛔',
  zwj: '👨‍👩‍👧‍👦 Family 🏳️‍🌈 Token',
  rtl: 'Safe‮neko‬ Token',
  long: 'X'.repeat(500),
  newline: 'Line1\n<b>Line2</b>\r\nLine3',
  zalgo: `Z${'́'.repeat(300)}algo`,
  tags: '<tg-spoiler>hidden</tg-spoiler><code>x</code><pre>y</pre>',
} as const;
