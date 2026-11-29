import { RADAR_REFRESH_MINUTES_MAX, RADAR_REFRESH_MINUTES_MIN, RADAR_WINDOW_HOURS_MAX, radarAccessResponseSchema } from '@raijin/shared-contracts';
import { SHAPE_RADAR_REFRESH_MINUTES_MAX, SHAPE_RADAR_REFRESH_MINUTES_MIN, SHAPE_RADAR_WINDOW_HOURS_MAX, readRadarAccess } from './radar-access-shape';

const valid = { enabled: true, allowed: false, windowHours: 24, refreshMinutes: 5 };

describe('readRadarAccess (sans Zod)', () => {
  it('reprend les bornes des contrats', () => {
    expect(SHAPE_RADAR_WINDOW_HOURS_MAX).toBe(RADAR_WINDOW_HOURS_MAX);
    expect(SHAPE_RADAR_REFRESH_MINUTES_MIN).toBe(RADAR_REFRESH_MINUTES_MIN);
    expect(SHAPE_RADAR_REFRESH_MINUTES_MAX).toBe(RADAR_REFRESH_MINUTES_MAX);
  });

  it('accepte et rejette comme radarAccessResponseSchema', () => {
    const samples: unknown[] = [
      valid,
      { ...valid, allowed: true },
      { ...valid, enabled: false },
      { ...valid, enabled: false, allowed: true },
      { ...valid, enabled: 'true' },
      { ...valid, enabled: undefined },
      { allowed: true, windowHours: 24, refreshMinutes: 5 },
      { ...valid, extra: 'retiré' },
      { ...valid, windowHours: 1, refreshMinutes: 1 },
      { ...valid, windowHours: RADAR_WINDOW_HOURS_MAX, refreshMinutes: RADAR_REFRESH_MINUTES_MAX },
      { ...valid, windowHours: 0 },
      { ...valid, windowHours: RADAR_WINDOW_HOURS_MAX + 1 },
      { ...valid, windowHours: 1.5 },
      { ...valid, windowHours: '24' },
      { ...valid, refreshMinutes: 0 },
      { ...valid, refreshMinutes: RADAR_REFRESH_MINUTES_MAX + 1 },
      { ...valid, refreshMinutes: Number.NaN },
      { ...valid, allowed: 'false' },
      { ...valid, allowed: undefined },
      { windowHours: 24, refreshMinutes: 5 },
      null,
      [],
      'radar',
    ];
    for (const sample of samples) {
      const expected = radarAccessResponseSchema.safeParse(sample);
      if (expected.success) {
        expect(readRadarAccess(sample)).toEqual(expected.data);
      } else {
        expect(() => readRadarAccess(sample), JSON.stringify(sample)).toThrow();
      }
    }
  });
});
