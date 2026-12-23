/**
 * Envoi web-push VAPID, sans métier (docs/ARCHITECTURE.md §17.1), extrait de
 * `libs/api/notifications/src/lib/push` (phase 8 bis, T3) : l'application appelante fournit sa paire VAPID,
 * la lib ne lit aucune variable d'environnement.
 */
export const SERVER_PUSH_SCOPE = 'server-push' as const;
