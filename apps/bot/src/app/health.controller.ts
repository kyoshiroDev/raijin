import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { BotRuntime, type BotRuntimeStatus } from '@raijin/bot-feature';

/**
 * Santé du conteneur `raijin-bot` (healthcheck Docker, jamais exposé par Traefik) : 200 tant que le
 * bot démarre ou tourne, 503 si le transport a échoué (le conteneur est alors redémarré).
 */
@Controller('health')
export class HealthController {
  constructor(private readonly runtime: BotRuntime) {}

  @Get()
  health(): { status: 'ok'; bot: BotRuntimeStatus; transport: string } {
    if (this.runtime.status === 'failed') throw new ServiceUnavailableException({ status: 'error', bot: 'failed' });
    return { status: 'ok', bot: this.runtime.status, transport: this.runtime.transport };
  }
}
