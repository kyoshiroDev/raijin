import {
  BOT_INTERNAL_ROUTE_PREFIX,
  BOT_SERVICE_AUTH_SCHEME,
  apiErrorSchema,
  botAccountSchema,
  botLinkPreviewResponseSchema,
  botLinkResponseSchema,
  botAccountUpdateRequestSchema,
  botAccountUpsertRequestSchema,
  botAlertClaimRequestSchema,
  botAlertClaimResponseSchema,
  botAlertResultRequestSchema,
  botChatSchema,
  botChatUpsertRequestSchema,
  botLinkRequestSchema,
  botProductEventSchema,
  botScanRequestSchema,
  botScanResponseSchema,
  botWatchRequestSchema,
  mintAddressSchema,
  telegramChatIdSchema,
  telegramUserIdSchema,
  watchListResponseSchema,
  watchSchema,
  type ApiErrorCode,
  type BotAccount,
  type BotAccountUpdateRequest,
  type BotAccountUpsertRequest,
  type BotAlertClaimRequest,
  type BotAlertClaimResponse,
  type BotAlertResultRequest,
  type BotChat,
  type BotChatUpsertRequest,
  type BotLinkPreviewResponse,
  type BotLinkRequest,
  type BotLinkResponse,
  type BotProductEvent,
  type BotScanRequest,
  type BotScanResponse,
  type Watch,
  type WatchListResponse,
} from '@raijin/shared-contracts';
import { normalizeBaseUrl } from '@raijin/bot-util';
import * as z from 'zod';
import type { SecretValue } from '../config/secret-value';
import { RaijinApiError, type OgImage, type RaijinApi } from './raijin-api';

/** Taille maximale d'une réponse JSON lue (une analyse complète pèse quelques dizaines de ko). */
const MAX_JSON_BYTES = 512 * 1024;
/** Taille maximale de l'image OG (1200 × 630 PNG). */
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]{1,128}"$/;
const uuidSchema = z.uuid();

export interface HttpRaijinApiClientOptions {
  /** URL interne de l'API, se terminant par `/api/v1` (`RAIJIN_API_INTERNAL_URL`). */
  readonly baseUrl: string;
  readonly serviceToken: SecretValue;
  readonly timeoutMs: number;
  /** `fetch` injecté (faux serveur dans les tests) ; `globalThis.fetch` par défaut. */
  readonly fetch?: typeof fetch;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

function statusCode(status: number): ApiErrorCode {
  if (status === 400) return 'VALIDATION_ERROR';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 503) return 'UPSTREAM_UNAVAILABLE';
  return 'INTERNAL_ERROR';
}

function retryAfter(response: Response): number | null {
  const value = Number.parseInt(response.headers.get('retry-after') ?? '', 10);
  return Number.isFinite(value) && value >= 0 ? Math.min(value, 3600) : null;
}

/**
 * Client HTTP des routes internes : `Authorization: Bearer <BOT_SERVICE_TOKEN>`, délai borné, aucune
 * redirection suivie (le jeton ne part jamais ailleurs), requêtes et réponses validées par les
 * contrats Zod. Toute réponse non conforme est rejetée (`INVALID_RESPONSE`).
 */
