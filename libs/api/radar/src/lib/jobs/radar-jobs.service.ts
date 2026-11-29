import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { KeyValueStore } from '@raijin/api-analysis';
import { JobRegistry, JobRunService, type JobData } from '@raijin/api-alerts';
import { APP_CONFIG, errorCode, randomToken, type AppConfig } from '@raijin/api-core';
import { Prisma, PrismaService } from '@raijin/api-prisma';
import * as z from 'zod';
import { RadarCollector, type RadarCheckBatch, type RadarCheckResult, type RadarSourceFailure } from '../collector/radar-collector.port';
import { maxChecks, nextCheckAt, sanitizeCheck, validCandidates } from './radar-schedule';

export const RADAR_DISCOVER_JOB = 'radar-discover';
export const RADAR_CHECK_JOB = 'radar-check';
export const RADAR_PURGE_JOB = 'radar-purge';
/** Verrous anti-chevauchement (clés `raijin:radar:lock:*` : préfixe posé par la connexion, ACL `~raijin:*`). */
export const RADAR_DISCOVER_LOCK_KEY = 'radar:lock:discover';
export const RADAR_CHECK_LOCK_KEY = 'radar:lock:check';
export const RADAR_PURGE_LOCK_KEY = 'radar:lock:purge';
const LOCK_TTL_MS = 5 * 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Données d'un job : `now` seulement depuis la route interne des tests (horloge simulée), jamais par BullMQ. */
const jobData = z.object({ now: z.iso.datetime().optional() }).strict();

export type RadarJobResult = Readonly<Record<string, number | boolean | Readonly<Record<string, number>>>>;

/**
 * Jobs du radar (docs/RADAR.md §4 à §6), déclarés dans le runtime BullMQ d'`api-alerts` :
 * - `radar-discover` (file `radar`, toutes les `RADAR_DISCOVER_SECONDS`) : candidats DexScreener → `RadarEntry` (`NEW`),
 *   au plus `RADAR_MAX_NEW_PER_HOUR` par heure glissante (le reste est ignoré et compté) ;
 * - `radar-check` (file `radar`, toutes les `RADAR_CHECK_SECONDS`) : fenêtre expirée → `EXPIRED`, puis au plus
 *   `RADAR_CHECKS_PER_TICK` entrées dues (jamais contrôlées d'abord, puis les plus anciennes), 3 contrôles par token au plus ;
 * - `radar-purge` (file `maintenance`, `PURGE_CRON`) : entrées de plus de `RADAR_RETENTION_DAYS` supprimées.
 * Jamais déclenchés par un utilisateur (aucune route) ; verrou Redis par job ; journal `JobRun` (compteurs, codes).
 * `RADAR_ENABLED=0` : jobs non planifiés et sans effet (aucun appel externe) ; la purge reste active.
 */
@Injectable()
export class RadarJobsService implements OnModuleInit {
  private readonly logger = new Logger('Radar');

  constructor(
    private readonly prisma: PrismaService,
    private readonly collector: RadarCollector,
    private readonly registry: JobRegistry,
    private readonly runs: JobRunService,
    private readonly store: KeyValueStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    const { enabled, discoverSeconds, checkSeconds } = this.config.radar;
    this.registry.register({
      name: RADAR_DISCOVER_JOB,
      queue: 'radar',
      ...(enabled ? { scheduler: { everyMs: discoverSeconds * 1000 } } : {}),
      manualRun: true,
      handler: (data: JobData) => this.discover(this.clock(data)),
    });
    this.registry.register({
      name: RADAR_CHECK_JOB,
      queue: 'radar',
      ...(enabled ? { scheduler: { everyMs: checkSeconds * 1000 } } : {}),
      manualRun: true,
      handler: (data: JobData) => this.check(this.clock(data)),
    });
    this.registry.register({
      name: RADAR_PURGE_JOB,
      queue: 'maintenance',
      scheduler: { pattern: this.config.jobs.purgeCron, tz: 'UTC' },
      manualRun: true,
      handler: (data: JobData) => this.purge(this.clock(data)),
    });
  }

  /** Depuis BullMQ, l'horloge est toujours l'heure réelle : `now` n'est accepté qu'avec `JOBS_TEST_TRIGGER=1` hors production. */
  private clock(data: JobData): Date {
    const parsed = jobData.safeParse(data ?? {});
    return parsed.success && parsed.data.now && this.config.jobs.testTrigger && !this.config.isProduction ? new Date(parsed.data.now) : new Date();
  }

  async discover(now: Date = new Date()): Promise<RadarJobResult> {
    if (!this.config.radar.enabled) return { disabled: true };
    return this.locked(RADAR_DISCOVER_LOCK_KEY, () => this.runs.track(RADAR_DISCOVER_JOB, () => this.runDiscover(now)));
  }

