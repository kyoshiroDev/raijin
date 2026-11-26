import type { BotChatType } from '@raijin/shared-contracts';
import {
  TELEGRAM_GLOBAL_INTERVAL_MS,
  TELEGRAM_GROUP_INTERVAL_MS,
  TELEGRAM_PRIVATE_INTERVAL_MS,
  type RateLimiter,
} from './rate-limiter';

/** Résultat d'un appel à la Bot API passé par le limiteur. */
export type TelegramSendResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: 'retry'; readonly retryAfterSeconds: number }
  /** 403 : l'utilisateur a bloqué le bot, ou le bot a été retiré du groupe. */
  | { readonly ok: false; readonly reason: 'blocked' }
  /** Autre erreur (400 : message introuvable, contenu refusé…) : ne pas réessayer. */
  | { readonly ok: false; readonly reason: 'failed'; readonly errorCode: number | null };

export interface TelegramTarget {
  readonly chatId: string;
  readonly chatType: BotChatType;
}

export interface TelegramSenderOptions {
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** 429 avec un `retry_after` au plus égal : attente puis une seule nouvelle tentative. */
  readonly maxInlineRetryAfterSeconds?: number;
  /** Attente maximale d'un créneau avant de rendre `retry` (réponse interactive : courte). */
  readonly maxWaitMs?: number;
}

/** Erreur réseau vers la Bot API : nouvelle tentative après ce délai. */
const NETWORK_RETRY_SECONDS = 5;

export interface TelegramErrorInfo {
  readonly reason: 'retry' | 'blocked' | 'failed';
  readonly errorCode: number | null;
  readonly retryAfterSeconds: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Classe une erreur de grammY sans lire son message (qui peut contenir l'URL, donc le token) :
 * `GrammyError` (champ `error_code`, `parameters.retry_after`) ou `HttpError` (réseau).
 */
export function classifyTelegramError(error: unknown): TelegramErrorInfo {
  if (isRecord(error) && typeof error['error_code'] === 'number') {
    const code = error['error_code'];
    if (code === 429) {
      const parameters = isRecord(error['parameters']) ? error['parameters'] : {};
      const retryAfter = typeof parameters['retry_after'] === 'number' && parameters['retry_after'] > 0 ? Math.ceil(parameters['retry_after']) : 1;
      return { reason: 'retry', errorCode: 429, retryAfterSeconds: Math.min(retryAfter, 3_600) };
    }
    if (code === 403) return { reason: 'blocked', errorCode: 403, retryAfterSeconds: null };
    if (code >= 500) return { reason: 'retry', errorCode: code, retryAfterSeconds: NETWORK_RETRY_SECONDS };
    return { reason: 'failed', errorCode: code, retryAfterSeconds: null };
  }
  if (isRecord(error) && error['name'] === 'HttpError') return { reason: 'retry', errorCode: null, retryAfterSeconds: NETWORK_RETRY_SECONDS };
  return { reason: 'failed', errorCode: null, retryAfterSeconds: null };
}

/**
 * Point de passage unique des envois vers Telegram : créneau par chat (1/s privé, 20/min groupe) et
 * global (25/s), respect de `retry_after` sur 429 (le chat est bloqué jusque-là pour tous les envois),
 * 403 rendu comme `blocked`. Les éditions et actions (« typing ») passent par `kind`.
 */
export class TelegramSender {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxInlineRetryAfterSeconds: number;
  private readonly maxWaitMs: number;

  constructor(
    private readonly limiter: RateLimiter,
    options: TelegramSenderOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.maxInlineRetryAfterSeconds = options.maxInlineRetryAfterSeconds ?? 3;
    this.maxWaitMs = options.maxWaitMs ?? 10_000;
  }

  /**
   * Exécute `call` dans les limites. `kind: 'action'` (sendChatAction, answerCallbackQuery) ne
   * consomme pas de créneau de chat mais respecte un blocage 429 en cours.
   */
  async send<T>(target: TelegramTarget, call: () => Promise<T>, kind: 'message' | 'action' = 'message'): Promise<TelegramSendResult<T>> {
    const first = await this.attempt(target, call, kind);
    if (first.ok || first.reason !== 'retry' || first.retryAfterSeconds > this.maxInlineRetryAfterSeconds) return first;
    await this.sleep(first.retryAfterSeconds * 1_000);
    return this.attempt(target, call, kind);
  }

  private chatKey(target: TelegramTarget): string {
    return `chat:${target.chatId}`;
  }

  private async attempt<T>(target: TelegramTarget, call: () => Promise<T>, kind: 'message' | 'action'): Promise<TelegramSendResult<T>> {
    const interval = kind === 'action' ? 0 : target.chatType === 'private' ? TELEGRAM_PRIVATE_INTERVAL_MS : TELEGRAM_GROUP_INTERVAL_MS;
    const [chatWait, globalWait] = await Promise.all([
      this.limiter.reserve(this.chatKey(target), interval),
      kind === 'action' ? Promise.resolve(0) : this.limiter.reserve('global', TELEGRAM_GLOBAL_INTERVAL_MS),
    ]);
    const wait = Math.max(chatWait, globalWait);
    if (wait > this.maxWaitMs) return { ok: false, reason: 'retry', retryAfterSeconds: Math.ceil(wait / 1_000) };
    if (wait > 0) await this.sleep(wait);
    try {
      return { ok: true, value: await call() };
    } catch (error) {
      const info = classifyTelegramError(error);
      if (info.reason === 'retry') {
        const seconds = info.retryAfterSeconds ?? NETWORK_RETRY_SECONDS;
        if (info.errorCode === 429) await this.limiter.blockUntil(this.chatKey(target), this.now() + seconds * 1_000);
        return { ok: false, reason: 'retry', retryAfterSeconds: seconds };
      }
      if (info.reason === 'blocked') return { ok: false, reason: 'blocked' };
      return { ok: false, reason: 'failed', errorCode: info.errorCode };
    }
  }
}
