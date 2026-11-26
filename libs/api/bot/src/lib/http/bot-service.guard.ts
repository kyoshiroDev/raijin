import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { APP_CONFIG, ApiException, ipBucket, sha256, safeEqual, type AppConfig } from '@raijin/api-core';
import { BOT_SERVICE_AUTH_SCHEME, botAlertDeliveryParamSchema, telegramChatIdSchema, telegramUserIdSchema } from '@raijin/shared-contracts';
import type { Request } from 'express';

export const BOT_THROTTLER = 'bot';
/** Jetons faux tolérés par minute et par IP avant 429 (le jeton fait 256 bits : freine seulement le bruit). */
export const BOT_AUTH_FAILURES_PER_MINUTE = 20;
const WINDOW_MS = 60_000;
/** En-têtes posés par Traefik : leur présence signale une requête venue de l'extérieur (docs/BOT.md §4). */
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip'] as const;

/**
 * Sujet de limitation d'une requête interne : utilisateur Telegram (`:telegramUserId` ou `telegramUserId` du corps),
 * sinon chat (`:chatId`), sinon livraison d'alerte (`alert-deliveries/:id/result` : un résultat par envoi, le débit
 * d'envoi n'est pas plafonné par la limite du bot), sinon le bot lui-même. Valeurs validées par les contrats avant d'entrer dans une clé.
 */
export function botThrottleSubject(req: Pick<Request, 'params' | 'body'>): string {
  const params = (req.params ?? {}) as Record<string, unknown>;
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const user = telegramUserIdSchema.safeParse(params['telegramUserId'] ?? body['telegramUserId']);
  if (user.success) return `u:${user.data}`;
  const chat = telegramChatIdSchema.safeParse(params['chatId']);
  if (chat.success) return `c:${chat.data}`;
  const delivery = botAlertDeliveryParamSchema.safeParse({ id: params['id'] });
  if (delivery.success) return `d:${delivery.data.id}`;
  return 'service';
}

/**
 * Garde des routes internes du bot (`/api/v1/internal/bot/*`, docs/BOT.md §4) :
 * 1. `BOT_SERVICE_TOKEN` absent → 404 `NOT_FOUND` (routes désactivées, comme inexistantes) ;
 * 2. en-tête de proxy (`X-Forwarded-For`, `X-Forwarded-Host`…) → 403 `FORBIDDEN` (jamais servi via Traefik) ;
 * 3. `Authorization: Bearer <jeton>` comparé à temps constant (empreintes SHA-256 de même longueur) ; absent ou faux →
 *    401 `UNAUTHORIZED`, 429 au-delà de `BOT_AUTH_FAILURES_PER_MINUTE` échecs par IP ;
 * 4. limite par utilisateur ou chat Telegram (`BOT_RATE_LIMIT_PER_SUBJECT_PER_MINUTE`) : le bot parle depuis une seule IP,
 *    la limite globale par IP ne s'applique donc pas à ces routes (`@SkipThrottle`).
 * Ni le jeton ni l'en-tête ne sont jamais journalisés.
 */
@Injectable()
export class BotServiceGuard implements CanActivate {
  private readonly logger = new Logger('BotServiceGuard');
  private readonly expected: string | null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(ThrottlerStorage) private readonly storage: ThrottlerStorage,
  ) {
    this.expected = config.bot.serviceToken ? sha256(config.bot.serviceToken) : null;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    if (!this.expected) throw new ApiException('NOT_FOUND', HttpStatus.NOT_FOUND);
    if (PROXY_HEADERS.some((name) => req.headers[name] !== undefined)) {
      this.logger.warn('Requête interne du bot refusée : en-tête de proxy présent');
      throw new ApiException('FORBIDDEN', HttpStatus.FORBIDDEN);
    }
    if (!this.authorized(req.headers.authorization)) {
      const record = await this.storage.increment(`${BOT_THROTTLER}:fail:${ipBucket(req.ip ?? null)}`, WINDOW_MS, BOT_AUTH_FAILURES_PER_MINUTE, 0, BOT_THROTTLER);
      if (record.totalHits > BOT_AUTH_FAILURES_PER_MINUTE) throw new ApiException('RATE_LIMITED', HttpStatus.TOO_MANY_REQUESTS);
      throw new ApiException('UNAUTHORIZED', HttpStatus.UNAUTHORIZED);
    }
    const limit = this.config.bot.perSubjectPerMinute;
    const subject = botThrottleSubject(req);
    // Le bot lui-même (événements, réclamations) : plafond large, la limite sert de coupe-circuit.
    const max = subject === 'service' ? limit * 20 : limit;
    const record = await this.storage.increment(`${BOT_THROTTLER}:${subject}`, WINDOW_MS, max, 0, BOT_THROTTLER);
    if (record.totalHits > max) throw new ApiException('RATE_LIMITED', HttpStatus.TOO_MANY_REQUESTS);
    return true;
  }

  private authorized(header: string | undefined): boolean {
    if (typeof header !== 'string' || header.length > 1_024) return false;
    const prefix = `${BOT_SERVICE_AUTH_SCHEME} `;
    if (!header.startsWith(prefix)) return false;
    const token = header.slice(prefix.length);
    // Empreintes de longueur fixe : la comparaison ne dépend ni de la longueur ni du contenu du jeton reçu.
    return token.length > 0 && this.expected !== null && safeEqual(sha256(token), this.expected);
  }
}
