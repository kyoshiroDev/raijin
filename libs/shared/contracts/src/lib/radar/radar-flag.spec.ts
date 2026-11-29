import { PUBLIC_PLAN_CATALOG } from '../billing/catalog';
import { RADAR_ERROR_MESSAGES } from './errors';
import { radarAccessResponseSchema } from './radar';
import { isRadarFlagOn, withRadarAvailability } from './radar-flag';

describe('drapeau du radar (décision D3)', () => {
  it('ne s’ouvre que sur « 1 »', () => {
    expect(isRadarFlagOn('1')).toBe(true);
    expect(isRadarFlagOn(' 1 ')).toBe(true);
    for (const raw of [undefined, null, '', '0', 'true', 'yes', 'on', 'TRUE', '01', '2']) {
      expect(isRadarFlagOn(raw)).toBe(false);
    }
  });

  it('retire le radar des droits effectifs quand il est coupé, sans toucher au reste', () => {
    const pro = PUBLIC_PLAN_CATALOG.pro.entitlements;
    expect(withRadarAvailability(pro, false)).toEqual({ ...pro, radar: false });
    expect(withRadarAvailability(pro, true)).toBe(pro);
    expect(withRadarAvailability(PUBLIC_PLAN_CATALOG.free.entitlements, true).radar).toBe(false);
    expect(pro.radar).toBe(true);
  });

  it('refuse un droit accordé sur un radar coupé', () => {
    const base = { windowHours: 24, refreshMinutes: 5 };
    expect(radarAccessResponseSchema.safeParse({ ...base, enabled: false, allowed: true }).success).toBe(false);
    expect(radarAccessResponseSchema.safeParse({ ...base, enabled: false, allowed: false }).success).toBe(true);
    expect(radarAccessResponseSchema.safeParse({ ...base, enabled: true, allowed: true }).success).toBe(true);
    expect(radarAccessResponseSchema.safeParse({ ...base, allowed: true }).success).toBe(false);
  });

  it('a un message neutre pour le radar coupé', () => {
    expect(RADAR_ERROR_MESSAGES.RADAR_DISABLED).toMatch(/pas disponible/);
  });
});
