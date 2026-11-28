import {
  BOT_DEFAULT_LANG,
  BOT_GROUP_ANALYSES_PER_HOUR,
  BOT_LINK_CODE_TTL_SECONDS,
  BOT_UNLINKED_ANALYSES_PER_DAY,
  botLangFromLanguageCode,
  type ApiErrorCode,
  type AnalysisResult,
  type BotAccount,
  type BotAccountUpdateRequest,
  type BotAccountUpsertRequest,
  type BotAlertClaimRequest,
  type BotAlertClaimResponse,
  type BotAlertDelivery,
  type BotAlertResultRequest,
  type BotChat,
  type BotChatUpsertRequest,
  type BotLinkPreviewResponse,
  type BotLinkRequest,
  type BotLinkResponse,
  type BotProductEvent,
  type BotScanRequest,
  type BotScanResponse,
  type Plan,
  type Watch,
  type WatchListResponse,
} from '@raijin/shared-contracts';
import { makeBotAnalysis, makeBotQuota } from '@raijin/bot-util';
import { RaijinApiError, type OgImage, type RaijinApi } from '../api/raijin-api';

/** PNG minimal (signature + en-tête) servant d'image OG factice. */
export const FAKE_OG_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);

/** Bail d'une livraison réclamée (comme l'API : 5 min, puis de nouveau réclamable). */
export const FAKE_ALERT_LEASE_MS = 5 * 60_000;

const WATCH_LIMITS: Readonly<Record<Plan, number>> = { FREE: 3, PRO: 50 };
type FakeMethod = keyof RaijinApi;

interface LinkCodeGrant {
  readonly plan: Plan;
  readonly trialActive: boolean;
  /** E-mail masqué du compte Raijin lié (comme l'API : `g•••••y@domaine`) ; défaut `u••••r@raijinshield.com`. */
  readonly maskedEmail?: string;
}

/**
 * Faux `RaijinApi` en mémoire (tests de `bot-feature` et `apps/bot`, démonstration `fake`) qui imite
 * les règles de l'API : quota de 5 analyses par jour pour un compte non lié, codes de liaison à usage
 * unique, comptes liés requis pour les suivis, alertes Telegram actives à la liaison (D3), boîte
 * d'envoi des alertes avec résultat `blocked` qui coupe les alertes. Aucun appel réseau.
 */
export class FakeRaijinApi implements RaijinApi {
  readonly accounts = new Map<string, BotAccount>();
  readonly chats = new Map<string, BotChat>();
  readonly events: BotProductEvent[] = [];
  readonly calls: { method: FakeMethod; args: unknown[] }[] = [];
  readonly alertResults: { id: string; result: BotAlertResultRequest }[] = [];
  ogImage: OgImage | null = { png: FAKE_OG_PNG, etag: '"og-v1"' };

  private readonly linkCodes = new Map<string, LinkCodeGrant>();
  private readonly analyses = new Map<string, AnalysisResult | ApiErrorCode>();
  private readonly watches = new Map<string, Watch[]>();
  private readonly usage = new Map<string, number>();
  private readonly deliveries: { delivery: BotAlertDelivery; availableAt: number; leasedUntil: number | null; done?: boolean }[] = [];
  private readonly failures = new Map<FakeMethod, RaijinApiError[]>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Code de liaison émis par l'app (`POST telegram/link-code`). */
  issueLinkCode(code: string, grant: LinkCodeGrant = { plan: 'FREE', trialActive: false }): void {
    this.linkCodes.set(code, grant);
  }

  /** Résultat ou erreur de l'analyse d'un mint (par défaut : Prudence). */
  setAnalysis(mint: string, result: AnalysisResult | ApiErrorCode): void {
    this.analyses.set(mint, result);
  }

  /** Livraisons pas encore terminées (ni `sent`, ni `blocked`, ni `failed`). */
  openDeliveries(): number {
    return this.deliveries.filter((entry) => !entry.done).length;
  }

  /** Livraison d'alerte due à `availableAt` (ms), comme la boîte d'envoi de l'API. */
  enqueueDelivery(delivery: BotAlertDelivery, availableAt: number = this.now()): void {
    this.deliveries.push({ delivery, availableAt, leasedUntil: null });
  }

  /** La prochaine invocation de `method` échoue avec `error`. */
  failNext(method: FakeMethod, error: RaijinApiError): void {
    this.failures.set(method, [...(this.failures.get(method) ?? []), error]);
  }

