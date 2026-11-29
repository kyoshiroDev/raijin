import * as z from '../zod';
import { verdictSchema } from '../verdict';
import { botChatKindSchema, botLangSchema } from './ids';
import { botScanTriggerSchema } from './internal';

/**
 * Événements produit du bot (table `ProductEvent`, docs/BOT.md §9, docs/ANALYTICS.md). Propriétés
 * sans donnée personnelle ni contenu de message. Écrits par l'API : via `POST internal/bot/events`
 * pour ceux qui naissent dans le bot, directement par l'API pour `bot_link` (liaison réussie),
 * `bot_click_full_analysis` (page `/t/<mint>` ouverte avec `utm_source=telegram&utm_medium=bot`) et
 * `bot_pro_click` (redirection `GET /api/v1/go/pro`). `bot_scan` est aussi écrit par l'API à chaque
 * analyse servie par `POST internal/bot/scans` (le bot n'envoie donc pas `bot_scan`).
 */
export const BOT_EVENT_TYPES = [
  'bot_start',
  'bot_scan',
  'bot_group_added',
  'bot_group_removed',
  'bot_link',
  'bot_click_full_analysis',
  'bot_pro_click',
] as const;
export const botEventTypeSchema = z.enum(BOT_EVENT_TYPES);
export type BotEventType = z.infer<typeof botEventTypeSchema>;

/** Événements que le bot envoie lui-même par `POST internal/bot/events`. */
export const botProductEventSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('bot_start'),
      properties: z.object({ payload: z.enum(['none', 'link', 'ref', 'other']), lang: botLangSchema }).strict(),
    })
    .strict(),
  z.object({ type: z.literal('bot_group_added'), properties: z.object({}).strict() }).strict(),
  z.object({ type: z.literal('bot_group_removed'), properties: z.object({}).strict() }).strict(),
]);
export type BotProductEvent = z.infer<typeof botProductEventSchema>;

/** Propriétés de `bot_scan` (écrit par l'API). `verdict: null` = analyse refusée (quota, adresse, token absent). */
export const botScanEventPropertiesSchema = z
  .object({
    chatKind: botChatKindSchema,
    trigger: botScanTriggerSchema,
    linked: z.boolean(),
    verdict: verdictSchema.nullable(),
    outcome: z.enum(['ok', 'degraded', 'quota', 'not_found', 'invalid', 'error']),
  })
  .strict();
export type BotScanEventProperties = z.infer<typeof botScanEventPropertiesSchema>;

/** Propriétés des clics mesurés par l'API (`utm_campaign` = type de chat). */
export const botClickEventPropertiesSchema = z.object({ chatKind: botChatKindSchema }).strict();
export type BotClickEventProperties = z.infer<typeof botClickEventPropertiesSchema>;

/** `GET /api/v1/go/pro?c=<private|group>` : 302 vers la page tarifs de la landing (destination fixe, aucune redirection ouverte). */
export const botProRedirectQuerySchema = z.object({ c: botChatKindSchema.optional() }).strict();
export type BotProRedirectQuery = z.infer<typeof botProRedirectQuerySchema>;
