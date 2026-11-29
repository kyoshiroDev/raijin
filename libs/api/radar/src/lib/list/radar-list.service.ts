import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { AnalysisClock, RadarBreaker } from '@raijin/api-analysis';
import { APP_CONFIG, ApiException, type AppConfig } from '@raijin/api-core';
import { PrismaService, type Prisma } from '@raijin/api-prisma';
import { buildRadarItem, RADAR_UPSTREAMS } from '@raijin/api-solana';
import {
  mintAddressSchema,
  radarAccessResponseSchema,
  radarAssessmentSchema,
  radarDiscoverySourceSchema,
  radarListResponseSchema,
  tokenMetadataSchema,
  type RadarAccessResponse,
  type RadarAssessment,
  type RadarItem,
  type RadarListQuery,
  type RadarListResponse,
  type RadarMeta,
  type RadarPool,
  type RadarSourceState,
  type RadarStatus,
} from '@raijin/shared-contracts';
import { RADAR_CHECK_JOB } from '../jobs/radar-jobs.service';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Sans rafraîchissement réussi depuis ce délai, l'instantané est annoncé `degraded` (docs/RADAR.md §8.6). */
export const RADAR_STALE_MS = 30 * MINUTE_MS;

/** Colonnes lues par la route : jamais `facts` (faits bruts réservés au banc) ni `liquidityUsd` (aucun montant exposé). */
const ROW_SELECT = {
  mint: true,
  discoveredAt: true,
  discoverySource: true,
  status: true,
  pairAddress: true,
  dexId: true,
  poolCreatedAt: true,
  name: true,
  symbol: true,
  assessment: true,
} as const;

type RadarRow = {
  mint: string;
  discoveredAt: Date;
  discoverySource: string;
  status: string;
  pairAddress: string | null;
  dexId: string | null;
  poolCreatedAt: Date | null;
  name: string | null;
  symbol: string | null;
  assessment: unknown;
};

/** Curseur opaque base64url de `discoveredAt|mint` (tri `discoveredAt DESC, mint ASC`). */
export function encodeRadarCursor(row: { discoveredAt: Date; mint: string }): string {
  return Buffer.from(`${row.discoveredAt.toISOString()}|${row.mint}`, 'utf8').toString('base64url');
}

export function decodeRadarCursor(cursor: string): { discoveredAt: Date; mint: string } | null {
  const [iso, mint, extra] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (extra !== undefined || !iso || !mint || !mintAddressSchema.safeParse(mint).success) return null;
  const discoveredAt = new Date(iso);
  return Number.isNaN(discoveredAt.getTime()) || discoveredAt.toISOString() !== iso ? null : { discoveredAt, mint };
}

/**
 * Lecture du radar (`GET radar`) : **aucun appel externe**, uniquement la table `RadarEntry` (écrite par les jobs) et
 * l'état du coupe-circuit. Fenêtre `RADAR_WINDOW_HOURS`, tri unique par date de découverte décroissante (puis `mint`),
 * pagination par curseur, filtre facultatif par verdict. Les droits sont vérifiés en amont (`RadarPlanGuard`).
 */
@Injectable()
export class RadarListService {
  private readonly logger = new Logger('Radar');

