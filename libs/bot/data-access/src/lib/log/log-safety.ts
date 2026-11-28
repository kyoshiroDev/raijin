import { createHmac } from 'node:crypto';
import type { SecretValue } from '../config/secret-value';

/**
 * Journaux du bot (docs/BOT.md §10) : type de commande, chat haché, durée, résultat. Jamais le texte
 * d'un message, jamais le token (l'URL `api.telegram.org/bot<token>/…` est masquée partout).
 */

/** Identifiant de chat haché (HMAC-SHA256 avec `BOT_LOG_SALT`, 16 caractères hexadécimaux). */
export function hashChatId(salt: SecretValue, chatId: string | number): string {
  return createHmac('sha256', salt.reveal()).update(String(chatId)).digest('hex').slice(0, 16);
}

const TOKEN_PATTERN = /\d{5,16}:[A-Za-z0-9_-]{30,64}/g;
const BEARER_PATTERN = /Bearer\s+\S+/gi;

/** Masque tout ce qui ressemble à un token de bot ou à un en-tête `Bearer` dans un texte. */
export function redactSecrets(text: string): string {
  return text.replace(TOKEN_PATTERN, '[token]').replace(BEARER_PATTERN, 'Bearer [secret]');
}

export interface SafeErrorSummary {
  /** `telegram` (réponse d'erreur de la Bot API), `http` (réseau), `api` (API Raijin), `other`. */
  readonly kind: 'telegram' | 'http' | 'api' | 'other';
  readonly code: string;
  readonly method?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Résumé journalisable d'une erreur : classe et code seulement. Le message d'origine n'est jamais
 * repris (une erreur réseau peut contenir l'URL complète, donc le token).
 */
export function summarizeError(error: unknown): SafeErrorSummary {
  if (isRecord(error)) {
    const method = typeof error['method'] === 'string' ? redactSecrets(error['method']).slice(0, 64) : undefined;
    if (typeof error['error_code'] === 'number') return { kind: 'telegram', code: String(error['error_code']), ...(method ? { method } : {}) };
    if (error['name'] === 'HttpError') return { kind: 'http', code: 'NETWORK', ...(method ? { method } : {}) };
    if (error['name'] === 'RaijinApiError' && typeof error['code'] === 'string') return { kind: 'api', code: error['code'] };
    if (typeof error['name'] === 'string') return { kind: 'other', code: redactSecrets(error['name']).slice(0, 64) };
  }
  return { kind: 'other', code: 'UNKNOWN' };
}
