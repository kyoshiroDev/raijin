import * as z from '../zod';
import { mintAddressSchema } from '../address';
import { ANALYSIS_CHECK_IDS, analysisCheckIdSchema, type AnalysisCheckId } from '../analysis/checks';
import { riskReasonCodeSchema } from '../analysis/risk';
import { dataSourceRefSchema, externalUrlSchema } from '../analysis/sources';
import { tokenMetadataSchema, untrustedTextSchema } from '../analysis/token';
import { pageCursorSchema, pageQueryShape } from '../pagination';
import { verdictSchema } from '../verdict';

/**
 * Radar des nouveaux tokens Solana (v1.1, docs/RADAR.md).
 *
 * Liste **purement informative**, triée par date de découverte décroissante (jamais par prix,
 * volume, variation ou « potentiel »). Le contrat ne transporte volontairement **aucun** prix,
 * volume, market cap ni variation : seuls la date, le verdict Raijin et les contrôles sont exposés.
 *
 * Route (`/api/v1`, session obligatoire, lecture seule, aucun CSRF : GET) :
 * - `GET radar?cursor=…&limit=…&verdict=…` → `RadarListResponse` ; radar coupé → 404 `RADAR_DISABLED` (vérifié en
 *   premier) ; Gratuit → 403 `RADAR_PLAN_REQUIRED` ;
 * - `GET radar/access` → `RadarAccessResponse` (écran d'accroche du Gratuit, sans donnée).
 *
 * Données calculées une fois par un job (BullMQ), mutualisées entre tous les utilisateurs :
 * une consultation ne déclenche **aucun** appel externe ni crédit Helius. Un clic ouvre
 * l'analyse complète existante `/analyse/<mint>` (quota normal).
 */

/** Mention obligatoire, visible en tête et en pied de l'écran radar. */
export const RADAR_DISCLAIMER =
  'Liste informative des tokens récents, triée par date. Pas un conseil en investissement.';

/** Bornes du contrat (les valeurs effectives sont en configuration côté API, inférieures ou égales). */
export const RADAR_WINDOW_HOURS_MAX = 72;
export const RADAR_REFRESH_MINUTES_MIN = 1;
export const RADAR_REFRESH_MINUTES_MAX = 60;

/** Sources de découverte (endpoints publics DexScreener, vérifiés le 2026-11-26). Jamais les boosts ni les publicités. */
export const RADAR_DISCOVERY_SOURCES = ['dexscreener_profile', 'dexscreener_takeover'] as const;
export const radarDiscoverySourceSchema = z.enum(RADAR_DISCOVERY_SOURCES);
export type RadarDiscoverySource = z.infer<typeof radarDiscoverySourceSchema>;

export const RADAR_DISCOVERY_SOURCE_LABELS: Readonly<Record<RadarDiscoverySource, string>> = {
  dexscreener_profile: 'Profil DexScreener',
  dexscreener_takeover: 'Reprise communautaire DexScreener',
};

/**
 * Contrôles non évalués par le radar (sans Helius ni devis Jupiter). Passés tels quels à
 * `createRiskEngine({ notEvaluated })` (règle D3, docs/SCORING.md) : moteur inchangé, déterministe.
 */
export const RADAR_NOT_EVALUATED_CHECK_IDS = ['sell_simulation'] as const satisfies readonly AnalysisCheckId[];

/** Contrôles clés affichés sur chaque ligne (les 9 statuts restent dans `checks`). */
export const RADAR_KEY_CHECK_IDS = [
  'mint_authority',
  'freeze_authority',
  'liquidity',
  'holder_concentration',
  'rugcheck',
] as const satisfies readonly AnalysisCheckId[];

/** Statut d'un contrôle du radar : `unverified` = « non vérifié », jamais deviné. */
export const radarCheckStatusSchema = z.enum(['ok', 'warn', 'danger', 'unverified']);
export type RadarCheckStatus = z.infer<typeof radarCheckStatusSchema>;

export const RADAR_CHECK_STATUS_LABELS: Readonly<Record<RadarCheckStatus, string>> = {
  ok: 'OK',
  warn: 'Attention',
  danger: 'Danger',
  unverified: 'Non vérifié',
};

/**
 * Motif d'un contrôle non vérifié :
 * - `not_in_radar` : contrôle hors du profil radar (`RADAR_NOT_EVALUATED_CHECK_IDS`), fait par l'analyse complète ;
 * - `source_unavailable` : la source (RugCheck, DexScreener) n'a pas répondu ou ne fournit pas la donnée ;
 * - `pending` : contrôle pas encore effectué (file ou budget de la fenêtre atteint).
 */
export const radarUnverifiedReasonSchema = z.enum(['not_in_radar', 'source_unavailable', 'pending']);
export type RadarUnverifiedReason = z.infer<typeof radarUnverifiedReasonSchema>;

