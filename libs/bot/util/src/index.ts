/**
 * Briques pures du bot Telegram (docs/BOT.md §3) : échappement HTML, données hostiles, politique de
 * contenu, extraction d'adresse, deep links, données de boutons, liens UTM, légende d'analyse et
 * message d'alerte. Aucun accès réseau ni Nest.
 */
export * from './lib/alert-message';
export * from './lib/callback-data';
export * from './lib/caption';
export * from './lib/content-policy';
export * from './lib/format';
export * from './lib/hostile-text';
export * from './lib/html';
export * from './lib/links';
export * from './lib/message-address';
export * from './lib/start-payload';
export * from './lib/text-keys';
export * from './testing/analysis-fixtures';
