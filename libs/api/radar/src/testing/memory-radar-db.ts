import { randomUUID } from 'node:crypto';
import { Prisma } from '@raijin/api-prisma';

/**
 * Base en mémoire des tests d'`api-radar` : tables `radarEntry` et `jobRun`, avec les seuls filtres utilisés par
 * les jobs et la route (égalité, `in`, `not`, `lt`, `lte`, `gt`, `gte`, `AND`, `OR`, chemin JSON `equals`), `orderBy` multiple,
 * `take`, `select`, `createMany` (`skipDuplicates`), `jobRun.findFirst`.
 */
type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

function scalar(value: unknown): unknown {
  return value instanceof Date ? value.getTime() : value;
}

function matchField(actual: unknown, condition: unknown): boolean {
  if (condition === null) return actual === null || actual === undefined;
  if (condition instanceof Date || typeof condition !== 'object') return scalar(actual) === scalar(condition);
  if ('path' in (condition as Record<string, unknown>)) {
    // Filtre JSON Prisma (`{ path: ['verdict'], equals }`).
    const { path, equals } = condition as { path: string[]; equals: unknown };
    let value: unknown = actual;
    for (const key of path) value = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
    return value === equals;
  }
  for (const [op, arg] of Object.entries(condition as Record<string, unknown>)) {
    const a = scalar(actual) as number;
    const b = scalar(arg) as number;
    if (op === 'in' && !(arg as unknown[]).map(scalar).includes(scalar(actual))) return false;
    if (op === 'not' && matchField(actual, arg)) return false;
    if (op === 'lt' && !(actual != null && a < b)) return false;
    if (op === 'lte' && !(actual != null && a <= b)) return false;
    if (op === 'gte' && !(actual != null && a >= b)) return false;
    if (op === 'gt' && !(actual != null && a > b)) return false;
  }
  return true;
}

function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === 'AND') return (condition as Where[]).every((part) => matches(row, part));
    if (key === 'OR') return (condition as Where[]).some((part) => matches(row, part));
    return matchField(row[key], condition);
  });
}

function pick(row: Row, select?: Record<string, unknown>): Row {
  return select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])) : { ...row };
}

function normalise(data: Row): Row {
  // `Prisma.DbNull` (valeur opaque) → null.
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]));
}

export class MemoryRadarDb {
  readonly entries: Row[] = [];
  readonly runs: Row[] = [];
  /** Erreur levée par la prochaine écriture `updateMany` de `radarEntry` (panne de base simulée). */
  failNextUpdate: Error | null = null;

  addEntry(data: Row): Row {
    const row = {
      discoveredAt: new Date(),
      discoverySource: 'dexscreener_profile',
      status: 'NEW',
      pairAddress: null,
      dexId: null,
      poolCreatedAt: null,
      liquidityUsd: null,
      name: null,
      symbol: null,
      facts: null,
      assessment: null,
      engineVersion: null,
      checkCount: 0,
      lastCheckedAt: null,
      nextCheckAt: new Date(),
      lastErrorCode: null,
      ...data,
    };
    this.entries.push(row);
    return row;
  }

  entry(mint: string): Row | undefined {
    return this.entries.find((row) => row['mint'] === mint);
  }

  readonly radarEntry = {
    findMany: async (args: { where?: Where; select?: Record<string, unknown>; take?: number; orderBy?: Record<string, 'asc' | 'desc'>[] } = {}) => {
      const rows = this.entries.filter((row) => matches(row, args.where));
      for (const order of [...(args.orderBy ?? [])].reverse()) {
        const [key, direction] = Object.entries(order)[0] as [string, 'asc' | 'desc'];
        rows.sort((left, right) => {
          const a = scalar(left[key]) as number | string;
          const b = scalar(right[key]) as number | string;
          return (a < b ? -1 : a > b ? 1 : 0) * (direction === 'asc' ? 1 : -1);
        });
      }
      return rows.slice(0, args.take ?? Infinity).map((row) => pick(row, args.select));
    },
    count: async (args: { where?: Where } = {}) => this.entries.filter((row) => matches(row, args.where)).length,
    createMany: async (args: { data: Row[]; skipDuplicates?: boolean }) => {
      let count = 0;
      for (const data of args.data) {
        if (this.entry(data['mint'] as string)) {
          if (!args.skipDuplicates) throw new Error('P2002');
          continue;
        }
        this.addEntry(data);
        count += 1;
      }
      return { count };
    },
    updateMany: async (args: { where: Where; data: Row }) => {
      const error = this.failNextUpdate;
      if (error && args.where['mint']) {
        this.failNextUpdate = null;
        throw error;
      }
      const rows = this.entries.filter((row) => matches(row, args.where));
      for (const row of rows) Object.assign(row, normalise(args.data));
      return { count: rows.length };
    },
    deleteMany: async (args: { where: Where }) => {
      const kept = this.entries.filter((row) => !matches(row, args.where));
      const count = this.entries.length - kept.length;
      this.entries.splice(0, this.entries.length, ...kept);
      return { count };
    },
  };

  readonly jobRun = {
    findFirst: async (args: { where?: Where; orderBy?: Record<string, 'asc' | 'desc'>; select?: Record<string, unknown> } = {}) => {
      const rows = this.runs.filter((row) => matches(row, args.where));
      const [key, direction] = (Object.entries(args.orderBy ?? {})[0] ?? ['startedAt', 'desc']) as [string, 'asc' | 'desc'];
      rows.sort((left, right) => {
        const a = scalar(left[key]) as number;
        const b = scalar(right[key]) as number;
        return (a < b ? -1 : a > b ? 1 : 0) * (direction === 'asc' ? 1 : -1);
      });
      return rows[0] ? pick(rows[0], args.select) : null;
    },
    create: async (args: { data: Row; select?: Record<string, unknown> }) => {
      const row = { id: randomUUID(), startedAt: new Date(), status: 'RUNNING', ...args.data };
      this.runs.push(row);
      return pick(row, args.select);
    },
    update: async (args: { where: { id: string }; data: Row }) => {
      const row = this.runs.find((candidate) => candidate['id'] === args.where.id);
      if (row) Object.assign(row, normalise(args.data));
      return row;
    },
  };
}