export const RADAR_UNVERIFIED_REASON_LABELS: Readonly<Record<RadarUnverifiedReason, string>> = {
  not_in_radar: 'Vérifié par l’analyse complète',
  source_unavailable: 'Source indisponible',
  pending: 'Contrôle en attente',
};

export const radarCheckSchema = z
  .object({
    id: analysisCheckIdSchema,
    status: radarCheckStatusSchema,
    unverifiedReason: radarUnverifiedReasonSchema.nullable(),
    reasonCodes: z.array(riskReasonCodeSchema).max(8),
  })
  .refine((check) => (check.status === 'unverified') === (check.unverifiedReason !== null), {
    message: 'Motif de contrôle non vérifié incohérent.',
    path: ['unverifiedReason'],
  });
export type RadarCheck = z.infer<typeof radarCheckSchema>;

/** Motif d'absence de verdict (règle D1 : autorités mint/freeze inconnues → pas de verdict). */
export const radarPendingReasonSchema = z.enum(['awaiting_checks', 'source_unavailable', 'budget']);
export type RadarPendingReason = z.infer<typeof radarPendingReasonSchema>;

/** Verdict Raijin du token, ou son absence (jamais un verdict deviné). */
export const radarAssessmentSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('assessed'),
      verdict: verdictSchema,
      /** Phrase d'explication du verdict (texte Raijin, jamais d'une source externe). */
      explanation: z.string().min(1).max(280),
      /** Les 9 contrôles, dans l'ordre de `ANALYSIS_CHECK_IDS`. */
      checks: z.array(radarCheckSchema).length(ANALYSIS_CHECK_IDS.length),
      /** Contrôles évalués (ok, warn, danger) sur 9. */
      checksEvaluated: z.number().int().min(0).max(ANALYSIS_CHECK_IDS.length),
      /** Au moins un contrôle du profil radar est `source_unavailable`. */
      degraded: z.boolean(),
      engineVersion: z.string().min(1).max(32),
      assessedAt: z.iso.datetime(),
    })
    .refine((value) => value.checks.every((check, index) => check.id === ANALYSIS_CHECK_IDS[index]), {
      message: 'Contrôles incomplets ou dans le désordre.',
      path: ['checks'],
    })
    .refine((value) => value.checks.filter((check) => check.status !== 'unverified').length === value.checksEvaluated, {
      message: 'Nombre de contrôles évalués incohérent.',
      path: ['checksEvaluated'],
    }),
  z.object({ status: z.literal('pending'), reason: radarPendingReasonSchema }),
]);
export type RadarAssessment = z.infer<typeof radarAssessmentSchema>;

/** Paire principale du token (DexScreener) : identifiant du DEX nettoyé et lien vers la page publique. */
export const radarPoolSchema = z.object({
  /** Identifiant DexScreener du DEX (`pumpfun`, `pumpswap`, `raydium`…), texte externe nettoyé. */
  dexId: untrustedTextSchema(32),
  /** Page publique de la paire (`https://dexscreener.com/solana/<paire>`), jamais un endpoint d'API. */
  url: externalUrlSchema.nullable(),
  createdAt: z.iso.datetime().nullable(),
  // Neutralité stricte : aucun montant exposé (la liquidité reste en base, réservée au moteur de verdict et au banc).
});
export type RadarPool = z.infer<typeof radarPoolSchema>;

/** Une ligne du radar. */
export const radarItemSchema = z
  .object({
    mint: mintAddressSchema,
    /** Nom et symbole **non fiables** (`untrusted: true`), nettoyés ; affichés comme tels. */
    token: tokenMetadataSchema,
    /** Date de découverte par Raijin : **clé de tri unique** (décroissante, puis `mint`). */
    discoveredAt: z.iso.datetime(),
    discoverySource: radarDiscoverySourceSchema,
    pool: radarPoolSchema.nullable(),
    assessment: radarAssessmentSchema,
    /** Sources citées (DexScreener, RugCheck), pages publiques seulement. */
    sources: z.array(dataSourceRefSchema).min(1).max(4),
  })
  .refine((item) => item.token.mint === item.mint, { message: 'Mint incohérent.', path: ['token', 'mint'] });
export type RadarItem = z.infer<typeof radarItemSchema>;

/** État d'une source du radar (affiché dans le bandeau « dégradé »). */
export const radarSourceStateSchema = z.object({
  id: z.enum(['dexscreener', 'rugcheck']),
  state: z.enum(['ok', 'degraded', 'down']),
});
export type RadarSourceState = z.infer<typeof radarSourceStateSchema>;

/**
 * État global de l'instantané :
 * - `ok` : dernier rafraîchissement réussi ;
 * - `degraded` : une source répond mal, des contrôles sont `source_unavailable` ou `pending` ;
 * - `paused` : coupe-circuit ouvert : dernier instantané servi tel quel. Radar coupé (`RADAR_ENABLED` différent de
 *   `1`) : plus de liste du tout, 404 `RADAR_DISABLED` (décision D3).
 */
