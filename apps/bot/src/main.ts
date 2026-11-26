import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { BotConfigError, loadBotConfig } from '@raijin/bot-data-access';
import { AppModule } from './app/app.module';
import { botDisabledByEnv, createDisabledBotServer, disabledBotPort } from './app/disabled';
import { configureBotHttp } from './app/http';

/**
 * Bot Telegram de Raijin Shield (docs/BOT.md). Configuration validée au démarrage (aucune valeur de
 * secret dans les erreurs), transport choisi par `BOT_TRANSPORT` : webhook (production), polling
 * (développement), fake (faux serveur Bot API local, `nx run bot:fake-telegram`, sans compte).
 * En production sans `TELEGRAM_BOT_TOKEN` : mode désactivé (santé seule, aucun appel sortant, pas de
 * boucle de redémarrage), voir `app/disabled.ts`.
 */
async function bootstrap(): Promise<void> {
  if (botDisabledByEnv(process.env)) {
    const port = disabledBotPort(process.env);
    const server = createDisabledBotServer();
    server.listen(port, () =>
      Logger.warn(`Bot Raijin désactivé : TELEGRAM_BOT_TOKEN absent (docs/DEPLOY.md, « Bot Telegram »). Santé seule sur le port ${port}.`, 'Bootstrap'),
    );
    const stop = (): void => {
      server.close(() => process.exit(0));
    };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    return;
  }
  let config;
  try {
    config = loadBotConfig(process.env);
  } catch (error) {
    Logger.error(error instanceof BotConfigError ? error.message : 'Configuration du bot illisible.', 'Bootstrap');
    process.exit(1);
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot({ config }), { bufferLogs: true, bodyParser: false });
  configureBotHttp(app, config);
  await app.listen(config.port);
  Logger.log(`Bot Raijin à l'écoute sur le port ${config.port} (transport ${config.transport})`, 'Bootstrap');
}

void bootstrap();