export class HttpRaijinApiClient implements RaijinApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HttpRaijinApiClientOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async upsertAccount(telegramUserId: string, body: BotAccountUpsertRequest): Promise<BotAccount> {
    return this.json('PUT', ['accounts', this.userId(telegramUserId)], botAccountSchema, this.valid(botAccountUpsertRequestSchema, body));
  }

  async updateAccount(telegramUserId: string, body: BotAccountUpdateRequest): Promise<BotAccount> {
    return this.json('PATCH', ['accounts', this.userId(telegramUserId)], botAccountSchema, this.valid(botAccountUpdateRequestSchema, body));
  }

  async forgetAccount(telegramUserId: string): Promise<void> {
    await this.request('DELETE', ['accounts', this.userId(telegramUserId)]);
  }

  async previewLink(body: BotLinkRequest): Promise<BotLinkPreviewResponse> {
    return this.json('POST', ['links', 'preview'], botLinkPreviewResponseSchema, this.valid(botLinkRequestSchema, body));
  }

  async link(body: BotLinkRequest): Promise<BotLinkResponse> {
    return this.json('POST', ['links'], botLinkResponseSchema, this.valid(botLinkRequestSchema, body));
  }

  async unlink(telegramUserId: string): Promise<void> {
    await this.request('DELETE', ['links', this.userId(telegramUserId)]);
  }

  async scan(body: BotScanRequest): Promise<BotScanResponse> {
    return this.json('POST', ['scans'], botScanResponseSchema, this.valid(botScanRequestSchema, body));
  }

  async listWatches(telegramUserId: string): Promise<WatchListResponse> {
    return this.json('GET', ['accounts', this.userId(telegramUserId), 'watches'], watchListResponseSchema);
  }

  async addWatch(telegramUserId: string, mint: string): Promise<{ watch: Watch; created: boolean }> {
    const response = await this.request('POST', ['accounts', this.userId(telegramUserId), 'watches'], this.valid(botWatchRequestSchema, { mint }));
    return { watch: await this.parse(response, watchSchema), created: response.status === 201 };
  }

  async removeWatch(telegramUserId: string, mint: string): Promise<void> {
    await this.request('DELETE', ['accounts', this.userId(telegramUserId), 'watches', this.mint(mint)]);
  }

  async upsertChat(chatId: string, body: BotChatUpsertRequest): Promise<BotChat> {
    const id = this.valid(telegramChatIdSchema, chatId);
    return this.json('PUT', ['chats', id], botChatSchema, this.valid(botChatUpsertRequestSchema, body));
  }

  async sendEvent(event: BotProductEvent): Promise<void> {
    await this.request('POST', ['events'], this.valid(botProductEventSchema, event));
  }

  async claimAlertDeliveries(body: BotAlertClaimRequest): Promise<BotAlertClaimResponse> {
    return this.json('POST', ['alert-deliveries', 'claim'], botAlertClaimResponseSchema, this.valid(botAlertClaimRequestSchema, body));
  }

  async reportAlertResult(deliveryId: string, body: BotAlertResultRequest): Promise<void> {
    const id = this.valid(uuidSchema, deliveryId);
    await this.request('POST', ['alert-deliveries', id, 'result'], this.valid(botAlertResultRequestSchema, body));
  }

  /** `GET …/og/<mint>.png` : route publique de l'API, appelée sur l'URL interne et **sans** jeton. */
  async fetchOgImage(mint: string): Promise<OgImage | null> {
    const url = `${this.baseUrl}/og/${encodeURIComponent(this.mint(mint))}.png`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(this.options.timeoutMs) });
    } catch {
      return null;
    }
    const type = response.headers.get('content-type') ?? '';
    if (response.status !== 200 || !type.startsWith('image/png')) return null;
    const png = new Uint8Array(await response.arrayBuffer());
    if (png.length === 0 || png.length > MAX_IMAGE_BYTES) return null;
    const etag = response.headers.get('etag');
    return { png, etag: etag && ETAG.test(etag) ? etag : null };
  }

  private userId(value: string): string {
    return this.valid(telegramUserIdSchema, value);
  }

  private mint(value: string): string {
    return this.valid(mintAddressSchema, value);
  }

  private valid<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new RaijinApiError(0, 'INVALID_REQUEST');
    return parsed.data;
  }

  private async json<T extends z.ZodType>(method: Method, path: readonly string[], schema: T, body?: unknown): Promise<z.output<T>> {
    return this.parse(await this.request(method, path, body), schema);
  }

  private async parse<T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> {
    const text = await response.text();
    if (text.length > MAX_JSON_BYTES) throw new RaijinApiError(response.status, 'INVALID_RESPONSE');
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new RaijinApiError(response.status, 'INVALID_RESPONSE');
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new RaijinApiError(response.status, 'INVALID_RESPONSE');
    return parsed.data;
  }

  private async request(method: Method, path: readonly string[], body?: unknown): Promise<Response> {
    const url = `${this.baseUrl}/${BOT_INTERNAL_ROUTE_PREFIX}/${path.map(encodeURIComponent).join('/')}`;
    const headers: Record<string, string> = {
      authorization: `${BOT_SERVICE_AUTH_SCHEME} ${this.options.serviceToken.reveal()}`,
      accept: 'application/json',
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
      throw new RaijinApiError(0, name === 'TimeoutError' || name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR');
    }
    if (response.ok) return response;
    throw await this.toError(response);
  }

  private async toError(response: Response): Promise<RaijinApiError> {
    let code: ApiErrorCode = statusCode(response.status);
    try {
      const text = await response.text();
      const parsed = text.length <= MAX_JSON_BYTES ? apiErrorSchema.safeParse(JSON.parse(text)) : null;
      if (parsed?.success) code = parsed.data.code;
    } catch {
      // Corps absent ou non JSON : code déduit du statut.
    }
    return new RaijinApiError(response.status, code, response.status === 429 || response.status === 503 ? retryAfter(response) : null);
  }
}
