import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { BotConfig } from '@raijin/bot-data-access';
import { TELEGRAM_WEBHOOK_PATH, webhookSecretMiddleware } from './webhook-secret';

/** Corps d'une mise à jour Telegram : 64 ko au plus (docs/BOT.md §10). */
export const WEBHOOK_BODY_LIMIT = '64kb';

/**
 * Couche HTTP du bot : garde du webhook avant toute lecture du corps, analyse JSON bornée, en-têtes
 * minimaux. Appelée par `main.ts` et par les tests (même configuration).
 */
export function configureBotHttp(app: NestExpressApplication, config: BotConfig): void {
  const logger = new Logger('Webhook');
  let lastRejectLog = 0;
  app.disable('x-powered-by');
  app.use(
    TELEGRAM_WEBHOOK_PATH,
    webhookSecretMiddleware(config.telegram.webhookSecret, config.transport === 'webhook', () => {
      // Un seul message par minute : un balayage ne remplit pas les journaux.
      const now = Date.now();
      if (now - lastRejectLog > 60_000) {
        lastRejectLog = now;
        logger.warn('mise à jour rejetée (secret absent ou faux)');
      }
    }),
  );
  app.useBodyParser('json', { limit: WEBHOOK_BODY_LIMIT });
  app.enableShutdownHooks();
}
