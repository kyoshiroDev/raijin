/**
 * Constantes du bot Telegram (docs/BOT.md). Valeurs par défaut partagées par `apps/bot` et l'API ;
 * celles marquées « configurable » sont surchargées par une variable d'environnement (docs/ENV.md).
 */

/** Langues du bot : anglais par défaut, français si `language_code` commence par « fr » ou après `/lang fr`. */
export const BOT_LANGS = ['en', 'fr'] as const;
export const BOT_DEFAULT_LANG = 'en';

/** Préfixes des charges utiles de deep link `/start <payload>` (Bot API : 1 à 64 caractères `A-Za-z0-9_-`). */
export const BOT_START_LINK_PREFIX = 'link_';
export const BOT_START_REF_PREFIX = 'ref_';
/** Longueur maximale d'une charge utile de deep link (Bot API, docs/decisions.md). */
export const BOT_START_PAYLOAD_MAX_LENGTH = 64;

/** Code de liaison : 32 caractères base64url (24 octets aléatoires, 192 bits), usage unique. */
export const BOT_LINK_CODE_LENGTH = 32;
/** Durée de vie d'un code de liaison : 10 min. */
export const BOT_LINK_CODE_TTL_SECONDS = 600;
/**
 * Confirmation de liaison (`/start link_<code>` → boutons « Confirmer » / « Annuler ») : le code n'est consommé qu'après
 * l'appui sur « Confirmer », dans le chat privé qui a ouvert le lien, dans les 5 min, une seule fois.
 */
export const BOT_LINK_CONFIRM_TTL_SECONDS = 300;
/** Compte Telegram non lié sans activité depuis 90 jours : supprimé par le job `telegram-account-purge`. */
export const BOT_UNLINKED_ACCOUNT_RETENTION_DAYS = 90;
/** `update_id` déjà traité : écarté pendant 1 h (Redis du bot `SET NX EX`, repli en mémoire). */
export const BOT_UPDATE_DEDUPE_SECONDS = 3_600;

/** Analyses par jour d'un utilisateur Telegram non lié, comptées par `telegramUserId` (configurable). */
export const BOT_UNLINKED_ANALYSES_PER_DAY = 5;
/** Retard des alertes du plan Gratuit dans Telegram (Pro et essai : immédiates). Configurable. */
export const BOT_FREE_ALERT_DELAY_SECONDS = 600;

/** Groupes : même token déjà analysé dans ce groupe il y a moins de 10 min → réponse courte. */
export const BOT_GROUP_DEDUPE_SECONDS = 600;
/** Groupes : analyses maximales par heure et par groupe (configurable). */
export const BOT_GROUP_ANALYSES_PER_HOUR = 20;
/** Utilisateur qui spamme : ignoré 10 min. */
export const BOT_USER_MUTE_SECONDS = 600;
/** Bouton « Rescan » : 1 par minute et par token (aligné sur le cache de 60 s de l'API). */
export const BOT_RESCAN_COOLDOWN_SECONDS = 60;

/** Nom et symbole de token (données hostiles) : tronqués à 32 caractères dans la légende. */
export const BOT_TOKEN_TEXT_MAX_LENGTH = 32;
/** Raisons affichées dans la légende d'analyse. */
export const BOT_CAPTION_REASONS_MAX = 3;
/** Légende d'une photo : 1024 caractères au plus après analyse des entités (Bot API). */
export const BOT_CAPTION_MAX_LENGTH = 1024;

/** Emojis autorisés dans tous les textes du bot ; tout autre emoji est refusé par les tests. */
export const BOT_ALLOWED_EMOJIS = ['🛡', '⚠️', '⛔', '•'] as const;

/** Préfixe des routes internes de l'API (`/api/v1/internal/bot/*`), jamais routées par Traefik. */
export const BOT_INTERNAL_ROUTE_PREFIX = 'internal/bot';
/** En-tête du jeton de service du bot vers l'API : `Authorization: Bearer <BOT_SERVICE_TOKEN>`. */
export const BOT_SERVICE_AUTH_SCHEME = 'Bearer';

/** Paramètres UTM des liens sortants du bot. `utm_campaign` = type de chat. */
export const BOT_UTM_SOURCE = 'telegram';
export const BOT_UTM_MEDIUM = 'bot';
