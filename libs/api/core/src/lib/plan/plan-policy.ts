import {
  BOT_FREE_ALERT_DELAY_SECONDS,
  PUBLIC_PLAN_CATALOG,
  TRIAL_INELIGIBLE_NOTICE,
  trialDaysRemaining,
  type Entitlements,
  type Plan,
  type PlanSource,
  type TrialDetails,
  type TrialStatus,
  withRadarAvailability,
} from '@raijin/shared-contracts';
import type { AppConfig } from '../config/app-config';

/**
 * Source unique des droits et de l'état d'essai de toute l'API (docs/ARCHITECTURE.md §13.4).
 * Fonctions **pures** (aucun accès base) : la ligne `User` est relue en base à chaque requête avec
 * `PLAN_POLICY_USER_SELECT`, puis passée ici avec l'heure courante.
 */

/** Statuts Prisma de l'essai (enum `TrialStatus`). */
export type TrialStatusRow = 'NONE' | 'ACTIVE' | 'ENDED' | 'INELIGIBLE';

/** Colonnes `User` lues par la politique (sélection Prisma). */
export const PLAN_POLICY_USER_SELECT = {
  plan: true,
  emailVerifiedAt: true,
  trialStatus: true,
  trialStartedAt: true,
  trialEndsAt: true,
  trialEndScreenSeenAt: true,
  proGrantedUntil: true,
} as const;

export interface PlanPolicyRow {
  /** Plan **payé** (`PRO` seulement avec un abonnement Pro ; reste `FREE` pendant l'essai). */
  readonly plan: Plan;
  readonly trialStatus: TrialStatusRow | string;
  readonly trialEndsAt: Date | null;
  readonly emailVerifiedAt?: Date | null;
  /** Pro offert par un admin jusqu'à cette date (source `gift`, phase 6 bis). */
  readonly proGrantedUntil?: Date | null;
}

export interface TrialRow extends PlanPolicyRow {
  readonly trialStartedAt: Date | null;
  readonly trialEndScreenSeenAt: Date | null;
}

/** Droits par origine du plan, tirés de la configuration (aucune valeur en dur). */
export interface PlanPolicyLimits {
  /** Analyses par jour d'un visiteur anonyme (par empreinte d'IP). */
  readonly anonAnalysesPerDay: number;
  readonly free: Entitlements;
  readonly trial: Entitlements;
  readonly subscription: Entitlements;
  /** Pro offert par un admin : mêmes droits que l'abonnement Pro. */
  readonly gift: Entitlements;
  /**
   * Retard des alertes Telegram par origine du plan, en secondes (docs/BOT.md §7, décision D4) : règle
   * **serveur** seulement, volontairement absente de `entitlementsSchema` (aucun droit public ajouté).
   */
  readonly telegramAlertDelaySeconds: Readonly<Record<PlanSource, number>>;
}

export interface PlanPolicy {
  /** Plan effectif : `PRO` avec un abonnement Pro, pendant l'essai actif ou le Pro offert. */
  readonly effectivePlan: Plan;
  /** Plan payé (colonne `User.plan`). */
  readonly paidPlan: Plan;
  readonly source: PlanSource;
  readonly trialActive: boolean;
  readonly emailVerified: boolean;
  readonly entitlements: Entitlements;
  /** Retard des alertes Telegram (s) : Gratuit = `BOT_FREE_ALERT_DELAY_SECONDS` (configurable), sinon 0. */
  readonly telegramAlertDelaySeconds: number;
}

/**
 * Retard Gratuit des alertes Telegram, lu dans `config.bot.freeAlertDelaySeconds` (variable
 * `BOT_FREE_ALERT_DELAY_SECONDS`, validée par la configuration du bot) ; absent ou invalide = valeur du contrat.
 */
function freeTelegramAlertDelaySeconds(config: AppConfig): number {
  const bot = (config as AppConfig & { readonly bot?: { readonly freeAlertDelaySeconds?: number } }).bot;
  const value = bot?.freeAlertDelaySeconds;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : BOT_FREE_ALERT_DELAY_SECONDS;
}

/**
 * Droits par origine du plan. Le radar suit le catalogue ET le drapeau du serveur (`config.radar.enabled`, décision
 * D3) via `withRadarAvailability`, seule règle de combinaison : `GET billing/plans`, la session et les gardes suivent.
 */
export function planPolicyLimits(config: AppConfig): PlanPolicyLimits {
  const radarOpen = config.radar.enabled;
  const subscription: Entitlements = withRadarAvailability(
    {
      analysesPerDay: null,
      maxActiveWatches: config.watch.proLimit,
      pushAlerts: true,
      walletScansPerDay: config.wallet.dailyLimitPro,
      alertHistoryDays: config.watch.proAlertHistoryDays,
      radar: PUBLIC_PLAN_CATALOG.pro.entitlements.radar,
    },
    radarOpen,
  );
  return {
    anonAnalysesPerDay: config.analysis.anonDailyLimit,
    free: withRadarAvailability(
      {
        analysesPerDay: config.analysis.freeDailyLimit,
        maxActiveWatches: config.watch.freeLimit,
        pushAlerts: false,
        walletScansPerDay: 0,
        alertHistoryDays: config.watch.freeAlertHistoryDays,
        radar: PUBLIC_PLAN_CATALOG.free.entitlements.radar,
      },
      radarOpen,
    ),
    trial: withRadarAvailability(
      {
        analysesPerDay: config.analysis.trialDailyLimit,
        maxActiveWatches: config.watch.proLimit,
        pushAlerts: true,
        walletScansPerDay: config.wallet.dailyLimitTrial,
        alertHistoryDays: config.watch.proAlertHistoryDays,
        radar: PUBLIC_PLAN_CATALOG.trial.entitlements.radar,
      },
      radarOpen,
    ),
    subscription,
    // Pro offert : mêmes droits que l'abonnement (drapeau du radar déjà appliqué).
    gift: subscription,
    telegramAlertDelaySeconds: { free: freeTelegramAlertDelaySeconds(config), trial: 0, subscription: 0, gift: 0 },
  };
}

