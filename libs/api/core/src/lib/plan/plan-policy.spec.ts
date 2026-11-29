import { BOT_FREE_ALERT_DELAY_SECONDS, PUBLIC_PLAN_CATALOG, TRIAL_INELIGIBLE_NOTICE, entitlementsSchema, trialDetailsSchema } from '@raijin/shared-contracts';
import type { AppConfig } from '../config/app-config';
import { testConfig } from '../../testing/test-config';
import {
  buildTrialDetails,
  hasRadarAccess,
  isTrialActive,
  planPolicyLimits,
  resolvePlanPolicy,
  telegramAlertSchedule,
  trialStatusOf,
  type TrialRow,
} from './plan-policy';

const NOW = new Date('2026-11-22T10:00:00.000Z');
const HOUR = 3_600_000;
// Radar ouvert (`RADAR_ENABLED=1`) : droits du catalogue ; le radar coupé est couvert plus bas (décision D3).
const limits = planPolicyLimits(testConfig({ RADAR_ENABLED: '1' }));

function row(overrides: Partial<TrialRow> = {}): TrialRow {
  return {
    plan: 'FREE',
    trialStatus: 'NONE',
    trialStartedAt: null,
    trialEndsAt: null,
    trialEndScreenSeenAt: null,
    emailVerifiedAt: NOW,
    ...overrides,
  };
}

describe('planPolicyLimits', () => {
  it('reprend les valeurs par défaut de la configuration (PROMPT.md §4.4)', () => {
    expect(limits).toEqual({
      anonAnalysesPerDay: 3,
      free: { analysesPerDay: 5, maxActiveWatches: 3, pushAlerts: false, walletScansPerDay: 0, alertHistoryDays: 30, radar: false },
      trial: { analysesPerDay: 50, maxActiveWatches: 50, pushAlerts: true, walletScansPerDay: 10, alertHistoryDays: 90, radar: true },
      subscription: { analysesPerDay: null, maxActiveWatches: 50, pushAlerts: true, walletScansPerDay: 20, alertHistoryDays: 90, radar: true },
      gift: { analysesPerDay: null, maxActiveWatches: 50, pushAlerts: true, walletScansPerDay: 20, alertHistoryDays: 90, radar: true },
      telegramAlertDelaySeconds: { free: 600, trial: 0, subscription: 0, gift: 0 },
    });
    for (const value of [limits.free, limits.trial, limits.subscription]) expect(entitlementsSchema.parse(value)).toEqual(value);
  });

  it('suit la configuration (aucune valeur en dur)', () => {
    const custom = planPolicyLimits(
      testConfig({ FREE_ANALYSIS_DAILY_LIMIT: '7', TRIAL_ANALYSIS_DAILY_LIMIT: '40', FREE_WATCH_LIMIT: '2', WALLET_SCAN_DAILY_LIMIT_TRIAL: '4', ANON_ANALYSIS_DAILY_LIMIT: '1' }),
    );
    expect(custom.anonAnalysesPerDay).toBe(1);
    expect(custom.free).toMatchObject({ analysesPerDay: 7, maxActiveWatches: 2 });
    expect(custom.trial).toMatchObject({ analysesPerDay: 40, walletScansPerDay: 4 });
  });
});

