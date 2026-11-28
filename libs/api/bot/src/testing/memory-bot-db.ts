/**
 * Base en mémoire pour les tests d'`api-bot` : seules les requêtes Prisma utilisées par la lib sont émulées.
 * `$transaction` restaure l'état si le rappel lève (comme un ROLLBACK). Jamais utilisée hors des tests.
 */
export interface MemoryUser {
  id: string;
  plan: 'FREE' | 'PRO';
  trialStatus: string;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  trialEndScreenSeenAt: Date | null;
  email: string;
  emailVerifiedAt: Date | null;
  proGrantedUntil: Date | null;
  suspendedAt: Date | null;
}

interface AccountRow {
  telegramUserId: bigint;
  userId: string | null;
  lang: 'en' | 'fr';
  langExplicit: boolean;
  alertsEnabled: boolean;
  linkedAt: Date | null;
  blockedAt: Date | null;
  refCode: string | null;
  lastSeenAt: Date;
}

interface LinkCodeRow {
  id: string;
  userId: string;
  codeHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

interface ChatRow {
  chatId: bigint;
  type: string;
  status: string;
  lang: string;
  autoscan: boolean;
  analysesPerHour: number;
  addedAt: Date;
  leftAt: Date | null;
}

type Where = Record<string, unknown>;

export interface MemoryAlertRow {
  id: string;
  userId: string;
  mint: string;
  type: string;
  severity: 'warn' | 'danger';
  payload: unknown;
  token: unknown;
  readAt: Date | null;
  createdAt: Date;
}

export interface MemoryDeliveryRow {
  id: string;
  alertId: string;
  telegramUserId: bigint;
  delayed: boolean;
  status: 'pending' | 'sent' | 'blocked' | 'failed';
  availableAt: Date;
  leaseUntil: Date | null;
  attempts: number;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const time = (value: unknown) => (value instanceof Date ? value.getTime() : value);

/** Filtre Prisma réduit : égalité, `null`, `Date`, `lt`/`lte`/`gt`/`gte`/`in`, `OR`. */
function matchValue(value: unknown, condition: unknown): boolean {
  if (condition === null) return value === null || value === undefined;
  if (condition instanceof Date) return value instanceof Date && value.getTime() === condition.getTime();
  if (typeof condition === 'object') {
    for (const [op, arg] of Object.entries(condition as Record<string, unknown>)) {
      const v = time(value) as number;
      const a = time(arg) as number;
      if (op === 'lt' && !(value !== null && v < a)) return false;
      if (op === 'lte' && !(value !== null && v <= a)) return false;
      if (op === 'gt' && !(value !== null && v > a)) return false;
      if (op === 'gte' && !(value !== null && v >= a)) return false;
      if (op === 'in' && !(arg as unknown[]).includes(value)) return false;
    }
    return true;
  }
  return value === condition;
}

function matchRow(row: object, where: Where = {}): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === 'OR') return (condition as Where[]).some((part) => matchRow(row, part));
    return matchValue((row as Record<string, unknown>)[key], condition);
  });
}

export class UniqueViolation extends Error {
  readonly code = 'P2002';
}

export class MemoryBotDb {
  users = new Map<string, MemoryUser>();
  accounts = new Map<bigint, AccountRow>();
  codes: LinkCodeRow[] = [];
  chats = new Map<bigint, ChatRow>();
  events: Array<{ type: string; userId: string | null; properties: unknown }> = [];
  audits: Array<{ action: string; userId: string | null; metadata?: unknown }> = [];
  watches: Array<{ id: string; userId: string; mint: string }> = [];
  alerts: MemoryAlertRow[] = [];
  deliveries: MemoryDeliveryRow[] = [];
  /** Appels Prisma de la boîte d'envoi (tests de concurrence). */
  deliveryUpdates = 0;
  private seq = 0;

  addUser(user: Partial<MemoryUser> & { id: string }): MemoryUser {
    const row: MemoryUser = {
      plan: 'FREE',
      trialStatus: 'NONE',
      trialStartedAt: null,
      trialEndsAt: null,
      trialEndScreenSeenAt: null,
      email: `${user.id.slice(-4)}@exemple.fr`,
      emailVerifiedAt: new Date('2026-11-01T00:00:00.000Z'),
      proGrantedUntil: null,
      suspendedAt: null,
      ...user,
    };
    this.users.set(row.id, row);
    return row;
  }

