import { createHash, timingSafeEqual } from 'node:crypto';
import type { SecretValue } from '@raijin/bot-data-access';
import type { NextFunction, Request, Response } from 'express';

/** En-tête posé par Telegram sur chaque requête du webhook (`setWebhook` avec `secret_token`). */
export const TELEGRAM_SECRET_HEADER = 'x-telegram-bot-api-secret-token';
export const TELEGRAM_WEBHOOK_PATH = '/telegram/webhook';

/**
 * Comparaison à temps constant : les deux valeurs sont d'abord ramenées à 32 octets (SHA-256), donc ni
 * le contenu ni la longueur du secret ne fuient par le temps de réponse.
 */
export function webhookSecretMatches(expected: SecretValue, received: unknown): boolean {
  if (typeof received !== 'string' || received.length === 0 || received.length > 256) return false;
  const a = createHash('sha256').update(expected.reveal()).digest();
  const b = createHash('sha256').update(received).digest();
  return timingSafeEqual(a, b);
}

/**
 * Garde du webhook, montée **avant** l'analyse du corps : en-tête absent ou faux → 401 sans lire le
 * corps ni rien journaliser d'autre qu'un rejet. Hors mode webhook, la route n'existe pas (404).
 */
export function webhookSecretMiddleware(secret: SecretValue | null, enabled: boolean, onReject: () => void) {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (!enabled || !secret) {
      response.status(404).json({ code: 'NOT_FOUND' });
      return;
    }
    if (request.method !== 'POST') {
      response.status(405).setHeader('Allow', 'POST').json({ code: 'METHOD_NOT_ALLOWED' });
      return;
    }
    if (!webhookSecretMatches(secret, request.headers[TELEGRAM_SECRET_HEADER])) {
      onReject();
      response.status(401).json({ code: 'UNAUTHORIZED' });
      return;
    }
    next();
  };
}