describe('délai des alertes Telegram (docs/BOT.md §7, D4)', () => {
  const withBot = (bot: unknown) => planPolicyLimits({ ...testConfig(), bot } as unknown as AppConfig);
  const FUTURE = new Date(NOW.getTime() + HOUR);

  it('Gratuit retardé, Pro / essai actif / Pro offert immédiats', () => {
    expect(BOT_FREE_ALERT_DELAY_SECONDS).toBe(600);
    expect(resolvePlanPolicy(row(), limits, NOW).telegramAlertDelaySeconds).toBe(BOT_FREE_ALERT_DELAY_SECONDS);
    expect(resolvePlanPolicy(row({ plan: 'PRO' }), limits, NOW).telegramAlertDelaySeconds).toBe(0);
    expect(resolvePlanPolicy(row({ trialStatus: 'ACTIVE', trialEndsAt: FUTURE }), limits, NOW).telegramAlertDelaySeconds).toBe(0);
    expect(resolvePlanPolicy(row({ proGrantedUntil: FUTURE }), limits, NOW).telegramAlertDelaySeconds).toBe(0);
  });

  it("essai ou Pro offert échus : retour au délai Gratuit à la seconde", () => {
    expect(resolvePlanPolicy(row({ trialStatus: 'ACTIVE', trialEndsAt: NOW }), limits, NOW).telegramAlertDelaySeconds).toBe(600);
    expect(resolvePlanPolicy(row({ trialStatus: 'ENDED', trialEndsAt: NOW }), limits, NOW).telegramAlertDelaySeconds).toBe(600);
    expect(resolvePlanPolicy(row({ proGrantedUntil: NOW }), limits, NOW).telegramAlertDelaySeconds).toBe(600);
  });

  it('suit la configuration (config.bot.freeAlertDelaySeconds) ; valeur absente ou invalide = contrat', () => {
    expect(withBot({ freeAlertDelaySeconds: 120 }).telegramAlertDelaySeconds).toEqual({ free: 120, trial: 0, subscription: 0, gift: 0 });
    expect(withBot({ freeAlertDelaySeconds: 0 }).telegramAlertDelaySeconds.free).toBe(0);
    for (const bad of [-1, 1.5, Number.NaN, '600', undefined]) expect(withBot({ freeAlertDelaySeconds: bad }).telegramAlertDelaySeconds.free).toBe(600);
    expect(withBot(undefined).telegramAlertDelaySeconds.free).toBe(600);
  });

  it("n'ajoute aucun droit public (entitlementsSchema inchangé)", () => {
    const policy = resolvePlanPolicy(row(), limits, NOW);
    expect(policy.entitlements).not.toHaveProperty('telegramAlertDelaySeconds');
    expect(Object.keys(entitlementsSchema.shape)).not.toContain('telegramAlertDelaySeconds');
  });

  it('telegramAlertSchedule : disponibilité et mention « Pro plus tôt »', () => {
    expect(telegramAlertSchedule(resolvePlanPolicy(row(), limits, NOW), NOW)).toEqual({ availableAt: new Date(NOW.getTime() + 600_000), delayed: true });
    expect(telegramAlertSchedule(resolvePlanPolicy(row({ plan: 'PRO' }), limits, NOW), NOW)).toEqual({ availableAt: NOW, delayed: false });
  });
});

describe('resolvePlanPolicy', () => {
  it('Gratuit sans essai', () => {
    expect(resolvePlanPolicy(row(), limits, NOW)).toEqual({
      effectivePlan: 'FREE',
      paidPlan: 'FREE',
      source: 'free',
      trialActive: false,
      emailVerified: true,
      entitlements: limits.free,
      telegramAlertDelaySeconds: 600,
    });
  });

  it('essai actif : Pro avec analyses plafonnées', () => {
    const policy = resolvePlanPolicy(row({ trialStatus: 'ACTIVE', trialEndsAt: new Date(NOW.getTime() + 1_000) }), limits, NOW);
    expect(policy).toMatchObject({ effectivePlan: 'PRO', paidPlan: 'FREE', source: 'trial', trialActive: true });
    expect(policy.entitlements).toBe(limits.trial);
  });

  it("les droits de l'essai s'arrêtent à la seconde, même si le job n'est pas passé", () => {
    const exact = resolvePlanPolicy(row({ trialStatus: 'ACTIVE', trialEndsAt: NOW }), limits, NOW);
    expect(exact).toMatchObject({ source: 'free', trialActive: false, effectivePlan: 'FREE' });
    expect(isTrialActive({ trialStatus: 'ACTIVE', trialEndsAt: null }, NOW)).toBe(false);
    expect(isTrialActive({ trialStatus: 'ENDED', trialEndsAt: new Date(NOW.getTime() + HOUR) }, NOW)).toBe(false);
  });

  it("l'abonnement Pro prime sur l'essai", () => {
    const policy = resolvePlanPolicy(row({ plan: 'PRO', trialStatus: 'ACTIVE', trialEndsAt: new Date(NOW.getTime() + HOUR) }), limits, NOW);
    expect(policy).toMatchObject({ source: 'subscription', effectivePlan: 'PRO', trialActive: true });
    expect(policy.entitlements.analysesPerDay).toBeNull();
  });

  it('e-mail non vérifié signalé (suivis et push le refusent ailleurs)', () => {
    expect(resolvePlanPolicy(row({ emailVerifiedAt: null }), limits, NOW).emailVerified).toBe(false);
    expect(resolvePlanPolicy({ plan: 'FREE', trialStatus: 'NONE', trialEndsAt: null }, limits, NOW).emailVerified).toBe(false);
  });
});