/**
 * Accès au radar (v1.1, docs/RADAR.md) : uniquement le droit `radar` de la politique (Pro, essai actif, Pro
 * offert) ; visiteur anonyme (`null`) = non. Aucune autre règle ici : le plan reste décidé par `resolvePlanPolicy`.
 */
export function hasRadarAccess(policy: Pick<PlanPolicy, 'entitlements'> | null): boolean {
  return policy?.entitlements.radar === true;
}

/** Essai actif ⇔ `ACTIVE` et échéance strictement future : les droits s'arrêtent à la seconde (le job peut être en retard). */
export function isTrialActive(row: Pick<PlanPolicyRow, 'trialStatus' | 'trialEndsAt'>, now: Date): boolean {
  return row.trialStatus === 'ACTIVE' && row.trialEndsAt !== null && row.trialEndsAt.getTime() > now.getTime();
}

/** Pro offert en cours ⇔ échéance strictement future. */
export function isGiftActive(row: Pick<PlanPolicyRow, 'proGrantedUntil'>, now: Date): boolean {
  return !!row.proGrantedUntil && row.proGrantedUntil.getTime() > now.getTime();
}

/** Priorité : abonnement Pro > essai actif > Pro offert > Gratuit. */
export function resolvePlanPolicy(row: PlanPolicyRow, limits: PlanPolicyLimits, now: Date): PlanPolicy {
  const trialActive = isTrialActive(row, now);
  const source: PlanSource =
    row.plan === 'PRO' ? 'subscription' : trialActive ? 'trial' : isGiftActive(row, now) ? 'gift' : 'free';
  return {
    effectivePlan: source === 'free' ? 'FREE' : 'PRO',
    paidPlan: row.plan,
    source,
    trialActive,
    emailVerified: row.emailVerifiedAt !== null && row.emailVerifiedAt !== undefined,
    entitlements: limits[source],
    telegramAlertDelaySeconds: limits.telegramAlertDelaySeconds[source],
  };
}

/** Livraison Telegram d'une alerte : disponible à `createdAt + délai du plan` ; `delayed` = message « Pro plus tôt ». */
export interface TelegramAlertSchedule {
  readonly availableAt: Date;
  readonly delayed: boolean;
}

/**
 * Planification d'une `TelegramAlertDelivery` (docs/BOT.md §7) depuis la politique **relue au moment de la
 * création de l'alerte** : Gratuit retardé, Pro / essai actif / Pro offert immédiats.
 */
export function telegramAlertSchedule(policy: Pick<PlanPolicy, 'telegramAlertDelaySeconds'>, alertCreatedAt: Date): TelegramAlertSchedule {
  const delayMs = policy.telegramAlertDelaySeconds * 1_000;
  return { availableAt: new Date(alertCreatedAt.getTime() + delayMs), delayed: delayMs > 0 };
}

const TRIAL_STATUS: Readonly<Record<TrialStatusRow, TrialStatus>> = {
  NONE: 'none',
  ACTIVE: 'active',
  ENDED: 'ended',
  INELIGIBLE: 'ineligible',
};

const DAY_MS = 86_400_000;

/** Statut exposé : un essai `ACTIVE` dont l'échéance est passée est déjà `ended` (job pas encore passé). */
export function trialStatusOf(row: Pick<PlanPolicyRow, 'trialStatus' | 'trialEndsAt'>, now: Date): TrialStatus {
  if (row.trialStatus === 'ACTIVE') return isTrialActive(row, now) ? 'active' : 'ended';
  return TRIAL_STATUS[row.trialStatus as TrialStatusRow] ?? 'none';
}

/**
 * État d'essai détaillé (contrat `TrialDetails`) : jours restants, écran de fin dû (dernières 24 h de
 * l'essai ou essai terminé, sans abonnement Pro, écran pas encore vu), message neutre d'inéligibilité.
 */
export function buildTrialDetails(row: TrialRow, now: Date): TrialDetails {
  const status = trialStatusOf(row, now);
  const active = status === 'active';
  const lastDay = active && row.trialEndsAt !== null && row.trialEndsAt.getTime() - now.getTime() <= DAY_MS;
  const endScreenDue = row.plan !== 'PRO' && row.trialEndScreenSeenAt === null && (lastDay || (status === 'ended' && row.trialStartedAt !== null));
  return {
    status,
    startedAt: row.trialStartedAt?.toISOString() ?? null,
    endsAt: row.trialEndsAt?.toISOString() ?? null,
    daysRemaining: active && row.trialEndsAt ? trialDaysRemaining(row.trialEndsAt, now) : null,
    endScreenDue,
    notice: status === 'ineligible' ? TRIAL_INELIGIBLE_NOTICE : null,
  };
}