  private withUser(row: AccountRow) {
    return { ...row, user: row.userId ? (this.users.get(row.userId) ?? null) : null };
  }

  private accountMatches(row: AccountRow, where: Where): boolean {
    if (where['telegramUserId'] !== undefined && row.telegramUserId !== where['telegramUserId']) return false;
    if (where['userId'] !== undefined && row.userId !== where['userId']) return false;
    if (where['blockedAt'] === null && row.blockedAt !== null) return false;
    const not = where['NOT'] as Where | undefined;
    if (not && not['telegramUserId'] !== undefined && row.telegramUserId === not['telegramUserId']) return false;
    return true;
  }

  private assertUniqueUser(row: AccountRow): void {
    if (!row.userId) return;
    for (const other of this.accounts.values()) {
      if (other.telegramUserId !== row.telegramUserId && other.userId === row.userId) throw new UniqueViolation('TelegramAccount_userId_key');
    }
  }

  readonly telegramAccount = {
    findUnique: async ({ where }: { where: Where }) => {
      const row = [...this.accounts.values()].find((candidate) => this.accountMatches(candidate, where));
      return row ? this.withUser(row) : null;
    },
    upsert: async ({ where, create, update }: { where: { telegramUserId: bigint }; create: Partial<AccountRow>; update: Partial<AccountRow> }) => {
      const existing = this.accounts.get(where.telegramUserId);
      if (existing) {
        const next = { ...existing, ...update };
        this.assertUniqueUser(next);
        this.accounts.set(where.telegramUserId, next);
        return this.withUser(next);
      }
      const row: AccountRow = {
        telegramUserId: where.telegramUserId,
        userId: null,
        lang: 'en',
        langExplicit: false,
        alertsEnabled: true,
        linkedAt: null,
        blockedAt: null,
        refCode: null,
        lastSeenAt: new Date(),
        ...create,
      } as AccountRow;
      this.assertUniqueUser(row);
      this.accounts.set(row.telegramUserId, row);
      return this.withUser(row);
    },
    update: async ({ where, data }: { where: { telegramUserId: bigint }; data: Partial<AccountRow> }) => {
      const existing = this.accounts.get(where.telegramUserId);
      if (!existing) throw new Error('P2025');
      const next = { ...existing, ...data };
      this.accounts.set(where.telegramUserId, next);
      return this.withUser(next);
    },
    updateMany: async ({ where, data }: { where: Where; data: Partial<AccountRow> }) => {
      let count = 0;
      for (const [key, row] of this.accounts) {
        if (!this.accountMatches(row, where)) continue;
        this.accounts.set(key, { ...row, ...data });
        count += 1;
      }
      return { count };
    },
    /** Filtre générique (`matchRow`) ; livraisons d'alertes supprimées en cascade, comme la contrainte de la base. */
    deleteMany: async ({ where }: { where?: Where }) => {
      let count = 0;
      for (const [key, row] of [...this.accounts]) {
        if (!matchRow(row, where)) continue;
        this.accounts.delete(key);
        this.deliveries = this.deliveries.filter((delivery) => delivery.telegramUserId !== key);
        count += 1;
      }
      return { count };
    },
  };