describe('resolvePlanPolicy — Pro offert (gift, phase 6 bis)', () => {
  const until = new Date(NOW.getTime() + 10 * 24 * HOUR);

  it('Pro offert en cours : Pro, source gift, droits de l’abonnement', () => {
    const policy = resolvePlanPolicy({ ...row(), proGrantedUntil: until }, limits, NOW);
    expect(policy).toMatchObject({ effectivePlan: 'PRO', paidPlan: 'FREE', source: 'gift', trialActive: false });
    expect(policy.entitlements).toEqual(limits.subscription);
  });

  it('priorité : abonnement > essai > offert > gratuit ; échéance à la seconde', () => {
    expect(resolvePlanPolicy({ ...row({ plan: 'PRO' }), proGrantedUntil: until }, limits, NOW).source).toBe('subscription');
    expect(resolvePlanPolicy({ ...row({ trialStatus: 'ACTIVE', trialEndsAt: until }), proGrantedUntil: until }, limits, NOW).source).toBe('trial');
    expect(resolvePlanPolicy({ ...row(), proGrantedUntil: NOW }, limits, NOW).source).toBe('free');
    expect(resolvePlanPolicy({ ...row(), proGrantedUntil: null }, limits, NOW).source).toBe('free');
  });
});

describe('buildTrialDetails', () => {
  const started = new Date(NOW.getTime() - 3 * 24 * HOUR);

  it('aucun essai', () => {
    expect(buildTrialDetails(row(), NOW)).toEqual({ status: 'none', startedAt: null, endsAt: null, daysRemaining: null, endScreenDue: false, notice: null });
  });

  it('essai actif : jours restants arrondis au supérieur, pas d’écran de fin', () => {
    const details = buildTrialDetails(row({ trialStatus: 'ACTIVE', trialStartedAt: started, trialEndsAt: new Date(NOW.getTime() + 4 * 24 * HOUR - HOUR) }), NOW);
    expect(trialDetailsSchema.parse(details)).toEqual(details);
    expect(details).toMatchObject({ status: 'active', daysRemaining: 4, endScreenDue: false, notice: null });
  });

  it('dernières 24 h : écran de fin dû, sauf déjà vu ou abonné', () => {
    const base = row({ trialStatus: 'ACTIVE', trialStartedAt: started, trialEndsAt: new Date(NOW.getTime() + 23 * HOUR) });
    expect(buildTrialDetails(base, NOW)).toMatchObject({ endScreenDue: true, daysRemaining: 1 });
    expect(buildTrialDetails({ ...base, trialEndScreenSeenAt: NOW }, NOW).endScreenDue).toBe(false);
    expect(buildTrialDetails({ ...base, plan: 'PRO' }, NOW).endScreenDue).toBe(false);
  });

  it('échéance passée sans job : statut ended, écran de fin dû', () => {
    const details = buildTrialDetails(row({ trialStatus: 'ACTIVE', trialStartedAt: started, trialEndsAt: new Date(NOW.getTime() - 1) }), NOW);
    expect(details).toMatchObject({ status: 'ended', daysRemaining: null, endScreenDue: true });
  });

  it('essai terminé : écran dû tant que non vu et sans abonnement', () => {
    const ended = row({ trialStatus: 'ENDED', trialStartedAt: started, trialEndsAt: new Date(NOW.getTime() - HOUR) });
    expect(buildTrialDetails(ended, NOW).endScreenDue).toBe(true);
    expect(buildTrialDetails({ ...ended, trialEndScreenSeenAt: NOW }, NOW).endScreenDue).toBe(false);
    expect(buildTrialDetails({ ...ended, plan: 'PRO' }, NOW).endScreenDue).toBe(false);
  });

  it('inéligible : message neutre, jamais le motif', () => {
    expect(buildTrialDetails(row({ trialStatus: 'INELIGIBLE' }), NOW)).toMatchObject({ status: 'ineligible', notice: TRIAL_INELIGIBLE_NOTICE, endScreenDue: false });
    expect(trialStatusOf({ trialStatus: 'INCONNU', trialEndsAt: null }, NOW)).toBe('none');
  });
});