  async check(now: Date = new Date()): Promise<RadarJobResult> {
    if (!this.config.radar.enabled) return { disabled: true };
    return this.locked(RADAR_CHECK_LOCK_KEY, () => this.runs.track(RADAR_CHECK_JOB, () => this.runCheck(now)));
  }

  async purge(now: Date = new Date()): Promise<RadarJobResult> {
    return this.locked(RADAR_PURGE_LOCK_KEY, () =>
      this.runs.track(RADAR_PURGE_JOB, async () => {
        const cutoff = new Date(now.getTime() - this.config.radar.retentionDays * DAY_MS);
        const { count } = await this.prisma.radarEntry.deleteMany({ where: { discoveredAt: { lt: cutoff } } });
        return { purged: count };
      }),
    );
  }

  /** Verrou `SET NX PX` à jeton ; Redis indisponible (`null`) : la concurrence 1 de la file suffit, la passe a lieu. */
  private async locked(key: string, task: () => Promise<RadarJobResult>): Promise<RadarJobResult> {
    const owner = randomToken(12);
    if ((await this.store.setIfAbsent(key, owner, LOCK_TTL_MS)) === false) return { locked: true };
    try {
      return await task();
    } finally {
      await this.store.deleteIfEquals(key, owner);
    }
  }

  private async runDiscover(now: Date): Promise<{ [key: string]: number | Readonly<Record<string, number>> }> {
    const batch = await this.collector.discover();
    const errors = countFailures(batch.failures);
    const { valid, invalid } = validCandidates(batch.candidates ?? []);
    if (valid.length === 0) return { candidates: 0, discovered: 0, known: 0, skipped: 0, invalid, errors };

    const known = new Set(
      (await this.prisma.radarEntry.findMany({ where: { mint: { in: valid.map((candidate) => candidate.mint) } }, select: { mint: true } })).map((row) => row.mint),
    );
    const fresh = valid.filter((candidate) => !known.has(candidate.mint));
    const lastHour = await this.prisma.radarEntry.count({ where: { discoveredAt: { gte: new Date(now.getTime() - HOUR_MS) } } });
    const room = Math.max(0, this.config.radar.maxNewPerHour - lastHour);
    const accepted = fresh.slice(0, room);
    const created =
      accepted.length === 0
        ? 0
        : (
            await this.prisma.radarEntry.createMany({
              // Une milliseconde d'écart par candidat (ordre des réponses, le premier étant le plus récent) : aucune
              // égalité de `discoveredAt`, donc un ordre du radar identique en base et dans le contrat (pas de
              // départage par `mint`, dont la collation Postgres diffère de l'ordre binaire).
              data: accepted.map((candidate, index) => ({
                mint: candidate.mint,
                discoverySource: candidate.source,
                discoveredAt: new Date(now.getTime() - index),
                status: 'NEW' as const,
                nextCheckAt: now,
              })),
              skipDuplicates: true,
            })
          ).count;
    return { candidates: valid.length, discovered: created, known: known.size + (accepted.length - created), skipped: fresh.length - accepted.length, invalid, errors };
  }

