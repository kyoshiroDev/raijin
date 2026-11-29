import * as z from '../zod';
import { mintAddressSchema } from '../address';
import { alertSchema } from '../alerts/alert';
import { analysisResultSchema } from '../analysis/result';
import { quotaInfoSchema } from '../analysis/quota';
import { planSchema } from '../auth/user';
import {
  BOT_LINK_CODE_LENGTH,
  BOT_START_PAYLOAD_MAX_LENGTH,
  BOT_START_REF_PREFIX,
} from './constants';
import { botChatKindSchema, botChatTypeSchema, botLangSchema, telegramChatIdSchema, telegramUserIdSchema } from './ids';

/**
 * Routes internes de l'API pour le bot (docs/BOT.md §4). Préfixe `/api/v1/internal/bot`, jeton de
 * service `Authorization: Bearer <BOT_SERVICE_TOKEN>` (comparaison à temps constant), réseau Docker
 * interne uniquement : Traefik refuse tout chemin `/api/v1/internal/` et l'API rejette une requête
 * portant `X-Forwarded-For`. Le bot n'accède jamais à la base ni aux sources Solana.
 *
 * - `PUT    accounts/:telegramUserId`                 (`BotAccountUpsertRequest`)  → `BotAccount`
 * - `PATCH  accounts/:telegramUserId`                 (`BotAccountUpdateRequest`)  → `BotAccount`
 * - `DELETE accounts/:telegramUserId`                                              → 204 (`/forget`)
 * - `POST   links/preview`                            (`BotLinkRequest`)           → `BotLinkPreviewResponse` (code non consommé)
 * - `POST   links`                                    (`BotLinkRequest`)           → `BotLinkResponse` (code consommé)
 * - `DELETE links/:telegramUserId`                                                 → 204
 * - `POST   scans`                                    (`BotScanRequest`)           → `BotScanResponse`
 * - `GET    accounts/:telegramUserId/watches`                                      → `WatchListResponse`
 * - `POST   accounts/:telegramUserId/watches`         (`BotWatchRequest`)          → `Watch` (201, 200 si déjà suivi)
 * - `DELETE accounts/:telegramUserId/watches/:mint`                                → 204
 * - `PUT    chats/:chatId`                            (`BotChatUpsertRequest`)     → `BotChat`
 * - `POST   events`                                   (`BotProductEvent`)          → 204
 * - `POST   alert-deliveries/claim`                   (`BotAlertClaimRequest`)     → `BotAlertClaimResponse`
 * - `POST   alert-deliveries/:id/result`              (`BotAlertResultRequest`)    → 204
 */

/** Paramètre `:telegramUserId`. */
export const botAccountParamSchema = z.object({ telegramUserId: telegramUserIdSchema }).strict();
export type BotAccountParam = z.infer<typeof botAccountParamSchema>;

/** Paramètre `:chatId`. */
export const botChatParamSchema = z.object({ chatId: telegramChatIdSchema }).strict();
export type BotChatParam = z.infer<typeof botChatParamSchema>;

/** Code de parrainage reçu par `/start ref_<code>` (format seul : aucun programme de parrainage en v1, docs/BOT.md D1). */
export const botRefCodeSchema = z
  .string()
  .regex(new RegExp(`^[A-Za-z0-9_-]{4,${BOT_START_PAYLOAD_MAX_LENGTH - BOT_START_REF_PREFIX.length}}$`));
export type BotRefCode = z.infer<typeof botRefCodeSchema>;

