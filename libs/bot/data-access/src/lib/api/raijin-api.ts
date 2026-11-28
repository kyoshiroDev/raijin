import type {
  ApiErrorCode,
  BotAccount,
  BotAccountUpdateRequest,
  BotAccountUpsertRequest,
  BotAlertClaimRequest,
  BotAlertClaimResponse,
  BotAlertResultRequest,
  BotChat,
  BotChatUpsertRequest,
  BotLinkPreviewResponse,
  BotLinkRequest,
  BotLinkResponse,
  BotProductEvent,
  BotScanRequest,
  BotScanResponse,
  Watch,
  WatchListResponse,
} from '@raijin/shared-contracts';

/**
 * Port des routes internes de l'API (`/api/v1/internal/bot/*`, docs/BOT.md §4). Implémenté par
 * `HttpRaijinApiClient` (production) et `FakeRaijinApi` (tests, démonstration `fake`). Le bot
 * n'accède jamais à la base ni aux sources Solana : tout passe par ce port.
 */
export interface RaijinApi {
  upsertAccount(telegramUserId: string, body: BotAccountUpsertRequest): Promise<BotAccount>;
  updateAccount(telegramUserId: string, body: BotAccountUpdateRequest): Promise<BotAccount>;
  /** `/forget` : efface les données Telegram de l'utilisateur côté API (idempotent). */
  forgetAccount(telegramUserId: string): Promise<void>;
  /** `/start link_<code>` : e-mail masqué du compte à relier, **sans consommer** le code (confirmation d'abord). */
  previewLink(body: BotLinkRequest): Promise<BotLinkPreviewResponse>;
  /** Bouton « Confirmer » : consomme le code et lie le compte. */
  link(body: BotLinkRequest): Promise<BotLinkResponse>;
  unlink(telegramUserId: string): Promise<void>;
  scan(body: BotScanRequest): Promise<BotScanResponse>;
  listWatches(telegramUserId: string): Promise<WatchListResponse>;
  /** `created: false` si le token était déjà suivi (200 au lieu de 201). */
  addWatch(telegramUserId: string, mint: string): Promise<{ readonly watch: Watch; readonly created: boolean }>;
  removeWatch(telegramUserId: string, mint: string): Promise<void>;
  upsertChat(chatId: string, body: BotChatUpsertRequest): Promise<BotChat>;
  sendEvent(event: BotProductEvent): Promise<void>;
  claimAlertDeliveries(body: BotAlertClaimRequest): Promise<BotAlertClaimResponse>;
  reportAlertResult(deliveryId: string, body: BotAlertResultRequest): Promise<void>;
  /** Image Open Graph de `/t/<mint>` (PNG) ; `null` si indisponible (le bot envoie alors le texte seul). */
  fetchOgImage(mint: string): Promise<OgImage | null>;
}

export interface OgImage {
  readonly png: Uint8Array;
  /** ETag de l'image (clé du cache de `file_id`), `null` si absent. */
  readonly etag: string | null;
}

/** Codes d'erreur locaux du client, en plus de ceux de l'API. */
export type RaijinApiClientErrorCode = 'NETWORK_ERROR' | 'TIMEOUT' | 'INVALID_RESPONSE' | 'INVALID_REQUEST' | 'NOT_CONFIGURED';

/**
 * Erreur d'appel à l'API : statut HTTP (0 sans réponse), code (`ApiErrorCode` de l'API ou code local).
 * Le message ne contient jamais de jeton ni de corps de réponse.
 */
export class RaijinApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode | RaijinApiClientErrorCode,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(`API Raijin : ${code} (${status})`);
    this.name = 'RaijinApiError';
  }
}

export function isRaijinApiError(error: unknown, code?: RaijinApiError['code']): error is RaijinApiError {
  return error instanceof RaijinApiError && (code === undefined || error.code === code);
}