  constructor(
    private readonly prisma: PrismaService,
    private readonly breaker: RadarBreaker,
    private readonly clock: AnalysisClock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Réponse de `GET radar/access` : radar coupé (`enabled: false`) → `allowed` toujours `false` (invariant du contrat). */
  access(allowed: boolean): RadarAccessResponse {
    const { enabled, windowHours, refreshMinutes } = this.config.radar;
    return radarAccessResponseSchema.parse({ enabled, allowed: enabled && allowed, windowHours, refreshMinutes });
  }

  async list(query: RadarListQuery): Promise<RadarListResponse> {
    const now = this.clock.now();
    const and: Prisma.RadarEntryWhereInput[] = [
      { discoveredAt: { gte: new Date(now.getTime() - this.config.radar.windowHours * HOUR_MS) } },
      { status: { not: 'EXPIRED' } },
    ];
    if (query.verdict === 'pending') and.push({ status: { in: ['NEW', 'PENDING'] } });
    else if (query.verdict) and.push({ status: 'CHECKED' }, { assessment: { path: ['verdict'], equals: query.verdict } });
    if (query.cursor) {
      const position = decodeRadarCursor(query.cursor);
      if (!position) throw new ApiException('VALIDATION_ERROR', HttpStatus.BAD_REQUEST, 'Curseur invalide.');
      and.push({ OR: [{ discoveredAt: { lt: position.discoveredAt } }, { discoveredAt: position.discoveredAt, mint: { gt: position.mint } }] });
    }
    const rows = (await this.prisma.radarEntry.findMany({
      where: { AND: and },
      orderBy: [{ discoveredAt: 'desc' }, { mint: 'asc' }],
      take: query.limit + 1,
      select: ROW_SELECT,
    })) as RadarRow[];
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    const items: RadarItem[] = [];
    let rejected = 0;
    for (const row of page) {
      const item = toItem(row);
      if (item) items.push(item);
      else rejected += 1;
    }
    if (rejected > 0) this.logger.warn(`Lignes du radar écartées (hors contrat) : ${rejected}`);
    // Ordre du contrat (dates ISO, puis `mint` en ordre binaire) ; les dates de découverte sont distinctes en pratique.
    items.sort((a, b) => (a.discoveredAt === b.discoveredAt ? (a.mint < b.mint ? -1 : 1) : a.discoveredAt > b.discoveredAt ? -1 : 1));
    return radarListResponseSchema.parse({
      items,
      nextCursor: rows.length > query.limit && last ? encodeRadarCursor(last) : null,
      meta: await this.meta(now),
    });
  }

  /**
   * - `paused` : radar coupé (`RADAR_ENABLED` différent de `1`). Défense en profondeur seulement : `GET radar` répond
   *   alors 404 `RADAR_DISABLED` avant d'arriver ici (décision D3), aucun instantané n'est servi ;
   * - `degraded` : une source en difficulté (échecs récents ou pause du coupe-circuit), ou aucun rafraîchissement
   *   réussi depuis 30 min (ou jamais) ;
   * - `ok` sinon. `nextRefreshAt` : dernier rafraîchissement + `RADAR_REFRESH_MINUTES` (au plus tôt la prochaine passe).
   */
  async meta(now: Date = this.clock.now()): Promise<RadarMeta> {
    const { enabled, windowHours, refreshMinutes, checkSeconds } = this.config.radar;
    const sources: RadarSourceState[] = [];
    for (const id of RADAR_UPSTREAMS) sources.push({ id, state: await this.breaker.state(id) });
    const last = await this.prisma.jobRun.findFirst({
      where: { job: RADAR_CHECK_JOB, status: 'SUCCESS', finishedAt: { not: null } },
      orderBy: { finishedAt: 'desc' },
      select: { finishedAt: true },
    });
    const refreshedAt = last?.finishedAt ?? null;
    let status: RadarStatus = 'ok';
    if (!enabled) status = 'paused';
    else if (sources.some((source) => source.state !== 'ok') || !refreshedAt || now.getTime() - refreshedAt.getTime() > RADAR_STALE_MS) status = 'degraded';
    const nextRefreshAt =
      !enabled || !refreshedAt ? null : new Date(Math.max(refreshedAt.getTime() + refreshMinutes * MINUTE_MS, now.getTime() + checkSeconds * 1000));
    return {
      status,
      refreshedAt: refreshedAt?.toISOString() ?? null,
      nextRefreshAt: nextRefreshAt?.toISOString() ?? null,
      windowHours,
      refreshMinutes,
      sources,
    };
  }
}

const DEXSCREENER_PAIR_URL = 'https://dexscreener.com/solana/';

/** Ligne de la table → ligne du contrat, ou `null` si une donnée est hors contrat (ligne écartée). */
function toItem(row: RadarRow): RadarItem | null {
  const source = radarDiscoverySourceSchema.safeParse(row.discoverySource);
  const token = tokenMetadataSchema.safeParse({ mint: row.mint, name: row.name, symbol: row.symbol, decimals: null, tokenProgram: null, untrusted: true });
  if (!source.success || !token.success) return null;
  try {
    return buildRadarItem({
      mint: row.mint,
      token: token.data,
      discoveredAt: row.discoveredAt.toISOString(),
      discoverySource: source.data,
      pool: toPool(row),
      assessment: toAssessment(row),
    });
  } catch {
    return null;
  }
}

function toPool(row: RadarRow): RadarPool | null {
  if (row.pairAddress === null && row.dexId === null) return null;
  const pair = row.pairAddress !== null && mintAddressSchema.safeParse(row.pairAddress).success ? row.pairAddress : null;
  return {
    dexId: row.dexId ?? 'inconnu',
    // URL reconstruite à partir de l'adresse validée (jamais copiée d'une réponse externe).
    url: pair ? `${DEXSCREENER_PAIR_URL}${encodeURIComponent(pair)}` : null,
    createdAt: row.poolCreatedAt?.toISOString() ?? null,
  };
}

/** Verdict stocké (revalidé), sinon son absence : jamais contrôlé → `awaiting_checks`, contrôle sans verdict → `source_unavailable`. */
function toAssessment(row: RadarRow): RadarAssessment {
  const stored = radarAssessmentSchema.safeParse(row.assessment);
  if (stored.success) return stored.data;
  return { status: 'pending', reason: row.status === 'NEW' ? 'awaiting_checks' : 'source_unavailable' };
}
