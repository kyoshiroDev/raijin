import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app/app.module';

/**
 * Bot Telegram de Raijin Shield (docs/BOT.md). Squelette : le démarrage grammY (long polling en dev,
 * webhook `POST /telegram/webhook` en production), la config Zod et l'arrêt propre arrivent avec la
 * tâche B4. Aucune logique métier ici : tout vit dans `libs/bot/*`.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.enableShutdownHooks();
  const port = Number(process.env['BOT_PORT'] ?? 3300);
  await app.listen(port);
  Logger.log(`Bot Raijin à l'écoute sur le port ${port}`, 'Bootstrap');
}

void bootstrap();