export const radarStatusSchema = z.enum(['ok', 'degraded', 'paused']);
export type RadarStatus = z.infer<typeof radarStatusSchema>;

export const radarMetaSchema = z.object({
  status: radarStatusSchema,
  /** Fin du dernier rafraîchissement réussi (`null` : jamais rafraîchi). */
  refreshedAt: z.iso.datetime().nullable(),
  nextRefreshAt: z.iso.datetime().nullable(),
  /** Fenêtre affichée : tokens découverts depuis moins de `windowHours`. */
  windowHours: z.number().int().min(1).max(RADAR_WINDOW_HOURS_MAX),
  refreshMinutes: z.number().int().min(RADAR_REFRESH_MINUTES_MIN).max(RADAR_REFRESH_MINUTES_MAX),
  sources: z.array(radarSourceStateSchema).max(4),
});
export type RadarMeta = z.infer<typeof radarMetaSchema>;

/** Filtre facultatif par verdict (jamais de tri autre que la date). */
export const radarVerdictFilterSchema = z.enum(['safe', 'warn', 'danger', 'pending']);
export type RadarVerdictFilter = z.infer<typeof radarVerdictFilterSchema>;

/** Requête `GET radar` (valeurs reçues en texte). Aucun paramètre de tri : la date est le seul ordre. */
export const radarListQuerySchema = z
  .object({
    ...pageQueryShape,
    verdict: radarVerdictFilterSchema.optional(),
  })
  .strict();
export type RadarListQuery = z.infer<typeof radarListQuerySchema>;

export const RADAR_PAGE_LIMIT_MAX = 50;

export const radarListResponseSchema = z
  .object({
    items: z.array(radarItemSchema).max(RADAR_PAGE_LIMIT_MAX),
    nextCursor: pageCursorSchema.nullable(),
    meta: radarMetaSchema,
  })
  .refine(
    (page) =>
      page.items.every(
        (item, index, all) =>
          index === 0 ||
          (all[index - 1] as RadarItem).discoveredAt > item.discoveredAt ||
          ((all[index - 1] as RadarItem).discoveredAt === item.discoveredAt && (all[index - 1] as RadarItem).mint < item.mint),
      ),
    { message: 'Radar non trié par date de découverte décroissante.', path: ['items'] },
  );
export type RadarListResponse = z.infer<typeof radarListResponseSchema>;

/**
 * Réponse de `GET radar/access` (route publique, session facultative) :
 * - `enabled` : radar ouvert sur ce serveur (`RADAR_ENABLED=1`, `radar-flag.ts`). `false` : l'app masque l'entrée
 *   de navigation `/radar` et ne présente aucun écran radar (décision D3) ;
 * - `allowed` : droit de l'utilisateur (Pro, essai Pro, Pro offert, e-mail vérifié). Toujours `false` si `enabled`
 *   est `false`. `allowed: false` avec `enabled: true` = écran d'accroche du Gratuit (aucune donnée).
 * Fenêtre et fréquence pour les textes de l'écran.
 */
export const radarAccessResponseSchema = z
  .object({
    enabled: z.boolean(),
    allowed: z.boolean(),
    windowHours: z.number().int().min(1).max(RADAR_WINDOW_HOURS_MAX),
    refreshMinutes: z.number().int().min(RADAR_REFRESH_MINUTES_MIN).max(RADAR_REFRESH_MINUTES_MAX),
  })
  .refine((access) => access.enabled || !access.allowed, {
    message: 'Radar coupé : aucun droit ne peut être accordé.',
    path: ['allowed'],
  });
export type RadarAccessResponse = z.infer<typeof radarAccessResponseSchema>;

/**
 * Vocabulaire interdit dans tout texte du radar (app, landing, e-mails, admin) : vérifié par les
 * tests de contrat et par test-e2e sur le DOM rendu. Comparaison en minuscules, sans accents.
 */
export const RADAR_FORBIDDEN_WORDS = [
  'opportunite',
  'top',
  'acheter',
  'achat',
  'pepite',
  'gem',
  'moon',
  'pump it',
  'x10',
  'x100',
  'gain',
  'rentable',
  'hot',
  'trending',
  'tendance',
  'meilleur',
] as const;

/** Normalisation commune (minuscules, sans diacritiques) pour la recherche du vocabulaire interdit. */
export function normaliseForWordCheck(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

/** Mots interdits trouvés dans `text` (mots entiers). Liste vide = conforme. */
export function findForbiddenRadarWords(text: string): string[] {
  const normalised = normaliseForWordCheck(text);
  return RADAR_FORBIDDEN_WORDS.filter((word) =>
    new RegExp(`(^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(normalised),
  );
}