  async upsertAccount(telegramUserId: string, body: BotAccountUpsertRequest): Promise<BotAccount> {
    this.enter('upsertAccount', telegramUserId, body);
    const existing = this.accounts.get(telegramUserId);
    if (existing) return existing;
    const account: BotAccount = { telegramUserId, lang: botLangFromLanguageCode(body.languageCode), linked: false, plan: null, trialActive: false, alertsEnabled: false };
    this.accounts.set(telegramUserId, account);
    return account;
  }

  async updateAccount(telegramUserId: string, body: BotAccountUpdateRequest): Promise<BotAccount> {
    this.enter('updateAccount', telegramUserId, body);
    const account = this.accounts.get(telegramUserId) ?? (await this.upsertAccount(telegramUserId, {}));
    if (body.alertsEnabled !== undefined && !account.linked) throw new RaijinApiError(403, 'BOT_ACCOUNT_NOT_LINKED');
    const updated = { ...account, ...body };
    this.accounts.set(telegramUserId, updated);
    return updated;
  }

  async forgetAccount(telegramUserId: string): Promise<void> {
    this.enter('forgetAccount', telegramUserId);
    // Comme l'API : le compte Telegram disparaît ; les suivis du compte Raijin, eux, restent dans l'app.
    this.accounts.delete(telegramUserId);
  }

  async previewLink(body: BotLinkRequest): Promise<BotLinkPreviewResponse> {
    this.enter('previewLink', body);
    const grant = this.linkCodes.get(body.code);
    if (!grant) throw new RaijinApiError(400, 'BOT_LINK_CODE_INVALID');
    if (this.accounts.get(body.telegramUserId)?.linked) throw new RaijinApiError(409, 'BOT_ACCOUNT_ALREADY_LINKED');
    return { maskedEmail: grant.maskedEmail ?? 'u••••r@raijinshield.com', expiresAt: new Date(this.now() + BOT_LINK_CODE_TTL_SECONDS * 1000).toISOString() };
  }

  async link(body: BotLinkRequest): Promise<BotLinkResponse> {
    this.enter('link', body);
    const grant = this.linkCodes.get(body.code);
    if (!grant) throw new RaijinApiError(400, 'BOT_LINK_CODE_INVALID');
    const account = this.accounts.get(body.telegramUserId) ?? (await this.upsertAccount(body.telegramUserId, {}));
    if (account.linked) throw new RaijinApiError(409, 'BOT_ACCOUNT_ALREADY_LINKED');
    this.linkCodes.delete(body.code);
    const linked: BotAccount = { ...account, linked: true, plan: grant.plan, trialActive: grant.trialActive, alertsEnabled: true };
    this.accounts.set(body.telegramUserId, linked);
    return { ...linked, maskedEmail: grant.maskedEmail ?? 'u••••r@raijinshield.com' };
  }

  async unlink(telegramUserId: string): Promise<void> {
    this.enter('unlink', telegramUserId);
    const account = this.accounts.get(telegramUserId);
    if (account) this.accounts.set(telegramUserId, { ...account, linked: false, plan: null, trialActive: false, alertsEnabled: false });
  }

  async scan(body: BotScanRequest): Promise<BotScanResponse> {
    this.enter('scan', body);
    const account = this.accounts.get(body.telegramUserId) ?? (await this.upsertAccount(body.telegramUserId, {}));
    const limit = account.linked ? (account.plan === 'PRO' ? null : 10) : BOT_UNLINKED_ANALYSES_PER_DAY;
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const key = `${body.telegramUserId}:${day}`;
    const used = this.usage.get(key) ?? 0;
    if (limit !== null && used >= limit) throw new RaijinApiError(429, 'QUOTA_EXCEEDED');
    const result = this.analyses.get(body.mint) ?? makeBotAnalysis({ mint: body.mint, verdict: 'warn' });
    if (typeof result === 'string') throw new RaijinApiError(result === 'TOKEN_NOT_FOUND' ? 404 : 422, result);
    this.usage.set(key, used + 1);
    const quota = makeBotQuota({
      subject: account.linked ? 'user' : 'telegram',
      plan: account.plan,
      limit,
      used: used + 1,
      remaining: limit === null ? null : limit - used - 1,
      resetsAt: `${new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString()}`,
    });
    return { analysis: result, quota, account };
  }

  async listWatches(telegramUserId: string): Promise<WatchListResponse> {
    this.enter('listWatches', telegramUserId);
    const account = this.linkedAccount(telegramUserId);
    const items = this.watches.get(telegramUserId) ?? [];
    const plan = account.plan ?? 'FREE';
    return {
      items,
      limits: { plan, trialActive: account.trialActive, maxActiveWatches: WATCH_LIMITS[plan], pushAlerts: plan === 'PRO', alertHistoryDays: plan === 'PRO' ? 90 : 7 },
      activeCount: items.length,
      pausedCount: 0,
    };
  }

