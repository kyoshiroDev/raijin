import type { TelegramLinkCodeResponse, TelegramLinkStatus } from '@raijin/shared-contracts';

/** État de liaison Telegram conforme au contrat : bot configuré, compte non lié par défaut. */
export function fakeTelegramLinkStatus(overrides: Partial<TelegramLinkStatus> = {}): TelegramLinkStatus {
  return { available: true, linked: false, linkedAt: null, alertsEnabled: false, ...overrides };
}

/** Compte lié, alertes actives (décision D3 : activées à la liaison). */
export function fakeTelegramLinked(overrides: Partial<TelegramLinkStatus> = {}): TelegramLinkStatus {
  return fakeTelegramLinkStatus({ linked: true, linkedAt: '2026-11-20T09:30:00.000Z', alertsEnabled: true, ...overrides });
}

/** Deep link fictif (`RaijinShieldBot`, code de 32 caractères base64url), valable 10 min. */
export function fakeTelegramLinkCode(overrides: Partial<TelegramLinkCodeResponse> = {}): TelegramLinkCodeResponse {
  return {
    deepLink: 'https://t.me/RaijinShieldBot?start=link_AbCdEfGhIjKlMnOpQrStUvWxYz012345',
    expiresAt: '2026-11-26T10:10:00.000Z',
    ...overrides,
  };
}
