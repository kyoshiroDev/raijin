import { BOT_FIXTURE_MINTS, makeBotAlert } from '@raijin/bot-util';
import { botAccountSchema, botScanResponseSchema } from '@raijin/shared-contracts';
import { RaijinApiError } from '../api/raijin-api';
import { FAKE_ALERT_LEASE_MS, FakeRaijinApi } from './fake-raijin-api';

const CODE = 'c'.repeat(32);
const scan = (api: FakeRaijinApi, mint: string = BOT_FIXTURE_MINTS.warn) =>
  api.scan({ mint, telegramUserId: '42', chatKind: 'private', trigger: 'paste' });

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof RaijinApiError) return error.code;
    throw error;
  }
  return 'none';
}

describe('FakeRaijinApi', () => {
  it('compte non lié : 5 analyses par jour, réponses conformes au contrat', async () => {
    const api = new FakeRaijinApi(() => Date.parse('2026-11-26T10:00:00.000Z'));
    for (let i = 0; i < 5; i++) expect(botScanResponseSchema.safeParse(await scan(api)).success).toBe(true);
    expect(await code(scan(api))).toBe('QUOTA_EXCEEDED');
  });

  it('liaison : code à usage unique, alertes actives (D3), compte déjà lié refusé', async () => {
    const api = new FakeRaijinApi();
    api.issueLinkCode(CODE, { plan: 'PRO', trialActive: true });
    const account = await api.link({ code: CODE, telegramUserId: '42' });
    expect(botAccountSchema.parse(account)).toMatchObject({ linked: true, plan: 'PRO', alertsEnabled: true });
    expect(account.maskedEmail).toBe('u••••r@raijinshield.com');
    expect(await code(api.link({ code: CODE, telegramUserId: '43' }))).toBe('BOT_LINK_CODE_INVALID');
    api.issueLinkCode(CODE);
    expect(await code(api.link({ code: CODE, telegramUserId: '42' }))).toBe('BOT_ACCOUNT_ALREADY_LINKED');
    await api.unlink('42');
    expect(api.accounts.get('42')).toMatchObject({ linked: false, alertsEnabled: false });
  });

  it('suivis : compte lié requis, limite du plan', async () => {
    const api = new FakeRaijinApi();
    expect(await code(api.addWatch('42', BOT_FIXTURE_MINTS.warn))).toBe('BOT_ACCOUNT_NOT_LINKED');
    api.issueLinkCode(CODE);
    await api.link({ code: CODE, telegramUserId: '42' });
    await expect(api.addWatch('42', BOT_FIXTURE_MINTS.warn)).resolves.toMatchObject({ created: true });
    await expect(api.addWatch('42', BOT_FIXTURE_MINTS.warn)).resolves.toMatchObject({ created: false });
    await api.addWatch('42', BOT_FIXTURE_MINTS.safe);
    await api.addWatch('42', BOT_FIXTURE_MINTS.danger);
    expect(await code(api.addWatch('42', BOT_FIXTURE_MINTS.degraded))).toBe('WATCH_LIMIT_REACHED');
    expect((await api.listWatches('42')).items).toHaveLength(3);
  });

  it('erreurs d’analyse et pannes injectées', async () => {
    const api = new FakeRaijinApi();
    api.setAnalysis(BOT_FIXTURE_MINTS.danger, 'TOKEN_NOT_FOUND');
    expect(await code(scan(api, BOT_FIXTURE_MINTS.danger))).toBe('TOKEN_NOT_FOUND');
    api.failNext('scan', new RaijinApiError(503, 'UPSTREAM_UNAVAILABLE'));
    expect(await code(scan(api))).toBe('UPSTREAM_UNAVAILABLE');
    await expect(scan(api)).resolves.toBeDefined();
  });

  it('boîte d’envoi : livraisons dues seulement, 403 → blocked coupe les alertes', async () => {
    let now = 0;
    const api = new FakeRaijinApi(() => now);
    api.issueLinkCode(CODE);
    await api.link({ code: CODE, telegramUserId: '42' });
    const delivery = { id: '7d1f7f3a-1c2b-4d5e-8f90-a1b2c3d4e5f6', telegramUserId: '42', lang: 'en' as const, delayed: true, alert: makeBotAlert() };
    api.enqueueDelivery(delivery, 600_000);
    expect((await api.claimAlertDeliveries({ limit: 10 })).deliveries).toHaveLength(0);
    now = 600_000;
    expect((await api.claimAlertDeliveries({ limit: 10 })).deliveries).toEqual([delivery]);
    expect((await api.claimAlertDeliveries({ limit: 10 })).deliveries).toHaveLength(0);
    await api.reportAlertResult(delivery.id, { status: 'blocked' });
    expect(api.accounts.get('42')?.alertsEnabled).toBe(false);
    expect(api.openDeliveries()).toBe(0);
  });

  it('boîte d’envoi : bail de 5 min, retry repoussé, résultat idempotent', async () => {
    let now = 0;
    const api = new FakeRaijinApi(() => now);
    const delivery = { id: '7d1f7f3a-1c2b-4d5e-8f90-a1b2c3d4e5f6', telegramUserId: '42', lang: 'en' as const, delayed: false, alert: makeBotAlert() };
    api.enqueueDelivery(delivery);
    expect((await api.claimAlertDeliveries({ limit: 10 })).deliveries).toHaveLength(1);
    now = FAKE_ALERT_LEASE_MS - 1;
    expect((await api.claimAlertDeliveries({ limit: 10 })).deliveries).toHaveLength(0);
    now = FAKE_ALERT_LEASE_MS;
    expect((await api.claimAlertDeliveries({ limit: 10 })).deliveries).toHaveLength(1);
    await api.reportAlertResult(delivery.id, { status: 'retry', retryAfterSeconds: 30 });
    expect((await api.claimAlertDeliveries({ limit: 10 })).deliveries).toHaveLength(0);
    now += 30_000;
    expect((await api.claimAlertDeliveries({ limit: 10 })).deliveries).toHaveLength(1);
    await api.reportAlertResult(delivery.id, { status: 'sent' });
    await api.reportAlertResult(delivery.id, { status: 'retry', retryAfterSeconds: 1 });
    now += FAKE_ALERT_LEASE_MS + 1_000;
    expect((await api.claimAlertDeliveries({ limit: 10 })).deliveries).toHaveLength(0);
    expect(api.openDeliveries()).toBe(0);
  });
});