describe('hasRadarAccess (radar v1.1, décisions O1 et O4)', () => {
  const DAY = 24 * HOUR;
  const policy = (overrides: Partial<TrialRow>) => resolvePlanPolicy(row(overrides), limits, NOW);

  it('Pro payé : oui', () => {
    expect(hasRadarAccess(policy({ plan: 'PRO' }))).toBe(true);
  });

  it('essai Pro actif : oui (comme le scan de wallet)', () => {
    expect(hasRadarAccess(policy({ trialStatus: 'ACTIVE', trialStartedAt: new Date(NOW.getTime() - DAY), trialEndsAt: new Date(NOW.getTime() + DAY) }))).toBe(true);
  });

  it('Pro offert en cours : oui ; échu : non', () => {
    expect(hasRadarAccess(policy({ proGrantedUntil: new Date(NOW.getTime() + DAY) }))).toBe(true);
    expect(hasRadarAccess(policy({ proGrantedUntil: new Date(NOW.getTime() - 1) }))).toBe(false);
  });

  it('Gratuit : non', () => {
    expect(hasRadarAccess(policy({}))).toBe(false);
  });

  it('essai échu (job pas encore passé), terminé ou inéligible : non', () => {
    expect(hasRadarAccess(policy({ trialStatus: 'ACTIVE', trialEndsAt: NOW }))).toBe(false);
    expect(hasRadarAccess(policy({ trialStatus: 'ENDED', trialEndsAt: new Date(NOW.getTime() - DAY) }))).toBe(false);
    expect(hasRadarAccess(policy({ trialStatus: 'INELIGIBLE' }))).toBe(false);
  });

  it('visiteur anonyme : non', () => {
    expect(hasRadarAccess(null)).toBe(false);
  });

  it('radar coupé (décision D3) : droit retiré des 4 jeux de droits, rien d’autre ne change', () => {
    const off = planPolicyLimits(testConfig({ RADAR_ENABLED: '0' }));
    for (const source of ['free', 'trial', 'subscription', 'gift'] as const) {
      expect(off[source]).toEqual({ ...limits[source], radar: false });
      expect(entitlementsSchema.parse(off[source])).toEqual(off[source]);
    }
    expect(off.telegramAlertDelaySeconds).toEqual(limits.telegramAlertDelaySeconds);
    expect(hasRadarAccess(resolvePlanPolicy(row({ plan: 'PRO' }), off, NOW))).toBe(false);
    expect(hasRadarAccess(resolvePlanPolicy(row({ trialStatus: 'ACTIVE', trialEndsAt: new Date(NOW.getTime() + HOUR) }), off, NOW))).toBe(false);
    expect(hasRadarAccess(resolvePlanPolicy(row({ proGrantedUntil: new Date(NOW.getTime() + HOUR) }), off, NOW))).toBe(false);
    // Sans valeur en test : coupé (défaut sûr).
    expect(planPolicyLimits(testConfig()).subscription.radar).toBe(false);
  });

  it('le droit vient du catalogue public (une seule source)', () => {
    expect(limits.free.radar).toBe(PUBLIC_PLAN_CATALOG.free.entitlements.radar);
    expect(limits.trial.radar).toBe(PUBLIC_PLAN_CATALOG.trial.entitlements.radar);
    expect(limits.subscription.radar).toBe(PUBLIC_PLAN_CATALOG.pro.entitlements.radar);
  });
});
