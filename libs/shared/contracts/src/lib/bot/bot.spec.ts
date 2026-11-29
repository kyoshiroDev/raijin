import { apiErrorCodeSchema } from '../error';
import { quotaSubjectSchema } from '../analysis/quota';
import {
  BOT_ERROR_CODES,
  BOT_ERROR_MESSAGES,
  BOT_LINK_CODE_LENGTH,
  BOT_MASKED_EMAIL_MAX_LENGTH,
  BOT_PUBLIC_EMAIL_DOMAINS,
  BOT_START_LINK_PREFIX,
  BOT_START_PAYLOAD_MAX_LENGTH,
  adminTelegramQuerySchema,
  botAccountUpdateRequestSchema,
  botAlertResultRequestSchema,
  botLangFromLanguageCode,
  botLinkCodeSchema,
  botLinkResponseSchema,
  botProductEventSchema,
  botRefCodeSchema,
  botScanRequestSchema,
  maskBotEmail,
  telegramChatIdSchema,
  telegramLinkCodeResponseSchema,
  telegramUserIdSchema,
} from './index';

const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const CODE = 'A'.repeat(BOT_LINK_CODE_LENGTH - 2) + '_-';

describe('contrats du bot Telegram', () => {
  it('borne les identifiants Telegram (texte décimal, groupe négatif)', () => {
    expect(telegramUserIdSchema.safeParse('123456789').success).toBe(true);
    expect(telegramUserIdSchema.safeParse('-1').success).toBe(false);
    expect(telegramUserIdSchema.safeParse('0').success).toBe(false);
    expect(telegramChatIdSchema.safeParse('-1001234567890').success).toBe(true);
    expect(telegramChatIdSchema.safeParse('12a').success).toBe(false);
  });

  it('déduit la langue de language_code (fr… → fr, sinon en)', () => {
    expect(botLangFromLanguageCode('fr')).toBe('fr');
    expect(botLangFromLanguageCode('fr-CA')).toBe('fr');
    expect(botLangFromLanguageCode('FR')).toBe('fr');
    expect(botLangFromLanguageCode('en-US')).toBe('en');
    expect(botLangFromLanguageCode(undefined)).toBe('en');
  });

  it('tient le deep link de liaison dans la limite de 64 caractères de Telegram', () => {
    expect(botLinkCodeSchema.safeParse(CODE).success).toBe(true);
    expect(botLinkCodeSchema.safeParse(CODE.slice(1)).success).toBe(false);
    expect(botLinkCodeSchema.safeParse(CODE.slice(1) + '=').success).toBe(false);
    expect((BOT_START_LINK_PREFIX + CODE).length).toBeLessThanOrEqual(BOT_START_PAYLOAD_MAX_LENGTH);
    expect(botRefCodeSchema.safeParse('a'.repeat(60)).success).toBe(true);
    expect(botRefCodeSchema.safeParse('a'.repeat(61)).success).toBe(false);
    expect(botRefCodeSchema.safeParse('<script>').success).toBe(false);
  });

  it("n'accepte un deep link que vers https://t.me", () => {
    const expiresAt = '2026-11-26T12:00:00.000Z';
    expect(telegramLinkCodeResponseSchema.safeParse({ deepLink: `https://t.me/RaijinShieldBot?start=link_${CODE}`, expiresAt }).success).toBe(true);
    expect(telegramLinkCodeResponseSchema.safeParse({ deepLink: 'https://evil.example/RaijinShieldBot', expiresAt }).success).toBe(false);
    expect(telegramLinkCodeResponseSchema.safeParse({ deepLink: 'http://t.me/RaijinShieldBot', expiresAt }).success).toBe(false);
  });

  it('refuse une demande d’analyse sans mint valide ou avec des champs inconnus', () => {
    const base = { mint: MINT, telegramUserId: '42', chatKind: 'group', trigger: 'command' };
    expect(botScanRequestSchema.safeParse(base).success).toBe(true);
    expect(botScanRequestSchema.safeParse({ ...base, mint: 'pas-une-adresse' }).success).toBe(false);
    expect(botScanRequestSchema.safeParse({ ...base, text: 'message privé' }).success).toBe(false);
  });

  it('exige au moins un réglage dans la mise à jour du compte', () => {
    expect(botAccountUpdateRequestSchema.safeParse({}).success).toBe(false);
    expect(botAccountUpdateRequestSchema.safeParse({ alertsEnabled: false }).success).toBe(true);
  });

  it('borne le résultat d’envoi d’une alerte (retry_after obligatoire pour retry)', () => {
    expect(botAlertResultRequestSchema.safeParse({ status: 'retry', retryAfterSeconds: 30 }).success).toBe(true);
    expect(botAlertResultRequestSchema.safeParse({ status: 'retry' }).success).toBe(false);
    expect(botAlertResultRequestSchema.safeParse({ status: 'blocked' }).success).toBe(true);
  });

  it('refuse toute propriété inattendue dans les événements produit du bot', () => {
    expect(botProductEventSchema.safeParse({ type: 'bot_start', properties: { payload: 'link', lang: 'fr' } }).success).toBe(true);
    expect(botProductEventSchema.safeParse({ type: 'bot_group_added', properties: { title: 'Mon groupe' } }).success).toBe(false);
    expect(botProductEventSchema.safeParse({ type: 'bot_scan', properties: {} }).success).toBe(false);
  });

  it('accepte les seules périodes 7, 30 et 90 jours pour la carte admin', () => {
    expect(adminTelegramQuerySchema.parse({ days: '30' }).days).toBe(30);
    expect(adminTelegramQuerySchema.safeParse({ days: '12' }).success).toBe(false);
  });

  it('ajoute les codes du bot aux codes de l’API, avec un message chacun', () => {
    for (const code of BOT_ERROR_CODES) {
      expect(apiErrorCodeSchema.safeParse(code).success).toBe(true);
      expect(BOT_ERROR_MESSAGES[code].length).toBeGreaterThan(0);
    }
    expect(quotaSubjectSchema.safeParse('telegram').success).toBe(true);
  });

  it('e-mail masqué de la liaison : longueur fixe, domaine en clair pour un fournisseur public seulement', () => {
    expect(maskBotEmail('gregory@gmail.com')).toBe('g•••@gmail.com');
    expect(maskBotEmail('Gregory@GMail.COM')).toBe('G•••@gmail.com');
    expect(maskBotEmail('jo@laposte.net')).toBe('j•••@laposte.net');
    // Domaine non public : première lettre + masque + extension.
    expect(maskBotEmail('gregory@raijinshield.com')).toBe('g•••@r•••.com');
    expect(maskBotEmail('x.y+z@sous.domaine.fr')).toBe('x•••@s•••.fr');
    expect(maskBotEmail('a@gmail.com.')).toBe('a•••@gmail.com');
    expect(maskBotEmail('a@intranet')).toBe('a•••@i•••');
    // Domaine pathologique (10 000 points, avec ou sans lettre finale) : borné à 255 unités, traitement linéaire.
    const started = performance.now();
    expect(maskBotEmail(`a@${'.'.repeat(10_000)}`)).toBe('a•••@•••');
    expect(maskBotEmail(`a@${'.'.repeat(10_000)}x`)).toBe('a•••@•••');
    expect(maskBotEmail(`a@x${'.'.repeat(10_000)}`)).toBe('a•••@x•••');
    expect(performance.now() - started).toBeLessThan(50);
    // Longueur fixe : 1, 2 ou 60 caractères donnent le même masque.
    expect(maskBotEmail('a@b.fr')).toBe('a•••@b•••.fr');
    expect(maskBotEmail('ab@b.fr')).toBe('a•••@b•••.fr');
    expect(maskBotEmail(`a${'x'.repeat(59)}@b.fr`)).toBe('a•••@b•••.fr');
    // Caractères hors BMP gardés entiers ; @ dans la partie locale : dernier @ retenu ; sans partie locale ni domaine.
    expect(maskBotEmail('😀zz@😀.fr')).toBe('😀•••@😀•••.fr');
    expect(maskBotEmail('"a@b"@c.fr')).toBe('"•••@c•••.fr');
    expect(maskBotEmail('@')).toBe('•••@•••');
    expect(maskBotEmail('nope')).toBe('•••@•••');
    const longest = maskBotEmail(`😀x@😀${'d'.repeat(200)}.${'😀'.repeat(100)}`);
    expect(longest.length).toBeLessThanOrEqual(BOT_MASKED_EMAIL_MAX_LENGTH);
    expect(longest).toBe(`😀•••@😀•••.${'😀'.repeat(24)}`);
    for (const domain of BOT_PUBLIC_EMAIL_DOMAINS) expect(maskBotEmail(`😀@${domain}`).length).toBeLessThanOrEqual(BOT_MASKED_EMAIL_MAX_LENGTH);
    const account = { telegramUserId: '42', lang: 'en', linked: true, plan: 'FREE', trialActive: false, alertsEnabled: true };
    expect(botLinkResponseSchema.safeParse({ ...account, maskedEmail: 'g•••@r•••.com' }).success).toBe(true);
    expect(botLinkResponseSchema.safeParse(account).success).toBe(false);
    expect(botLinkResponseSchema.safeParse({ ...account, maskedEmail: 'x'.repeat(BOT_MASKED_EMAIL_MAX_LENGTH + 1) }).success).toBe(false);
  });
});