  async addWatch(telegramUserId: string, mint: string): Promise<{ watch: Watch; created: boolean }> {
    this.enter('addWatch', telegramUserId, mint);
    const account = this.linkedAccount(telegramUserId);
    const items = this.watches.get(telegramUserId) ?? [];
    const existing = items.find((watch) => watch.mint === mint);
    if (existing) return { watch: existing, created: false };
    if (items.length >= WATCH_LIMITS[account.plan ?? 'FREE']) throw new RaijinApiError(403, 'WATCH_LIMIT_REACHED');
    const analysis = this.analyses.get(mint);
    const watch: Watch = {
      id: `00000000-0000-4000-8000-${String(items.length + 1).padStart(12, '0')}`,
      mint,
      token: typeof analysis === 'object' ? analysis.token : null,
      status: 'active',
      pausedReason: null,
      lastVerdict: typeof analysis === 'object' ? analysis.verdict : null,
      lastCheckedAt: null,
      unreadAlerts: 0,
      createdAt: new Date(this.now()).toISOString(),
    };
    this.watches.set(telegramUserId, [...items, watch]);
    return { watch, created: true };
  }

  async removeWatch(telegramUserId: string, mint: string): Promise<void> {
    this.enter('removeWatch', telegramUserId, mint);
    this.linkedAccount(telegramUserId);
    const items = this.watches.get(telegramUserId) ?? [];
    if (!items.some((watch) => watch.mint === mint)) throw new RaijinApiError(404, 'WATCH_NOT_FOUND');
    this.watches.set(telegramUserId, items.filter((watch) => watch.mint !== mint));
  }

  async upsertChat(chatId: string, body: BotChatUpsertRequest): Promise<BotChat> {
    this.enter('upsertChat', chatId, body);
    const existing = this.chats.get(chatId);
    const chat: BotChat = {
      chatId,
      type: body.type,
      status: body.status ?? existing?.status ?? 'member',
      lang: body.lang ?? existing?.lang ?? BOT_DEFAULT_LANG,
      autoscan: body.autoscan ?? existing?.autoscan ?? false,
      analysesPerHour: existing?.analysesPerHour ?? BOT_GROUP_ANALYSES_PER_HOUR,
    };
    this.chats.set(chatId, chat);
    return chat;
  }

  async sendEvent(event: BotProductEvent): Promise<void> {
    this.enter('sendEvent', event);
    this.events.push(event);
  }

  async claimAlertDeliveries(body: BotAlertClaimRequest): Promise<BotAlertClaimResponse> {
    this.enter('claimAlertDeliveries', body);
    const now = this.now();
    const due = this.deliveries
      .filter((entry) => !entry.done && entry.availableAt <= now && (entry.leasedUntil === null || entry.leasedUntil <= now))
      .slice(0, body.limit);
    for (const entry of due) entry.leasedUntil = now + FAKE_ALERT_LEASE_MS;
    return { deliveries: due.map((entry) => entry.delivery) };
  }

  async reportAlertResult(deliveryId: string, body: BotAlertResultRequest): Promise<void> {
    this.enter('reportAlertResult', deliveryId, body);
    this.alertResults.push({ id: deliveryId, result: body });
    const entry = this.deliveries.find((candidate) => candidate.delivery.id === deliveryId);
    if (!entry) throw new RaijinApiError(404, 'NOT_FOUND');
    if (entry.done) return;
    if (body.status === 'retry') {
      entry.leasedUntil = null;
      entry.availableAt = this.now() + body.retryAfterSeconds * 1000;
      return;
    }
    entry.done = true;
    if (body.status === 'blocked') {
      const account = this.accounts.get(entry.delivery.telegramUserId);
      if (account) this.accounts.set(account.telegramUserId, { ...account, alertsEnabled: false });
    }
  }

  async fetchOgImage(mint: string): Promise<OgImage | null> {
    this.enter('fetchOgImage', mint);
    return this.ogImage;
  }

  private linkedAccount(telegramUserId: string): BotAccount {
    const account = this.accounts.get(telegramUserId);
    if (!account?.linked) throw new RaijinApiError(403, 'BOT_ACCOUNT_NOT_LINKED');
    return account;
  }

  private enter(method: FakeMethod, ...args: unknown[]): void {
    this.calls.push({ method, args });
    const queued = this.failures.get(method);
    const failure = queued?.shift();
    if (failure) throw failure;
  }
}
