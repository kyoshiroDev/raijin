import { findForbiddenRadarWords, PUBLIC_PLAN_CATALOG, trialOfferText } from '@raijin/shared-contracts';
import { describe, expect, it } from 'vitest';
import faq from '../content/faq.json';
import { tarifsDescription } from './pages';
import { buildPricingView, entitlementLines, formatPrice, PRICING, RADAR_PRO_LINE } from './pricing';
import { RADAR_OPEN } from './radar-flag';

describe('tarifs affichés', () => {
  it('formate les prix en français', () => {
    expect(formatPrice(1490, 'EUR')).toBe('14,90\u00a0€');
    expect(formatPrice(14900, 'EUR')).toBe('149\u00a0€');
  });

  it('reprend exactement le catalogue partagé', () => {
    const { pro, free, trial, anonAnalysesPerDay } = PUBLIC_PLAN_CATALOG;
    expect(PRICING.pro.monthly).toBe(formatPrice(pro.monthly.amountCents, pro.monthly.currency));
    expect(PRICING.pro.yearly).toBe(formatPrice(pro.yearly.amountCents, pro.yearly.currency));
    expect(PRICING.pro.monthlyCents).toBe(pro.monthly.amountCents);
    expect(PRICING.anonAnalysesPerDay).toBe(anonAnalysesPerDay);
    expect(PRICING.free.analysesPerDay).toBe(free.entitlements.analysesPerDay);
    expect(PRICING.trialDays).toBe(trial.days);
    expect(PRICING.trialOffer).toBe(trialOfferText(trial.days));
    expect(PRICING.trialOffer).toBe('Essaie Pro gratuitement pendant 7 jours. Sans carte bancaire.');
    expect(PRICING.pro.yearlySavingsPercent).toBe(17);
  });

  it('suit une modification du catalogue (aucune valeur en dur)', () => {
    const view = buildPricingView({
      ...PUBLIC_PLAN_CATALOG,
      anonAnalysesPerDay: 2,
      pro: { ...PUBLIC_PLAN_CATALOG.pro, monthly: { interval: 'month', amountCents: 1290, currency: 'EUR' } },
    });
    expect(view.anonAnalysesPerDay).toBe(2);
    expect(view.pro.monthly).toBe('12,90\u00a0€');
  });

  it('décrit les droits sans promesse', () => {
    expect(entitlementLines(PUBLIC_PLAN_CATALOG.free.entitlements)).toEqual([
      '5 analyses par jour',
      '3 tokens suivis',
      'Alertes par e-mail',
      'Historique des alertes : 30 jours',
    ]);
    expect(entitlementLines(PUBLIC_PLAN_CATALOG.pro.entitlements)).toContain('Analyses illimitées');
    expect(entitlementLines(PUBLIC_PLAN_CATALOG.pro.entitlements)).toContain('Scan de wallet (20 par jour)');
  });

  it('radar ouvert (RADAR_ENABLED=1) : listé dans Pro seulement, sans vocabulaire interdit', () => {
    const view = buildPricingView(PUBLIC_PLAN_CATALOG, true);
    expect(view.pro.radar).toBe(true);
    expect(view.pro.lines).toContain(RADAR_PRO_LINE);
    expect(view.pro.lines.indexOf(RADAR_PRO_LINE)).toBe(
      view.pro.lines.findIndex((line) => line.startsWith('Scan de wallet')) + 1,
    );
    expect(view.free.lines).not.toContain(RADAR_PRO_LINE);
    expect(tarifsDescription(true)).toBe(
      'Gratuit pour quelques tokens par jour. Pro : analyses illimitées, alertes push, scan de wallet et radar des nouveaux tokens. Essai de 7 jours sans carte.',
    );
    const radarFaq = faq.find((item) => item.id === 'radar');
    expect(radarFaq?.answer).toContain('Pas un conseil en investissement');
    for (const text of [RADAR_PRO_LINE, tarifsDescription(true), radarFaq?.question ?? '', radarFaq?.answer ?? '']) {
      expect(findForbiddenRadarWords(text)).toEqual([]);
    }
  });

  it('radar coupé (défaut) : aucune mention, aucun prix ne change', () => {
    const closed = buildPricingView(PUBLIC_PLAN_CATALOG, false);
    const open = buildPricingView(PUBLIC_PLAN_CATALOG, true);
    expect(closed.pro.radar).toBe(false);
    expect([...closed.pro.lines, ...closed.free.lines].join(' ')).not.toMatch(/radar/i);
    expect(closed.pro.lines).toEqual(open.pro.lines.filter((line) => line !== RADAR_PRO_LINE));
    expect({ ...closed, pro: { ...closed.pro, radar: true, lines: [] } }).toEqual({
      ...open,
      pro: { ...open.pro, lines: [] },
    });
    expect(tarifsDescription(false)).not.toMatch(/radar/i);
    expect(tarifsDescription(false)).toBe(
      'Gratuit pour quelques tokens par jour. Pro : analyses illimitées, alertes push et scan de wallet. Essai de 7 jours sans carte.',
    );
    // Le catalogue partagé n'est pas modifié.
    expect(PUBLIC_PLAN_CATALOG.pro.entitlements.radar).toBe(true);
  });

  it('PRICING suit le drapeau du build (seule la valeur 1 ouvre)', () => {
    expect(RADAR_OPEN).toBe(process.env['RADAR_ENABLED'] === '1');
    expect(PRICING.pro.radar).toBe(RADAR_OPEN);
    expect(PRICING.pro.lines.includes(RADAR_PRO_LINE)).toBe(RADAR_OPEN);
  });
});
