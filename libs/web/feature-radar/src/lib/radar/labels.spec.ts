import * as contracts from '@raijin/shared-contracts';
import * as labels from './labels';

describe('copies des constantes des contrats (écran radar sans Zod)', () => {
  it('sont identiques aux contrats', () => {
    expect(labels.RADAR_DISCLAIMER).toBe(contracts.RADAR_DISCLAIMER);
    expect(labels.SAFE_VERDICT_REMINDER).toBe(contracts.SAFE_VERDICT_REMINDER);
    expect(labels.DEFAULT_TRIAL_DAYS).toBe(contracts.DEFAULT_TRIAL_DAYS);
    expect(labels.ANALYSIS_CHECK_IDS).toEqual([...contracts.ANALYSIS_CHECK_IDS]);
    expect(labels.RADAR_KEY_CHECK_IDS).toEqual([...contracts.RADAR_KEY_CHECK_IDS]);
    expect(labels.RADAR_DISCOVERY_SOURCE_LABELS).toEqual(contracts.RADAR_DISCOVERY_SOURCE_LABELS);
    expect(labels.RADAR_CHECK_STATUS_LABELS).toEqual(contracts.RADAR_CHECK_STATUS_LABELS);
    expect(labels.RADAR_UNVERIFIED_REASON_LABELS).toEqual(contracts.RADAR_UNVERIFIED_REASON_LABELS);
  });

  it('trialOfferText donne la même phrase', () => {
    for (const days of [undefined, 1, 7, 14]) {
      expect(labels.trialOfferText(days)).toBe(contracts.trialOfferText(days));
    }
  });
});
