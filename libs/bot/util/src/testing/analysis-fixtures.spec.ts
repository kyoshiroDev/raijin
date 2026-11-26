import { ALERT_TYPES, alertSchema, analysisResultSchema, quotaInfoSchema } from '@raijin/shared-contracts';
import { makeBotAlert, makeBotAnalysis, makeBotQuota } from './analysis-fixtures';

describe('fixtures du bot', () => {
  it.each(['safe', 'warn', 'danger'] as const)('analyse %s conforme au contrat', (verdict) => {
    expect(analysisResultSchema.safeParse(makeBotAnalysis({ verdict })).success).toBe(true);
  });

  it('analyse dégradée conforme', () => {
    const analysis = makeBotAnalysis({ checks: { rugcheck: { status: 'unavailable', reasonCodes: ['DATA_UNAVAILABLE'] } } });
    expect(analysis.degraded).toBe(true);
    expect(analysisResultSchema.safeParse(analysis).success).toBe(true);
  });

  it.each(ALERT_TYPES)('alerte %s conforme', (type) => {
    expect(alertSchema.safeParse(makeBotAlert(type)).success).toBe(true);
  });

  it('quota conforme', () => {
    expect(quotaInfoSchema.safeParse(makeBotQuota()).success).toBe(true);
  });
});