/** Code de liaison (sans le préfixe `link_`) : jamais journalisé, haché en base. */
export const botLinkCodeSchema = z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${BOT_LINK_CODE_LENGTH}}$`));
export type BotLinkCode = z.infer<typeof botLinkCodeSchema>;

/**
 * Compte Telegram vu par le bot. Aucune donnée personnelle du compte Raijin (ni e-mail ni nom).
 * `lang` : choix explicite (`/lang`) ou langue déduite à la première rencontre.
 */
export const botAccountSchema = z.object({
  telegramUserId: telegramUserIdSchema,
  lang: botLangSchema,
  linked: z.boolean(),
  /** Plan effectif du compte lié (`PRO` pendant l'essai) ; `null` si non lié. */
  plan: planSchema.nullable(),
  trialActive: z.boolean(),
  /** Alertes de risque dans Telegram (comptes liés seulement ; coupées si l'utilisateur a bloqué le bot). */
  alertsEnabled: z.boolean(),
});
export type BotAccount = z.infer<typeof botAccountSchema>;

/** Création ou rafraîchissement à chaque `/start` (et à la première commande d'un inconnu). */
export const botAccountUpsertRequestSchema = z
  .object({
    /** `language_code` brut, borné ; seule sert la déduction `en`/`fr` (`botLangFromLanguageCode`). */
    languageCode: z.string().max(35).optional(),
    /** Parrainage `/start ref_<code>` : enregistré à la création seulement (événement `bot_start`). */
    refCode: botRefCodeSchema.optional(),
  })
  .strict();
export type BotAccountUpsertRequest = z.infer<typeof botAccountUpsertRequestSchema>;

export const botAccountUpdateRequestSchema = z
  .object({
    lang: botLangSchema.optional(),
    alertsEnabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.lang !== undefined || value.alertsEnabled !== undefined, { message: 'Rien à modifier.' });
export type BotAccountUpdateRequest = z.infer<typeof botAccountUpdateRequestSchema>;

/** `/start link_<code>` : le code doit être valide, non expiré, non utilisé ; il lie ce `telegramUserId`. */
export const botLinkRequestSchema = z
  .object({
    code: botLinkCodeSchema,
    telegramUserId: telegramUserIdSchema,
  })
  .strict();
export type BotLinkRequest = z.infer<typeof botLinkRequestSchema>;

/** Masque de l'e-mail : toujours trois `•`, quelle que soit la longueur cachée (rien ne trahit la longueur). */
export const BOT_EMAIL_MASK = '•••';
/**
 * Fournisseurs de messagerie publics dont le domaine reste affiché en clair dans l'e-mail masqué (il ne désigne
 * personne) ; tout autre domaine (entreprise, domaine personnel) est masqué à son tour.
 */
export const BOT_PUBLIC_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'outlook.fr',
  'hotmail.com',
  'hotmail.fr',
  'live.com',
  'live.fr',
  'yahoo.com',
  'yahoo.fr',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
  'gmx.fr',
  'gmx.com',
  'orange.fr',
  'wanadoo.fr',
  'free.fr',
  'sfr.fr',
  'laposte.net',
]);
/** Extension (TLD) gardée au plus, en caractères. */
const MASK_TLD_MAX_CHARS = 24;
/**
 * Longueur maximale de l'e-mail masqué renvoyé au bot (unités UTF-16) : partie locale (1 caractère ≤ 2 unités + 3),
 * `@`, domaine masqué (1 caractère + 3 + `.` + extension ≤ 24 caractères, soit ≤ 54 unités) ; un domaine public fait
 * moins de 16 unités.
 */
export const BOT_MASKED_EMAIL_MAX_LENGTH = 64;

/** Longueur maximale du domaine examiné par `maskBotEmail` (unités UTF-16, longueur DNS maximale). */
const BOT_EMAIL_DOMAIN_MAX_LENGTH = 255;

/** Première lettre (point de code) suivie du masque fixe ; vide → masque seul. */
function maskPart(value: string): string {
  const first = Array.from(value)[0] ?? '';
  return `${first}${BOT_EMAIL_MASK}`;
}

/**
 * Masque l'e-mail du compte Raijin lié pour la confirmation de liaison du bot, en longueur fixe : première lettre de
 * la partie locale puis `•••` (ni dernière lettre ni longueur). Domaine en clair pour un fournisseur public
 * (`gregory@gmail.com` → `g•••@gmail.com`), sinon masqué à son tour en gardant l'extension
 * (`gregory@raijinshield.com` → `g•••@r•••.com`). Permet à l'utilisateur de reconnaître son compte et de repérer une
 * liaison forcée (code d'un autre compte qu'on lui aurait fait ouvrir), sans exposer l'adresse si un lien de liaison
 * fuit. Le bot traite la valeur comme hostile (échappement HTML, troncature).
 */
export function maskBotEmail(email: string): string {
  const at = email.lastIndexOf('@');
  const local = at > 0 ? email.slice(0, at) : '';
  // Domaine borné à 255 unités (longueur DNS maximale) avant tout traitement, puis points finaux retirés par une boucle
  // linéaire : pas de regex `/\.+$/` sur une entrée non bornée (coût quadratique sur une suite de points).
  let domain = (at >= 0 ? email.slice(at + 1, at + 1 + BOT_EMAIL_DOMAIN_MAX_LENGTH) : '').toLowerCase();
  let end = domain.length;
  while (end > 0 && domain.charCodeAt(end - 1) === 0x2e) end -= 1;
  domain = domain.slice(0, end);
  if (BOT_PUBLIC_EMAIL_DOMAINS.has(domain)) return `${maskPart(local)}@${domain}`;
  const dot = domain.lastIndexOf('.');
  const tld = dot > 0 ? Array.from(domain.slice(dot + 1)).slice(0, MASK_TLD_MAX_CHARS).join('') : '';
  return `${maskPart(local)}@${maskPart(domain)}${tld ? `.${tld}` : ''}`;
}

/** Réponse de `POST internal/bot/links` : le compte, plus l'e-mail masqué du compte Raijin lié. */
export const botLinkResponseSchema = botAccountSchema.extend({
  maskedEmail: z.string().min(4).max(BOT_MASKED_EMAIL_MAX_LENGTH),
});
export type BotLinkResponse = z.infer<typeof botLinkResponseSchema>;

/**
 * Réponse de `POST internal/bot/links/preview` : `/start link_<code>` lu sans consommer le code, pour que le bot demande
 * confirmation (« Confirmer la liaison à g•••@gmail.com ») avant `POST links`. Mêmes erreurs que la liaison
 * (`BOT_LINK_CODE_INVALID`, `BOT_ACCOUNT_ALREADY_LINKED`).
 */
export const botLinkPreviewResponseSchema = z.object({
  maskedEmail: z.string().min(4).max(BOT_MASKED_EMAIL_MAX_LENGTH),
  /** Expiration du code (ISO 8601) : la confirmation n'est pas gardée au-delà. */
  expiresAt: z.iso.datetime(),
});
export type BotLinkPreviewResponse = z.infer<typeof botLinkPreviewResponseSchema>;

/** Origine d'une analyse demandée au bot (mesure et anti-abus). */
export const botScanTriggerSchema = z.enum(['command', 'paste', 'autoscan', 'mention', 'reply', 'rescan']);
export type BotScanTrigger = z.infer<typeof botScanTriggerSchema>;

/**
 * Analyse pour le bot. Le bot extrait lui-même l'adresse (`extractSolanaAddress` de `@raijin/shared-util`)
 * et n'envoie qu'un mint valide. Quota : compte lié → quotas de son plan ; sinon
 * `BOT_UNLINKED_ANALYSES_PER_DAY` par `telegramUserId` (sujet `telegram`). Même cache de 60 s que l'app.
 */
export const botScanRequestSchema = z
  .object({
    mint: mintAddressSchema,
    telegramUserId: telegramUserIdSchema,
    chatKind: botChatKindSchema,
    trigger: botScanTriggerSchema,
  })
  .strict();
export type BotScanRequest = z.infer<typeof botScanRequestSchema>;

/**
 * Réponse : le même `AnalysisResult` que l'app (source unique du verdict), le quota restant et le
 * compte. Erreurs : `MINT_INVALID`, `TOKEN_NOT_FOUND`, `TOKEN_UNANALYZABLE`, `QUOTA_EXCEEDED`,
 * `UPSTREAM_UNAVAILABLE` (une source en panne donne un résultat `degraded`, pas une erreur).
 */
export const botScanResponseSchema = z.object({
  analysis: analysisResultSchema,
  quota: quotaInfoSchema,
  account: botAccountSchema,
});
export type BotScanResponse = z.infer<typeof botScanResponseSchema>;

/** `/watch <adresse>` et bouton « Watch » : compte lié requis (`BOT_ACCOUNT_NOT_LINKED`), quotas du plan. */
export const botWatchRequestSchema = z.object({ mint: mintAddressSchema }).strict();
export type BotWatchRequest = z.infer<typeof botWatchRequestSchema>;

export const botWatchParamSchema = z.object({ telegramUserId: telegramUserIdSchema, mint: mintAddressSchema }).strict();
export type BotWatchParam = z.infer<typeof botWatchParamSchema>;

/** Présence du bot dans un chat (événement `my_chat_member`) et réglages de groupe. */
export const botChatStatusSchema = z.enum(['member', 'left']);
export type BotChatStatus = z.infer<typeof botChatStatusSchema>;

/**
 * Réglages d'un groupe. Le titre du groupe n'est jamais stocké (donnée hostile et personnelle).
 * Seuls les admins du groupe changent `lang` et `autoscan` (vérifié par le bot via `getChatMember`).
 */
export const botChatSchema = z.object({
  chatId: telegramChatIdSchema,
  type: botChatTypeSchema,
  status: botChatStatusSchema,
  lang: botLangSchema,
  autoscan: z.boolean(),
  /** Limite horaire d'analyses du groupe (défaut `BOT_GROUP_ANALYSES_PER_HOUR`). */
  analysesPerHour: z.number().int().min(1).max(200),
});
export type BotChat = z.infer<typeof botChatSchema>;

export const botChatUpsertRequestSchema = z
  .object({
    type: botChatTypeSchema,
    status: botChatStatusSchema.optional(),
    lang: botLangSchema.optional(),
    autoscan: z.boolean().optional(),
  })
  .strict();
export type BotChatUpsertRequest = z.infer<typeof botChatUpsertRequestSchema>;

/**
 * Alertes dans Telegram (docs/BOT.md §7) : boîte d'envoi tenue par l'API. Pour chaque alerte d'un
 * token suivi par un compte lié aux alertes actives, l'API crée une livraison disponible à
 * `createdAt + délai` (Gratuit `BOT_FREE_ALERT_DELAY_SECONDS`, Pro et essai 0). Le bot réclame les
 * livraisons dues (bail de 5 min), les envoie par sa file BullMQ, puis rend le résultat.
 */
export const BOT_ALERT_CLAIM_MAX = 100;

export const botAlertClaimRequestSchema = z.object({ limit: z.number().int().min(1).max(BOT_ALERT_CLAIM_MAX) }).strict();
export type BotAlertClaimRequest = z.infer<typeof botAlertClaimRequestSchema>;

export const botAlertDeliverySchema = z.object({
  id: z.uuid(),
  /** Destinataire : chat privé de l'utilisateur (même identifiant que l'utilisateur). */
  telegramUserId: telegramUserIdSchema,
  lang: botLangSchema,
  /** Vrai pour le Gratuit : le message ajoute « Pro users got this 10 min earlier » et le bouton /pro. */
  delayed: z.boolean(),
  /** La même alerte que dans l'app (nom et symbole du token non fiables : échappés par le bot). */
  alert: alertSchema,
});
export type BotAlertDelivery = z.infer<typeof botAlertDeliverySchema>;

export const botAlertClaimResponseSchema = z.object({
  deliveries: z.array(botAlertDeliverySchema).max(BOT_ALERT_CLAIM_MAX),
});
export type BotAlertClaimResponse = z.infer<typeof botAlertClaimResponseSchema>;

/**
 * Résultat d'envoi : `sent` ; `blocked` (403 de Telegram : l'API coupe les alertes du compte) ;
 * `retry` (429 ou panne : nouvelle tentative après `retryAfterSeconds`) ; `failed` (abandon après
 * plusieurs tentatives).
 */
export const botAlertResultRequestSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('sent') }).strict(),
  z.object({ status: z.literal('blocked') }).strict(),
  z.object({ status: z.literal('retry'), retryAfterSeconds: z.number().int().min(1).max(3600) }).strict(),
  z.object({ status: z.literal('failed') }).strict(),
]);
export type BotAlertResultRequest = z.infer<typeof botAlertResultRequestSchema>;

export const botAlertDeliveryParamSchema = z.object({ id: z.uuid() }).strict();
export type BotAlertDeliveryParam = z.infer<typeof botAlertDeliveryParamSchema>;
