import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { TELEGRAM_WEBHOOK_PATH } from './webhook-secret';

/**
 * Mode désactivé du conteneur `raijin-bot` (docs/BOT.md §11, docs/DEPLOY.md « Bot Telegram ») : en production, sans
 * `TELEGRAM_BOT_TOKEN`, le bot ne démarre ni Nest, ni grammY, ni Redis, et n'appelle personne. Il sert seulement :
 *   GET  /health            → 200 `{"status":"ok","bot":"disabled"}` (healthcheck Docker : aucune boucle de redémarrage)
 *   POST /telegram/webhook  → 401 (aucun webhook n'a été déclaré à Telegram : tout appelant est inconnu)
 *   autre méthode            → 405 ; tout autre chemin → 404
 * Le corps des requêtes n'est jamais lu ; aucune valeur reçue n'est journalisée.
 */
export const BOT_DISABLED_STATUS = 'disabled';

/** Vrai si le bot doit démarrer en mode désactivé : production et token Telegram absent ou vide. */
export function botDisabledByEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  return env['NODE_ENV'] === 'production' && (env['TELEGRAM_BOT_TOKEN'] ?? '').trim() === '';
}

/** Port d'écoute du mode désactivé (`BOT_PORT`, 3300 par défaut ; valeur invalide → 3300). */
export function disabledBotPort(env: Readonly<Record<string, string | undefined>>): number {
  const port = Number(env['BOT_PORT'] ?? '');
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : 3300;
}

function reply(response: ServerResponse, status: number, body: Record<string, string>, extra: Record<string, string> = {}): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    connection: 'close',
    ...extra,
  });
  response.end(JSON.stringify(body));
}

/** Serveur HTTP minimal du mode désactivé (non démarré : `listen` à la charge de l'appelant). */
export function createDisabledBotServer(): Server {
  return createServer((request: IncomingMessage, response: ServerResponse) => {
    const path = (request.url ?? '/').split('?', 1)[0];
    if (path === '/health') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        reply(response, 405, { code: 'METHOD_NOT_ALLOWED' }, { allow: 'GET' });
        return;
      }
      reply(response, 200, { status: 'ok', bot: BOT_DISABLED_STATUS, transport: BOT_DISABLED_STATUS });
      return;
    }
    if (path === TELEGRAM_WEBHOOK_PATH) {
      if (request.method !== 'POST') {
        reply(response, 405, { code: 'METHOD_NOT_ALLOWED' }, { allow: 'POST' });
        return;
      }
      reply(response, 401, { code: 'UNAUTHORIZED' });
      return;
    }
    reply(response, 404, { code: 'NOT_FOUND' });
  });
}
