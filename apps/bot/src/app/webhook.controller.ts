import { BadRequestException, Body, Controller, HttpCode, Post, ServiceUnavailableException } from '@nestjs/common';
import { BotRuntime } from '@raijin/bot-feature';
import type { Update } from 'grammy/types';

function isUpdate(body: unknown): body is Update {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  const id = (body as { update_id?: unknown }).update_id;
  return typeof id === 'number' && Number.isSafeInteger(id) && id >= 0;
}

/**
 * `POST /telegram/webhook` (routé par Traefik depuis `api.raijinshield.com`). Le secret est déjà vérifié
 * par `webhookSecretMiddleware`, le corps borné à 64 ko. La mise à jour est mise en file et la réponse
 * part aussitôt (Telegram n'attend pas l'analyse) ; file pleine ou bot pas prêt → 503 (Telegram renverra).
 */
@Controller('telegram')
export class WebhookController {
  constructor(private readonly runtime: BotRuntime) {}

  @Post('webhook')
  @HttpCode(200)
  receive(@Body() body: unknown): { ok: true } {
    if (!isUpdate(body)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    if (this.runtime.acceptWebhookUpdate(body) === 'busy') throw new ServiceUnavailableException({ code: 'UNAVAILABLE' });
    return { ok: true };
  }
}
