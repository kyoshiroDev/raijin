/**
 * Accès aux données du bot (docs/BOT.md §3) : configuration, client des routes internes de l'API,
 * état Redis du bot, limiteur et envoi Telegram, file BullMQ des alertes, journaux sûrs, doubles de test.
 */
export * from './lib/api/http-raijin-api.client';
export * from './lib/api/raijin-api';
export * from './lib/bot-data-access.module';
export * from './lib/config/bot-config';
export * from './lib/config/secret-value';
export * from './lib/log/log-safety';
export * from './lib/queue/telegram-alert-queue';
export * from './lib/state/bot-state';
export * from './lib/state/bot-state-store';
export * from './lib/telegram/rate-limiter';
export * from './lib/telegram/telegram-sender';
export * from './lib/testing/fake-raijin-api';
