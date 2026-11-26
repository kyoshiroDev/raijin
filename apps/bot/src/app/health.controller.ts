import { Controller, Get } from '@nestjs/common';

/** Santé du conteneur `raijin-bot` (healthcheck Docker, jamais exposé par Traefik). */
@Controller('health')
export class HealthController {
  @Get()
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