  private async runCheck(now: Date): Promise<{ [key: string]: number | Readonly<Record<string, number>> }> {
    const { windowHours, checksPerTick, recheckAfterMinutes } = this.config.radar;
    const windowStart = new Date(now.getTime() - windowHours * HOUR_MS);
    const expired = (
      await this.prisma.radarEntry.updateMany({ where: { status: { not: 'EXPIRED' }, discoveredAt: { lt: windowStart } }, data: { status: 'EXPIRED', nextCheckAt: null } })
    ).count;

    const due = await this.prisma.radarEntry.findMany({
      where: {
        status: { in: ['NEW', 'CHECKED', 'PENDING'] },
        discoveredAt: { gte: windowStart },
        nextCheckAt: { lte: now },
        checkCount: { lt: maxChecks(recheckAfterMinutes) },
      },
      orderBy: [{ checkCount: 'asc' }, { nextCheckAt: 'asc' }, { mint: 'asc' }],
      take: checksPerTick,
      select: { mint: true, discoveredAt: true, status: true, checkCount: true },
    });
    if (due.length === 0) return { due: 0, assessed: 0, pending: 0, failed: 0, deferred: 0, expired, errors: {} };

    let batch: RadarCheckBatch;
    const errors: Record<string, number> = {};
    try {
      batch = await this.collector.check(due.map((entry) => entry.mint));
    } catch (error) {
      batch = { results: [], failures: [] };
      bump(errors, errorCode(error));
    }
    for (const [code, count] of Object.entries(countFailures(batch.failures))) bump(errors, code, count);

    const results = new Map((batch.results ?? []).map((result) => [result.mint, result]));
    let assessed = 0;
    let pending = 0;
    let failed = 0;
    let deferred = 0;
    for (const entry of due) {
      const raw = results.get(entry.mint);
      if (raw?.deferred === true) {
        // Contrôle non tenté (plafond, file des analyses, coupe-circuit) : ni contrôle consommé, ni statut changé,
        // l'entrée reste due ; seules la paire et l'identité reçues (non nulles) sont gardées.
        deferred += 1;
        await this.write(entry, { lastErrorCode: 'RADAR_DEFERRED', ...deferredColumns(raw) }, errors);
        continue;
      }
      const checkCount = entry.checkCount + 1;
      const sanitized = raw ? sanitizeCheck(raw) : null;
      const ok = sanitized?.assessment.status === 'assessed';
      const next = nextCheckAt({ discoveredAt: entry.discoveredAt, checkCount, assessed: ok, now, recheckAfterMinutes, windowHours });
      let data: Prisma.RadarEntryUpdateInput;
      if (!sanitized) {
        failed += 1;
        const code = raw ? 'RADAR_INVALID_RESULT' : 'RADAR_NO_RESULT';
        if (raw) bump(errors, code);
        data = { checkCount, lastCheckedAt: now, nextCheckAt: next, lastErrorCode: code, ...(entry.status === 'NEW' ? { status: 'PENDING' } : {}) };
      } else if (!ok && entry.status === 'CHECKED') {
        // Recontrôle sans verdict : le dernier verdict obtenu reste affiché (daté par `assessedAt`).
        pending += 1;
        data = { checkCount, lastCheckedAt: now, nextCheckAt: next, lastErrorCode: 'RADAR_NO_VERDICT' };
      } else {
        if (ok) assessed += 1;
        else pending += 1;
        data = {
          status: ok ? 'CHECKED' : 'PENDING',
          checkCount,
          lastCheckedAt: now,
          nextCheckAt: next,
          lastErrorCode: ok ? null : 'RADAR_NO_VERDICT',
          assessment: sanitized.assessment as Prisma.InputJsonValue,
          facts: sanitized.facts === null ? Prisma.DbNull : (sanitized.facts as Prisma.InputJsonValue),
          engineVersion: sanitized.engineVersion,
          pairAddress: sanitized.pairAddress,
          dexId: sanitized.dexId,
          poolCreatedAt: sanitized.poolCreatedAt,
          liquidityUsd: sanitized.liquidityUsd,
          name: sanitized.name,
          symbol: sanitized.symbol,
        };
      }
      await this.write(entry, data, errors);
    }
    return { due: due.length, assessed, pending, failed, deferred, expired, errors };
  }

  private async write(entry: { mint: string; checkCount: number }, data: Prisma.RadarEntryUpdateInput, errors: Record<string, number>): Promise<void> {
    try {
      // Garde `checkCount` : une passe concurrente (verrou expiré) n'écrase pas un contrôle plus récent.
      await this.prisma.radarEntry.updateMany({ where: { mint: entry.mint, checkCount: entry.checkCount }, data: data as Prisma.RadarEntryUpdateManyMutationInput });
    } catch (error) {
      bump(errors, errorCode(error));
      this.logger.warn(`Entrée radar non mise à jour (${errorCode(error)})`);
    }
  }
}

/** Colonnes non nulles d'un contrôle différé (paire DexScreener et identité, revalidées). */
function deferredColumns(raw: RadarCheckResult): Prisma.RadarEntryUpdateInput {
  const sanitized = sanitizeCheck(raw);
  if (!sanitized) return {};
  const columns: Prisma.RadarEntryUpdateInput = {};
  if (sanitized.pairAddress !== null) columns.pairAddress = sanitized.pairAddress;
  if (sanitized.dexId !== null) columns.dexId = sanitized.dexId;
  if (sanitized.poolCreatedAt !== null) columns.poolCreatedAt = sanitized.poolCreatedAt;
  if (sanitized.liquidityUsd !== null) columns.liquidityUsd = sanitized.liquidityUsd;
  if (sanitized.name !== null) columns.name = sanitized.name;
  if (sanitized.symbol !== null) columns.symbol = sanitized.symbol;
  return columns;
}

function bump(counts: Record<string, number>, code: string, by = 1): void {
  counts[code] = (counts[code] ?? 0) + by;
}

/** Échecs de sources agrégés par `source:code` (codes seulement, bornés en longueur). */
function countFailures(failures: readonly RadarSourceFailure[] | undefined): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const failure of failures ?? []) {
    const code = String(failure?.code ?? 'UNKNOWN').replace(/[^A-Z0-9_]/gi, '_').slice(0, 48);
    bump(counts, `${failure?.source === 'rugcheck' ? 'rugcheck' : 'dexscreener'}:${code}`);
  }
  return counts;
}
