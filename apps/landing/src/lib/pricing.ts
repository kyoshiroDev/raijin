import {
  PUBLIC_PLAN_CATALOG,
  trialOfferText,
  withRadarAvailability,
  yearlySavingsPercent,
  type Entitlements,
  type PublicPlanCatalog,
} from '@raijin/shared-contracts';
import { RADAR_OPEN } from './radar-flag';

/**
 * Tarifs affichés par la landing, lus **au build** dans `PUBLIC_PLAN_CATALOG` (docs/ARCHITECTURE.md §15.2) :
 * aucune valeur en dur, aucun appel à l'API. Changer un prix = modifier le catalogue et reconstruire.
 */

/** Prix au format français (« 14,90 € »), espaces insécables normalisés. */
export function formatPrice(amountCents: number, currency: string): string {
  return new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency,
    minimumFractionDigits: amountCents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })
    .format(amountCents / 100)
    .replace(/\u202f|\u00a0/g, '\u00a0');
}

/**
 * Radar des nouveaux tokens (v1.1, docs/RADAR.md) : affiché si `entitlements.radar` (Pro et essai) **et** si le radar
 * est ouvert au build (`RADAR_ENABLED=1`, décision D3) : droits effectifs via `withRadarAvailability`.
 * Vocabulaire strictement informatif (`findForbiddenRadarWords`).
 */
export const RADAR_PRO_LINE = 'Radar des nouveaux tokens (informatif)';

/** Liste des droits d'un plan, en phrases courtes (mêmes valeurs que `GET billing/plans`). */
export function entitlementLines(entitlements: Entitlements): string[] {
  const lines: string[] = [];
  lines.push(
    entitlements.analysesPerDay === null
      ? 'Analyses illimitées'
      : `${entitlements.analysesPerDay} analyses par jour`,
  );
  lines.push(`${entitlements.maxActiveWatches} tokens suivis`);
  lines.push(entitlements.pushAlerts ? 'Alertes push et e-mail' : 'Alertes par e-mail');
  if (entitlements.walletScansPerDay > 0) {
    lines.push(`Scan de wallet (${entitlements.walletScansPerDay} par jour)`);
  }
  if (entitlements.radar) {
    lines.push(RADAR_PRO_LINE);
  }
  lines.push(`Historique des alertes : ${entitlements.alertHistoryDays} jours`);
  return lines;
}

export interface PricingView {
  readonly anonAnalysesPerDay: number;
  readonly trialDays: number;
  readonly trialOffer: string;
  readonly trialAnalysesPerDay: number | null;
  readonly proMaxActiveWatches: number;
  readonly free: { readonly analysesPerDay: number | null; readonly maxActiveWatches: number; readonly lines: string[] };
  readonly pro: {
    readonly monthly: string;
    readonly yearly: string;
    readonly yearlySavingsPercent: number;
    readonly monthlyCents: number;
    readonly yearlyCents: number;
    readonly currency: string;
    /** Radar effectivement inclus (plan Pro ET radar ouvert). */
    readonly radar: boolean;
    readonly lines: string[];
  };
}

/**
 * Vue des tarifs. `radarEnabled` : radar ouvert (défaut `RADAR_OPEN`, lu au build). Coupé, le radar disparaît des
 * droits affichés ; aucun prix ne change.
 */
export function buildPricingView(
  catalog: PublicPlanCatalog = PUBLIC_PLAN_CATALOG,
  radarEnabled: boolean = RADAR_OPEN,
): PricingView {
  const { trial } = catalog;
  const free = { entitlements: withRadarAvailability(catalog.free.entitlements, radarEnabled) };
  const pro = { ...catalog.pro, entitlements: withRadarAvailability(catalog.pro.entitlements, radarEnabled) };
  return {
    anonAnalysesPerDay: catalog.anonAnalysesPerDay,
    trialDays: trial.days,
    trialOffer: trialOfferText(trial.days),
    trialAnalysesPerDay: trial.entitlements.analysesPerDay,
    proMaxActiveWatches: pro.entitlements.maxActiveWatches,
    free: {
      analysesPerDay: free.entitlements.analysesPerDay,
      maxActiveWatches: free.entitlements.maxActiveWatches,
      lines: entitlementLines(free.entitlements),
    },
    pro: {
      monthly: formatPrice(pro.monthly.amountCents, pro.monthly.currency),
      yearly: formatPrice(pro.yearly.amountCents, pro.yearly.currency),
      yearlySavingsPercent: yearlySavingsPercent(pro.monthly.amountCents, pro.yearly.amountCents),
      monthlyCents: pro.monthly.amountCents,
      yearlyCents: pro.yearly.amountCents,
      currency: pro.monthly.currency,
      radar: pro.entitlements.radar,
      lines: entitlementLines(pro.entitlements),
    },
  };
}

export const PRICING = buildPricingView();