  readonly telegramLinkCode = {
    findUnique: async ({ where }: { where: { codeHash: string } }) => {
      const row = this.codes.find((code) => code.codeHash === where.codeHash);
      const user = row ? this.users.get(row.userId) : undefined;
      return row ? { ...row, user: { suspendedAt: user?.suspendedAt ?? null, email: user?.email ?? '' } } : null;
    },
    updateMany: async ({ where, data }: { where: { id: string; usedAt: null }; data: Partial<LinkCodeRow> }) => {
      const row = this.codes.find((code) => code.id === where.id && code.usedAt === null);
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
    upsert: async ({ where, create, update }: { where: { userId: string }; create: Omit<LinkCodeRow, 'id' | 'usedAt'>; update: Partial<LinkCodeRow> }) => {
      const existing = this.codes.find((code) => code.userId === where.userId);
      if (existing) return Object.assign(existing, update);
      const row: LinkCodeRow = { id: `code-${++this.seq}`, usedAt: null, ...create };
      this.codes.push(row);
      return row;
    },
    deleteMany: async ({ where }: { where: Where }) => {
      const before = this.codes.length;
      const cutoffOf = (key: string) => {
        const or = where['OR'] as Array<Record<string, { lt: Date }>> | undefined;
        return or?.find((clause) => clause[key])?.[key]?.lt;
      };
      this.codes = this.codes.filter((code) => {
        if (where['userId'] !== undefined) return code.userId !== where['userId'];
        const expired = cutoffOf('expiresAt');
        const used = cutoffOf('usedAt');
        return !((expired && code.expiresAt < expired) || (used && code.usedAt && code.usedAt < used));
      });
      return { count: before - this.codes.length };
    },
  };

  readonly telegramChat = {
    findUnique: async ({ where }: { where: { chatId: bigint } }) => this.chats.get(where.chatId) ?? null,
    create: async ({ data }: { data: Partial<ChatRow> & Pick<ChatRow, 'chatId' | 'type'> }) => {
      const row: ChatRow = { status: 'member', lang: 'en', autoscan: false, leftAt: null, analysesPerHour: 20, addedAt: new Date(), ...data };
      this.chats.set(row.chatId, row);
      return row;
    },
    update: async ({ where, data }: { where: { chatId: bigint }; data: Partial<ChatRow> }) => {
      const row = { ...(this.chats.get(where.chatId) as ChatRow), ...data };
      this.chats.set(where.chatId, row);
      return row;
    },
  };

  readonly telegramAlertDelivery = {
    findMany: async ({ where, take }: { where?: Where; take?: number }) =>
      this.deliveries
        .filter((row) => matchRow(row, where))
        .sort((a, b) => a.availableAt.getTime() - b.availableAt.getTime() || a.id.localeCompare(b.id))
        .slice(0, take)
        .map((row) => {
          const account = this.accounts.get(row.telegramUserId);
          const alert = this.alerts.find((candidate) => candidate.id === row.alertId);
          // Copies : une réclamation concurrente ne voit pas les écritures de l'autre après sa lecture.
          return {
            ...row,
            alert: alert ? { ...alert } : null,
            account: account ? { ...account, user: account.userId ? { ...(this.users.get(account.userId) ?? {}) } : null } : null,
          };
        }),
    findUnique: async ({ where }: { where: { id: string } }) => {
      const row = this.deliveries.find((candidate) => candidate.id === where.id);
      return row ? { ...row } : null;
    },
    updateMany: async ({ where, data }: { where: Where; data: Record<string, unknown> }) => {
      this.deliveryUpdates += 1;
      let count = 0;
      for (const row of this.deliveries) {
        if (!matchRow(row, where)) continue;
        for (const [key, value] of Object.entries(data)) {
          const increment = value && typeof value === 'object' && 'increment' in value ? (value as { increment: number }).increment : null;
          (row as unknown as Record<string, unknown>)[key] = increment !== null ? Number((row as unknown as Record<string, number>)[key] ?? 0) + increment : value;
        }
        count += 1;
      }
      return { count };
    },
    count: async ({ where }: { where?: Where }) => this.deliveries.filter((row) => matchRow(row, where)).length,
    deleteMany: async ({ where }: { where?: Where }) => {
      const before = this.deliveries.length;
      this.deliveries = this.deliveries.filter((row) => !matchRow(row, where));
      return { count: before - this.deliveries.length };
    },
  };

  readonly productEvent = {
    create: async ({ data }: { data: { type: string; userId: string | null; properties: unknown } }) => {
      this.events.push(data);
      return data;
    },
  };

  readonly watch = {
    findUnique: async ({ where }: { where: { userId_mint: { userId: string; mint: string } } }) =>
      this.watches.find((watch) => watch.userId === where.userId_mint.userId && watch.mint === where.userId_mint.mint) ?? null,
  };

  async $transaction<T>(input: ((tx: this) => Promise<T>) | Array<Promise<unknown>>): Promise<T | unknown[]> {
    if (Array.isArray(input)) return Promise.all(input);
    const snapshot = {
      accounts: new Map([...this.accounts].map(([key, row]) => [key, { ...row }])),
      codes: this.codes.map((code) => ({ ...code })),
      deliveries: this.deliveries.map((row) => ({ ...row })),
    };
    try {
      return await input(this);
    } catch (error) {
      this.accounts = snapshot.accounts;
      this.codes = snapshot.codes;
      this.deliveries = snapshot.deliveries;
      throw error;
    }
  }
}
