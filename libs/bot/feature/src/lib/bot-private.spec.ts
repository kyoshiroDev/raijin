import { RaijinApiError, TELEGRAM_FAKE_BOT_TOKEN } from '@raijin/bot-data-access';
import {
  BOT_FIXTURE_MINTS,
  HOSTILE_TOKEN_NAMES,
  findForbiddenContent,
  makeBotAnalysis,
  telegramVisibleLength,
} from '@raijin/bot-util';
import type { BotScanRequest } from '@raijin/shared-contracts';
import {
  TEST_USER,
  TEST_USER_FR,
  callbackUpdate,
  isUpload,
  memberUpdate,
  textUpdate,
  type FakeApiCall,
} from '../testing/fake-telegram';
import { createTestBot, type TestBot } from '../testing/test-bot';
import { registerBotProfile } from './create-bot';

const MINT = BOT_FIXTURE_MINTS.warn;
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const LINK_CODE = 'abcdefghijklmnopqrstuvwxyzABCDEF';

interface Button {
  text: string;
  url?: string;
  callback_data?: string;
}

function buttons(call: FakeApiCall | undefined): Button[] {
  const markup = call?.payload['reply_markup'] as { inline_keyboard?: Button[][] } | undefined;
  return (markup?.inline_keyboard ?? []).flat();
}

function scanCalls(tb: TestBot): BotScanRequest[] {
  return tb.api.calls.filter((call) => call.method === 'scan').map((call) => call.args[0] as BotScanRequest);
}

/** Aucun emoji hors liste, aucun mot interdit, aucun lien hors Raijin / Telegram, aucun bouton d'achat. */
function expectCleanOutbox(tb: TestBot): void {
  for (const call of tb.telegram.outbox()) {
    const text = String(call.payload['text'] ?? call.payload['caption'] ?? '');
    expect(findForbiddenContent(text).emojis).toEqual([]);
    // Les mots interdits sont contrôlés hors nom de token (donnée affichée telle quelle, échappée, sans emoji).
    if (!tokenNamesAreHostile) expect(findForbiddenContent(text).words).toEqual([]);
    for (const button of buttons(call)) {
      expect(findForbiddenContent(button.text)).toEqual({ emojis: [], words: [] });
      if (button.url) expect(new URL(button.url).hostname).toMatch(/^(app\.raijin\.test|api\.raijin\.test|t\.me)$/);
    }
  }
}

let tokenNamesAreHostile = false;

describe('bot en privé', () => {
  let tb: TestBot;
  const send = (update: Parameters<TestBot['bot']['handleUpdate']>[0]) => tb.bot.handleUpdate(update);

  /** `/start link_<code>` puis « Confirmer » (s'il est proposé). */
  const linkWith = async (code: string): Promise<void> => {
    await send(textUpdate(`/start link_${code}`));
    const confirm = buttons(tb.telegram.outbox().at(-1)).find((button) => button.callback_data?.startsWith('l:'));
    if (confirm?.callback_data) await send(callbackUpdate(confirm.callback_data));
  };

  beforeEach(() => {
    tb = createTestBot();
    tokenNamesAreHostile = false;
  });

  afterEach(() => expectCleanOutbox(tb));

  describe('/start', () => {
    it('accueil en anglais, liens UTM et bot_start', async () => {
      await send(textUpdate('/start'));
      const [message] = tb.telegram.sent('sendMessage');
      expect(message?.payload['parse_mode']).toBe('HTML');
      expect(tb.telegram.lastText()).toContain('checks the risk of a Solana token');
      expect(tb.telegram.lastText()).toContain('5 scans per day');
      const urls = buttons(message).map((button) => button.url);
      expect(urls).toContain('https://app.raijin.test/compte/inscription?utm_source=telegram&utm_medium=bot&utm_campaign=private');
      expect(urls).toContain('https://t.me/RaijinShieldBot?startgroup=true');
      expect(tb.api.events).toEqual([{ type: 'bot_start', properties: { payload: 'none', lang: 'en' } }]);
    });

    it('français si language_code commence par « fr »', async () => {
      await send(textUpdate('/start', { from: TEST_USER_FR }));
      expect(tb.telegram.lastText()).toContain('vérifie le risque d’un token Solana');
      expect(buttons(tb.telegram.outbox()[0]).map((button) => button.text)).toContain('Créer un compte');
    });

    it('liaison complète : confirmation d’abord (code non consommé), puis « Confirmer » ; code réutilisé refusé', async () => {
      tb.api.issueLinkCode(LINK_CODE, { plan: 'PRO', trialActive: true, maskedEmail: 'g•••@gmail.com' });
      await send(textUpdate(`/start link_${LINK_CODE}`));
      // Rien n'est lié avant la confirmation : l'e-mail masqué du compte cible est montré avec deux boutons.
      expect(tb.telegram.lastText()).toContain('Link this Telegram account to the Raijin account <b>g•••@gmail.com</b>?');
      expect(tb.telegram.lastText()).toContain('\nNot your address? Tap Cancel.');
      expect(tb.api.calls.some((call) => call.method === 'link')).toBe(false);
      expect(tb.api.accounts.get(String(TEST_USER.id))?.linked).toBe(false);
      const [confirm, cancel] = buttons(tb.telegram.outbox().at(-1));
      expect(confirm).toMatchObject({ text: 'Link to g•••@gmail.com', callback_data: expect.stringMatching(/^l:[A-Za-z0-9_-]{22}$/) });
      expect(cancel).toMatchObject({ text: 'Cancel', callback_data: expect.stringMatching(/^n:[A-Za-z0-9_-]{22}$/) });
      // Ni le code ni le jeton du bouton n'apparaissent en clair dans l'état du bot.
      const stored = JSON.stringify([...(tb.store as unknown as { entries: Map<string, unknown> }).entries]);
      expect(stored).not.toContain(LINK_CODE);
      expect(stored).not.toContain(String(confirm?.callback_data).slice(2));

      await send(callbackUpdate(String(confirm?.callback_data)));
      // Le message de confirmation est remplacé (boutons retirés) par la confirmation de liaison.
      const edit = tb.telegram.sent('editMessageText').at(-1);
      expect(edit?.payload['reply_markup']).toBeUndefined();
      expect(tb.telegram.lastText()).toContain('Your Raijin account <b>g•••@gmail.com</b> is linked');
      expect(tb.telegram.lastText()).toContain('Not your account? Send /unlink');
      expect(tb.api.accounts.get(String(TEST_USER.id))).toMatchObject({ linked: true, plan: 'PRO', alertsEnabled: true });
      expect(tb.api.events.at(-1)).toEqual({ type: 'bot_start', properties: { payload: 'link', lang: 'en' } });

      // Bouton rejoué : usage unique.
      await send(callbackUpdate(String(confirm?.callback_data)));
      expect(tb.telegram.sent('answerCallbackQuery').at(-1)?.payload).toMatchObject({ text: expect.stringContaining('no longer valid'), show_alert: true });
      expect(tb.api.calls.filter((call) => call.method === 'link')).toHaveLength(1);

      await tb.api.unlink(String(TEST_USER.id));
      await send(textUpdate(`/start link_${LINK_CODE}`));
      expect(tb.telegram.lastText()).toContain('no longer valid');
      // Le code n'apparaît jamais dans les journaux.
      expect(tb.logs.join('\n')).not.toContain(LINK_CODE);
    });

    it('liaison forcée (lien d’un autre ouvert par la victime) : « Annuler » ne lie rien, le code reste inutilisé', async () => {
      tb.api.issueLinkCode(LINK_CODE, { plan: 'FREE', trialActive: false, maskedEmail: 'a•••@a•••.example' });
      await send(textUpdate(`/start link_${LINK_CODE}`));
      const [, cancel] = buttons(tb.telegram.outbox().at(-1));
      await send(callbackUpdate(String(cancel?.callback_data)));
      expect(tb.telegram.lastText()).toBe('Linking cancelled. Nothing was changed.');
      expect(tb.api.calls.some((call) => call.method === 'link')).toBe(false);
      expect(tb.api.accounts.get(String(TEST_USER.id))?.linked).toBe(false);
      // Le code n'a pas été consommé : une nouvelle demande montre de nouveau la confirmation.
      await send(textUpdate(`/start link_${LINK_CODE}`));
      expect(tb.telegram.lastText()).toContain('a•••@a•••.example');
    });

    it('confirmation liée à l’utilisateur et au chat qui ont ouvert le lien, expirant après 5 min', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      await send(textUpdate(`/start link_${LINK_CODE}`));
      const [confirm] = buttons(tb.telegram.outbox().at(-1));
      const data = String(confirm?.callback_data);
      // Un autre utilisateur (bouton rejoué ou forgé) : refusé, la confirmation n'est pas consommée.
      await send(callbackUpdate(data, { from: TEST_USER_FR }));
      // Même utilisateur, autre chat (groupe) : refusé.
      await send(callbackUpdate(data, { chat: { id: -1_009_999, type: 'supergroup', title: 'x' } }));
      expect(tb.api.calls.some((call) => call.method === 'link')).toBe(false);
      // Délai dépassé : expirée.
      tb.clock.now += 5 * 60_000 + 1_000;
      await send(callbackUpdate(data));
      expect(tb.telegram.sent('answerCallbackQuery').at(-1)?.payload).toMatchObject({ text: expect.stringContaining('no longer valid') });
      expect(tb.api.calls.some((call) => call.method === 'link')).toBe(false);
      // Jeton inventé : même refus, sans appel à l'API.
      await send(callbackUpdate(`l:${'A'.repeat(22)}`));
      expect(tb.api.calls.some((call) => call.method === 'link')).toBe(false);
    });

    it('liaison : e-mail masqué hostile échappé et tronqué (message et bouton), jamais mis en cache', async () => {
      const hostile = `<a href="https://evil.example">x</a>&***@${'d'.repeat(140)}.example`;
      tb.api.issueLinkCode(LINK_CODE, { plan: 'FREE', trialActive: false, maskedEmail: hostile });
      await send(textUpdate(`/start link_${LINK_CODE}`));
      const confirmation = tb.telegram.lastText();
      expect(confirmation).not.toContain('<a ');
      expect(confirmation).toContain('&lt;a href=');
      expect(confirmation).not.toContain('d'.repeat(140));
      const [confirm] = buttons(tb.telegram.outbox().at(-1));
      expect(Array.from(confirm?.text ?? '').length).toBeLessThanOrEqual('Link to '.length + 32);
      await send(callbackUpdate(String(confirm?.callback_data)));
      const html = tb.telegram.lastText();
      expect(html).toContain('is linked');
      expect(html).not.toContain('<a ');
      expect(html).toContain('&lt;a href=');
      expect(html).not.toContain('d'.repeat(140));
      expect(tb.logs.join('\n')).not.toContain('evil.example');
    });

    it('/start link_<code> en rafale : anti-spam avant l’aperçu, l’API n’est plus interrogée', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      for (let index = 0; index < 5; index += 1) await send(textUpdate(`/start link_${LINK_CODE}`));
      expect(tb.api.calls.filter((call) => call.method === 'previewLink')).toHaveLength(5);
      tb.telegram.reset();
      await send(textUpdate(`/start link_${LINK_CODE}`));
      expect(tb.api.calls.filter((call) => call.method === 'previewLink')).toHaveLength(5);
      expect(tb.telegram.outbox()).toHaveLength(0);
    });

    const spamKeys = (): string[] =>
      [...(tb.store as unknown as { entries: Map<string, unknown> }).entries.keys()].filter((key) => key.includes('spam:'));

    it('« Confirmer » avec un jeton valide après 5 demandes dans la minute : liaison traitée, non comptée', async () => {
      tb.api.issueLinkCode(LINK_CODE, { plan: 'PRO', trialActive: true, maskedEmail: 'g•••@gmail.com' });
      for (let index = 0; index < 4; index += 1) await send(textUpdate('/scan'));
      await send(textUpdate(`/start link_${LINK_CODE}`));
      const [confirm] = buttons(tb.telegram.outbox().at(-1));
      await send(callbackUpdate(String(confirm?.callback_data)));
      expect(tb.telegram.lastText()).toContain('is linked');
      expect(tb.api.calls.filter((call) => call.method === 'link')).toHaveLength(1);
      // La confirmation n'a pas été comptée : la 6e demande de la minute (et non la 7e) déclenche le silence.
      expect(spamKeys().some((key) => key.includes('spam:mute:'))).toBe(false);
      tb.telegram.reset();
      await send(textUpdate('/scan'));
      expect(tb.telegram.outbox()).toHaveLength(0);
      expect(spamKeys().some((key) => key.includes('spam:mute:'))).toBe(true);
    });

    it('« Confirmer » avec un jeton valide pendant le silence de 10 min : liaison traitée', async () => {
      tb.api.issueLinkCode(LINK_CODE, { plan: 'FREE', trialActive: false, maskedEmail: 'g•••@gmail.com' });
      await send(textUpdate(`/start link_${LINK_CODE}`));
      const [confirm] = buttons(tb.telegram.outbox().at(-1));
      for (let index = 0; index < 5; index += 1) await send(textUpdate('/scan'));
      tb.telegram.reset();
      await send(textUpdate('/scan'));
      expect(tb.telegram.outbox()).toHaveLength(0); // réduit au silence
      await send(callbackUpdate(String(confirm?.callback_data)));
      expect(tb.telegram.lastText()).toContain('is linked');
      expect(tb.api.accounts.get(String(TEST_USER.id))?.linked).toBe(true);
      // Toujours à usage unique : rejoué pendant le silence, il est compté et reste sans réponse.
      tb.telegram.reset();
      await send(callbackUpdate(String(confirm?.callback_data)));
      expect(tb.telegram.sent('answerCallbackQuery').at(-1)?.payload['text']).toBeUndefined();
      expect(tb.api.calls.filter((call) => call.method === 'link')).toHaveLength(1);
    });

    it('« Annuler » avec un jeton valide pendant le silence : traité, non compté', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      await send(textUpdate(`/start link_${LINK_CODE}`));
      const [, cancel] = buttons(tb.telegram.outbox().at(-1));
      for (let index = 0; index < 4; index += 1) await send(textUpdate('/scan'));
      // 5 demandes comptées : « Annuler » serait la 6e s'il était compté.
      await send(callbackUpdate(String(cancel?.callback_data)));
      expect(tb.telegram.lastText()).toBe('Linking cancelled. Nothing was changed.');
      expect(spamKeys().some((key) => key.includes('spam:mute:'))).toBe(false);
      expect(tb.api.calls.some((call) => call.method === 'link')).toBe(false);
    });

    it('jeton invalide en rafale : compté, 6 appuis déclenchent le silence (réponse vide)', async () => {
      for (let index = 0; index < 5; index += 1) await send(callbackUpdate(`l:${'A'.repeat(22)}`));
      const answers = tb.telegram.sent('answerCallbackQuery');
      expect(answers).toHaveLength(5);
      for (const call of answers) expect(call.payload).toMatchObject({ text: expect.stringContaining('no longer valid'), show_alert: true });
      tb.telegram.reset();
      await send(callbackUpdate(`n:${'B'.repeat(22)}`));
      expect(tb.telegram.sent('answerCallbackQuery').at(-1)?.payload['text']).toBeUndefined();
      expect(spamKeys().some((key) => key.includes('spam:mute:'))).toBe(true);
      // Le silence s'applique ensuite aux autres demandes.
      await send(textUpdate('/scan'));
      expect(tb.telegram.sent('sendMessage')).toHaveLength(0);
      expect(tb.api.calls.some((call) => call.method === 'link')).toBe(false);
    });

    it('faux jetons de liaison en rafale : au-delà de 10 appuis par minute, Redis de confirmation non interrogé', async () => {
      const lookups = jest.spyOn(tb.state, 'takeLinkConfirmation');
      for (let index = 0; index < 25; index += 1) await send(callbackUpdate(`l:${String.fromCharCode(65 + index)}${'A'.repeat(21)}`));
      expect(lookups).toHaveBeenCalledTimes(10);
      // Chaque appui reçoit une réponse (vide au-delà du plafond ou pendant le silence), jamais d'appel à l'API.
      expect(tb.telegram.sent('answerCallbackQuery')).toHaveLength(25);
      expect(tb.telegram.sent('answerCallbackQuery').slice(10).every((call) => call.payload['text'] === undefined)).toBe(true);
      expect(tb.api.calls.some((call) => call.method === 'link')).toBe(false);
      // Minute suivante : de nouveau recherché (le silence de 10 min, lui, coupe les autres demandes).
      tb.clock.now += 60_000;
      await send(callbackUpdate(`l:${'Z'.repeat(22)}`));
      expect(lookups).toHaveBeenCalledTimes(11);
    });

    it('pendant le silence : faux appuis plafonnés, un jeton valide reste traité (D2)', async () => {
      tb.api.issueLinkCode(LINK_CODE, { plan: 'FREE', trialActive: false, maskedEmail: 'g•••@gmail.com' });
      await send(textUpdate(`/start link_${LINK_CODE}`));
      const [confirm] = buttons(tb.telegram.outbox().at(-1));
      for (let index = 0; index < 5; index += 1) await send(textUpdate('/scan'));
      expect(spamKeys().some((key) => key.includes('spam:mute:'))).toBe(true);
      const lookups = jest.spyOn(tb.state, 'takeLinkConfirmation');
      for (let index = 0; index < 9; index += 1) await send(callbackUpdate(`l:${'B'.repeat(22)}`));
      expect(lookups).toHaveBeenCalledTimes(9);
      await send(callbackUpdate(String(confirm?.callback_data)));
      expect(tb.telegram.lastText()).toContain('is linked');
      expect(lookups).toHaveBeenCalledTimes(10);
      await send(callbackUpdate(`l:${'B'.repeat(22)}`));
      expect(lookups).toHaveBeenCalledTimes(10);
      expect(tb.api.calls.filter((call) => call.method === 'link')).toHaveLength(1);
    });

    it('utilisateur normal : un appui sur « Confirmer », une seule recherche, liaison traitée', async () => {
      tb.api.issueLinkCode(LINK_CODE, { plan: 'FREE', trialActive: false, maskedEmail: 'g•••@gmail.com' });
      await send(textUpdate(`/start link_${LINK_CODE}`));
      const [confirm] = buttons(tb.telegram.outbox().at(-1));
      const lookups = jest.spyOn(tb.state, 'takeLinkConfirmation');
      await send(callbackUpdate(String(confirm?.callback_data)));
      expect(lookups).toHaveBeenCalledTimes(1);
      expect(tb.telegram.lastText()).toContain('is linked');
    });

    it('compte Telegram déjà lié : message dédié dès le lien, sans confirmation', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      tb.api.issueLinkCode('ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvu');
      await linkWith(LINK_CODE);
      await send(textUpdate('/start link_ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvu'));
      expect(tb.telegram.lastText()).toContain('already linked to another Raijin account');
      expect(buttons(tb.telegram.outbox().at(-1)).some((button) => button.callback_data)).toBe(false);
    });

    it('ref_<code> : parrainage transmis et campagne UTM (D1)', async () => {
      await send(textUpdate('/start ref_friend42'));
      expect(tb.api.calls.find((call) => call.method === 'upsertAccount')?.args[1]).toMatchObject({ refCode: 'friend42' });
      const urls = buttons(tb.telegram.outbox()[0]).map((button) => button.url ?? '');
      expect(urls.some((url) => url.includes('/compte/inscription') && url.includes('utm_campaign=ref_friend42'))).toBe(true);
      expect(tb.api.events.at(-1)?.properties).toMatchObject({ payload: 'ref' });
    });

    it('charge utile inconnue : accueil normal, rien envoyé à l’API de liaison', async () => {
      await send(textUpdate('/start <script>'));
      expect(tb.api.calls.some((call) => call.method === 'link')).toBe(false);
      expect(tb.api.events.at(-1)?.properties).toMatchObject({ payload: 'other' });
    });
  });

  describe('analyse', () => {
    it('/scan : une photo, légende HTML, trois boutons (aucun bouton d’achat)', async () => {
      await send(textUpdate(`/scan ${MINT}`));
      expect(tb.telegram.sent('sendChatAction')).toHaveLength(1);
      const [photo] = tb.telegram.sent('sendPhoto');
      expect(photo && isUpload(photo)).toBe(true);
      const caption = String(photo?.payload['caption']);
      expect(caption.startsWith('<b>⚠️ CAUTION</b>')).toBe(true);
      expect(caption).toContain('Risk analysis, not investment advice.');
      expect(photo?.payload['parse_mode']).toBe('HTML');
      expect(buttons(photo)).toEqual([
        { text: 'Full analysis', url: `https://app.raijin.test/t/${MINT}?utm_source=telegram&utm_medium=bot&utm_campaign=private` },
        { text: 'Watch', callback_data: `w:${MINT}` },
        { text: 'Rescan', callback_data: `r:${MINT}` },
      ]);
      expect(scanCalls(tb)).toEqual([{ mint: MINT, telegramUserId: String(TEST_USER.id), chatKind: 'private', trigger: 'command' }]);
    });

    it('réutilise le file_id de l’image déjà envoyée (même ETag)', async () => {
      await send(textUpdate(`/scan ${MINT}`));
      await send(textUpdate(`/scan ${MINT}`));
      const photos = tb.telegram.sent('sendPhoto');
      expect(photos.map(isUpload)).toEqual([true, false]);
      expect(photos[1]?.payload['photo']).toBe('AgAC-fake-1');
    });

    it('file_id refusé par Telegram : nouvel envoi du fichier', async () => {
      await send(textUpdate(`/scan ${MINT}`));
      tb.telegram.failNext('sendPhoto', { error_code: 400, description: 'Bad Request: wrong file identifier' });
      await send(textUpdate(`/scan ${MINT}`));
      expect(tb.telegram.sent('sendPhoto').map(isUpload)).toEqual([true, false, true]);
    });

    it('adresse collée seule et lien DexScreener : même réponse que /scan', async () => {
      await send(textUpdate(MINT));
      await send(textUpdate(`look https://dexscreener.com/solana/${BOT_FIXTURE_MINTS.danger}`));
      expect(scanCalls(tb).map((call) => [call.mint, call.trigger])).toEqual([
        [MINT, 'paste'],
        [BOT_FIXTURE_MINTS.danger, 'paste'],
      ]);
    });

    it('lien piégé (sous-domaine) ou texte sans adresse : explication avec exemple', async () => {
      await send(textUpdate(`https://dexscreener.com.evil.io/solana/${MINT}`));
      expect(tb.telegram.lastText()).toContain('I can’t find a Solana token address');
      expect(tb.telegram.lastText()).toContain(`<code>/scan ${USDC}</code>`);
      expect(scanCalls(tb)).toEqual([]);
    });

    it('/scan sans argument : mode d’emploi', async () => {
      await send(textUpdate('/scan'));
      expect(tb.telegram.lastText()).toContain('Send a token address or a link');
    });

    it('image indisponible : texte seul', async () => {
      tb.api.ogImage = null;
      await send(textUpdate(`/scan ${MINT}`));
      expect(tb.telegram.sent('sendPhoto')).toHaveLength(0);
      expect(tb.telegram.lastText().startsWith('<b>⚠️ CAUTION</b>')).toBe(true);
    });

    it('token introuvable, adresse non analysable, panne de l’API : jamais de crash', async () => {
      tb.api.setAnalysis(MINT, 'TOKEN_NOT_FOUND');
      await send(textUpdate(`/scan ${MINT}`));
      expect(tb.telegram.lastText()).toBe('No data for this address. Check that it really is a Solana token.');
      tb.api.setAnalysis(BOT_FIXTURE_MINTS.safe, 'TOKEN_UNANALYZABLE');
      await send(textUpdate(`/scan ${BOT_FIXTURE_MINTS.safe}`));
      expect(tb.telegram.lastText()).toContain('can’t be analysed as a token');
      tb.api.failNext('scan', new RaijinApiError(0, 'TIMEOUT'));
      await send(textUpdate(`/scan ${BOT_FIXTURE_MINTS.danger}`));
      expect(tb.telegram.lastText()).toContain('Raijin can’t analyse right now');
    });

    it('source en panne : verdict avec la mention « source indisponible »', async () => {
      tb.api.setAnalysis(
        BOT_FIXTURE_MINTS.degraded,
        makeBotAnalysis({ mint: BOT_FIXTURE_MINTS.degraded, verdict: 'warn', checks: { rugcheck: { status: 'unavailable', reasonCodes: ['DATA_UNAVAILABLE'] } } }),
      );
      await send(textUpdate(`/scan ${BOT_FIXTURE_MINTS.degraded}`));
      expect(tb.telegram.lastText()).toContain('source unavailable: RugCheck');
    });

    it('quota du jour épuisé (non lié) : 5 analyses puis message et bouton de liaison', async () => {
      const mints = [BOT_FIXTURE_MINTS.safe, BOT_FIXTURE_MINTS.warn, BOT_FIXTURE_MINTS.danger, BOT_FIXTURE_MINTS.degraded, USDC];
      for (const [index, mint] of mints.entries()) {
        tb.clock.now += 61_000 * (index + 1); // hors anti-spam
        await send(textUpdate(`/scan ${mint}`));
      }
      tb.clock.now += 61_000;
      await send(textUpdate(`/scan ${BOT_FIXTURE_MINTS.owner}`));
      expect(tb.telegram.lastText()).toContain('You’ve used all your scans for today (5)');
      expect(buttons(tb.telegram.outbox().at(-1))[0]?.url).toContain('/compte?utm_source=telegram');
    });

    it('plus d’une seconde : « Analysing… » puis une seule édition (texte) ou photo + suppression', async () => {
      tb = createTestBot({ progressDelayMs: 1 });
      const scan = tb.api.scan.bind(tb.api);
      tb.api.scan = async (body) => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return scan(body);
      };
      await send(textUpdate(`/scan ${MINT}`));
      expect(tb.telegram.sent('sendMessage')[0]?.payload['text']).toBe('Analysing…');
      expect(tb.telegram.sent('sendPhoto')).toHaveLength(1);
      expect(tb.telegram.sent('deleteMessage')).toHaveLength(1);

      tb.telegram.reset();
      tb.api.ogImage = null;
      tb.clock.now += 120_000;
      await send(textUpdate(`/scan ${BOT_FIXTURE_MINTS.danger}`));
      const placeholder = tb.telegram.sent('sendMessage')[0];
      const [edit] = tb.telegram.sent('editMessageText');
      expect(tb.telegram.sent('sendMessage')).toHaveLength(1);
      expect(String(edit?.payload['text']).startsWith('<b>⚠️ CAUTION</b>')).toBe(true);
      expect(edit?.payload['message_id']).toBeGreaterThan(1_000);
      expect(placeholder?.payload['text']).toBe('Analysing…');
    });

    it('utilisateur qui spamme : ignoré 10 min, sans réponse', async () => {
      for (let index = 0; index < 5; index += 1) await send(textUpdate('/scan'));
      tb.telegram.reset();
      await send(textUpdate(`/scan ${MINT}`));
      tb.clock.now += 5 * 60_000;
      await send(textUpdate(`/scan ${MINT}`));
      expect(tb.telegram.outbox()).toHaveLength(0);
      tb.clock.now += 6 * 60_000;
      await send(textUpdate(`/scan ${MINT}`));
      expect(tb.telegram.sent('sendPhoto')).toHaveLength(1);
    });
  });

  describe('noms de tokens hostiles', () => {
    it.each(Object.entries(HOSTILE_TOKEN_NAMES))('%s : échappé, tronqué, sans emoji, légende ≤ 1024', async (_label, name) => {
      tokenNamesAreHostile = true;
      tb.api.setAnalysis(MINT, makeBotAnalysis({ mint: MINT, verdict: 'safe', name, symbol: name }));
      await send(textUpdate(`/scan ${MINT}`));
      const caption = tb.telegram.lastText();
      expect(telegramVisibleLength(caption)).toBeLessThanOrEqual(1024);
      // Seules les balises de Raijin subsistent.
      expect([...caption.matchAll(/<\/?([a-z-]+)/gi)].map((match) => match[1]).filter((tag) => !['b', 'i', 'code'].includes(tag ?? ''))).toEqual([]);
      expect(caption).not.toMatch(/<script|<a\s|<tg-spoiler|<pre|<\/b><b>/i);
      expect(caption.split('\n')[0]).toBe('<b>🛡 SAFE</b>');
      // Le nom ne peut pas imiter un verdict : aucun 🛡 ni ⛔ en dehors de la première ligne.
      expect(caption.split('\n').slice(1).join('\n')).not.toMatch(/🛡|⛔|🚀|💰/u);
      const tokenLine = caption.split('\n')[1] ?? '';
      expect(tokenLine).not.toContain('‮');
      const visibleName = tokenLine.split(' · ')[0]?.replace(/&lt;|&gt;|&amp;|&quot;|&#39;/g, '_') ?? '';
      expect(Array.from(visibleName.split(' ($')[0] ?? '').length).toBeLessThanOrEqual(32);
    });

    it('liste des suivis : nom hostile échappé', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      await linkWith(LINK_CODE);
      tokenNamesAreHostile = true;
      tb.api.setAnalysis(MINT, makeBotAnalysis({ mint: MINT, name: HOSTILE_TOKEN_NAMES.link, symbol: HOSTILE_TOKEN_NAMES.script }));
      await send(textUpdate(`/watch ${MINT}`));
      await send(textUpdate('/watchlist'));
      const text = tb.telegram.lastText();
      expect(text).toContain('<b>Your watched tokens (1)</b>');
      expect(text).not.toMatch(/<a |<script/);
      expect(text).toContain('&lt;a href=');
    });
  });

  describe('suivis, alertes, compte', () => {
    it('/watch sans compte lié : explication et bouton vers l’écran Compte', async () => {
      await send(textUpdate(`/watch ${MINT}`));
      expect(tb.telegram.lastText()).toContain('This needs a linked Raijin account');
      expect(buttons(tb.telegram.outbox().at(-1))[0]?.text).toBe('Link my account');
    });

    it('/watch, /watchlist, /unwatch avec un compte lié', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      await linkWith(LINK_CODE);
      await send(textUpdate(`/watch ${MINT}`));
      expect(tb.telegram.lastText()).toContain('You now watch this token');
      await send(textUpdate(`/watch https://pump.fun/coin/${MINT}`));
      expect(tb.telegram.lastText()).toBe('You already watch this token.');
      await send(textUpdate('/watchlist'));
      expect(tb.telegram.lastText()).toContain('<code>EF3m…zBTR</code>');
      await send(textUpdate(`/unwatch ${MINT}`));
      expect(tb.telegram.lastText()).toBe('You no longer watch this token.');
      await send(textUpdate(`/unwatch ${MINT}`));
      expect(tb.telegram.lastText()).toBe('You don’t watch this token.');
      await send(textUpdate('/watch nothing'));
      expect(tb.telegram.lastText()).toContain('Send the token to watch');
    });

    it('limite de suivis du plan', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      await linkWith(LINK_CODE);
      for (const mint of [BOT_FIXTURE_MINTS.safe, BOT_FIXTURE_MINTS.warn, BOT_FIXTURE_MINTS.danger]) await send(textUpdate(`/watch ${mint}`));
      await send(textUpdate(`/watch ${USDC}`));
      expect(tb.telegram.lastText()).toContain('watch limit');
    });

    it('/alerts on|off (compte lié requis)', async () => {
      await send(textUpdate('/alerts off'));
      expect(tb.telegram.lastText()).toContain('This needs a linked Raijin account');
      tb.api.issueLinkCode(LINK_CODE);
      await linkWith(LINK_CODE);
      await send(textUpdate('/alerts off'));
      expect(tb.api.accounts.get(String(TEST_USER.id))?.alertsEnabled).toBe(false);
      await send(textUpdate('/alerts ON'));
      expect(tb.api.accounts.get(String(TEST_USER.id))?.alertsEnabled).toBe(true);
      await send(textUpdate('/alerts maybe'));
      expect(tb.telegram.lastText()).toBe('Send /alerts on or /alerts off.');
    });

    it('/unlink', async () => {
      await send(textUpdate('/unlink'));
      expect(tb.telegram.lastText()).toContain('No Raijin account is linked');
      tb.api.issueLinkCode(LINK_CODE);
      await linkWith(LINK_CODE);
      await send(textUpdate('/unlink'));
      expect(tb.telegram.lastText()).toContain('Your Raijin account is unlinked');
      expect(tb.api.accounts.get(String(TEST_USER.id))?.linked).toBe(false);
    });

    it('/forget : données Telegram effacées côté API, cache vidé, réponse dans la langue de l’utilisateur', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      await linkWith(LINK_CODE);
      await send(textUpdate('/lang fr'));
      await send(textUpdate('/forget'));
      expect(tb.api.calls.filter((call) => call.method === 'forgetAccount').map((call) => call.args[0])).toEqual([String(TEST_USER.id)]);
      expect(tb.api.accounts.has(String(TEST_USER.id))).toBe(false);
      expect(await tb.store.get(`acct:${TEST_USER.id}`)).toBeNull();
      expect(tb.telegram.lastText()).toContain('Tes données Telegram sont effacées de Raijin');
      // En groupe : refusé (privé seulement), rien n'est effacé.
      await send(textUpdate('/forget', { chat: { id: -1_001_234_567_890, type: 'supergroup', title: 'g' } }));
      expect(tb.api.calls.filter((call) => call.method === 'forgetAccount')).toHaveLength(1);
    });

    it('mise à jour renvoyée par Telegram (même update_id) : traitée une seule fois', async () => {
      const update = textUpdate(`/scan ${MINT}`);
      await send(update);
      await send(update);
      expect(scanCalls(tb)).toHaveLength(1);
      expect(tb.logs.some((line) => line.includes('kind=duplicate'))).toBe(true);
    });

    it('erreur rattrapée par le boundary (API en 5xx) : réponse neutre, réservation de l’update_id gardée, renvoi ignoré', async () => {
      const update = textUpdate('/unlink');
      tb.api.failNext('upsertAccount', new RaijinApiError(500, 'INTERNAL_ERROR'));
      tb.api.failNext('upsertAccount', new RaijinApiError(500, 'INTERNAL_ERROR'));
      await send(update);
      expect(tb.telegram.lastText()).toContain('Something went wrong on Raijin’s side');
      expect(await tb.store.get(`update:${update.update_id}`)).toBe('1');
      const sent = tb.telegram.outbox().length;
      await send(update);
      expect(tb.logs.some((line) => line.includes('kind=duplicate'))).toBe(true);
      expect(tb.telegram.outbox()).toHaveLength(sent);
    });

    it('délié depuis l’app : /watch, /alerts et le quota épuisé ne disent plus « lié » (cache du compte retiré)', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      await linkWith(LINK_CODE);
      const id = String(TEST_USER.id);
      // Entrée retirée, ou relue aussitôt depuis l'API (langue de la réponse) : jamais « lié ».
      const cachedLinked = async (): Promise<boolean | null> => {
        const raw = await tb.store.get(`acct:${id}`);
        return raw === null ? null : (JSON.parse(raw) as { linked: boolean }).linked;
      };
      expect(await cachedLinked()).toBe(true);
      // Déliaison depuis l'écran Compte de l'app : le bot n'en est pas prévenu.
      const linked = tb.api.accounts.get(id);
      if (linked) tb.api.accounts.set(id, { ...linked, linked: false, plan: null, trialActive: false, alertsEnabled: false });
      await send(textUpdate(`/watch ${MINT}`));
      expect(tb.telegram.lastText()).toContain('This needs a linked Raijin account');
      expect(await cachedLinked()).not.toBe(true);
      const stale = JSON.stringify({ ...linked, linked: true, plan: 'FREE' });
      for (const command of ['/watchlist', '/alerts on']) {
        await tb.store.set(`acct:${id}`, stale, 120);
        await send(textUpdate(command));
        expect(tb.telegram.lastText()).toContain('This needs a linked Raijin account');
        expect(await cachedLinked()).not.toBe(true);
      }
      // Quota épuisé avec un cache encore « lié » : relecture fraîche, message du compte non lié.
      await tb.store.set(`acct:${id}`, stale, 120);
      tb.api.failNext('scan', new RaijinApiError(429, 'QUOTA_EXCEEDED'));
      tb.clock.now += 61_000;
      await send(textUpdate(`/scan ${MINT}`));
      expect(tb.telegram.lastText()).toContain('You’ve used all your scans for today (5)');
    });

    it('/lang fr puis /help en français ; /lang inconnu : mode d’emploi', async () => {
      await send(textUpdate('/lang fr'));
      expect(tb.telegram.lastText()).toBe('Langue réglée sur le français.');
      await send(textUpdate('/help'));
      expect(tb.telegram.lastText()).toContain('<b>Commandes de Raijin Shield</b>');
      await send(textUpdate('/lang de'));
      expect(tb.telegram.lastText()).toBe('Envoie /lang en ou /lang fr.');
    });

    it('/pro : texte et bouton vers la redirection mesurée', async () => {
      await send(textUpdate('/pro'));
      expect(tb.telegram.lastText()).toContain('7 days, no card needed');
      expect(buttons(tb.telegram.outbox().at(-1))).toEqual([{ text: 'Discover Raijin Pro', url: 'https://api.raijin.test/api/v1/go/pro?c=private' }]);
    });

    it('/autoscan en privé : réservé aux groupes', async () => {
      await send(textUpdate('/autoscan on'));
      expect(tb.telegram.lastText()).toBe('This command only works in a group.');
    });

    it('bot bloqué par l’utilisateur (my_chat_member kicked) : alertes coupées', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      await linkWith(LINK_CODE);
      await send(memberUpdate({ id: TEST_USER.id, type: 'private' }, 'member', 'kicked'));
      expect(tb.api.accounts.get(String(TEST_USER.id))?.alertsEnabled).toBe(false);
    });
  });

  describe('boutons', () => {
    it('« Watch » sans compte lié : notification d’alerte, aucun message', async () => {
      await send(callbackUpdate(`w:${MINT}`));
      const [answer] = tb.telegram.sent('answerCallbackQuery');
      expect(answer?.payload).toMatchObject({ show_alert: true });
      expect(String(answer?.payload['text'])).toContain('This needs a linked Raijin account');
      expect(tb.telegram.outbox()).toHaveLength(0);
    });

    it('« Watch » avec un compte lié', async () => {
      tb.api.issueLinkCode(LINK_CODE);
      await linkWith(LINK_CODE);
      await send(callbackUpdate(`w:${MINT}`));
      expect(tb.telegram.sent('answerCallbackQuery').at(-1)?.payload['text']).toBe('You now watch this token. Its alerts arrive here and in the app.');
    });

    it('« Rescan » : nouvelle analyse, puis 1 par minute et par token', async () => {
      await send(callbackUpdate(`r:${MINT}`));
      expect(scanCalls(tb).map((call) => call.trigger)).toEqual(['rescan']);
      await send(callbackUpdate(`r:${MINT}`));
      expect(tb.telegram.sent('answerCallbackQuery').at(-1)?.payload['text']).toBe('Already rescanned less than a minute ago.');
      tb.clock.now += 61_000;
      await send(callbackUpdate(`r:${MINT}`));
      expect(scanCalls(tb)).toHaveLength(2);
    });

    it('données de bouton forgées : refus neutre', async () => {
      for (const data of ['w:not-a-mint', 'x:' + MINT, `w:${MINT}<b>`, 'w:']) await send(callbackUpdate(data));
      expect(tb.telegram.sent('answerCallbackQuery').map((call) => call.payload['text'])).toEqual(Array(4).fill('This button is no longer valid.'));
      expect(tb.api.calls.filter((call) => call.method === 'addWatch' || call.method === 'scan')).toEqual([]);
    });
  });

  describe('limites de Telegram et erreurs', () => {
    it('429 avec retry_after court : nouvelle tentative et succès', async () => {
      tb.telegram.failNext('sendMessage', { error_code: 429, description: 'Too Many Requests: retry after 1', parameters: { retry_after: 1 } });
      await send(textUpdate('/help'));
      expect(tb.telegram.sent('sendMessage')).toHaveLength(2);
    });

    it('erreur inattendue de l’API : message générique, journal sans contenu', async () => {
      tb.api.failNext('upsertAccount', new RaijinApiError(500, 'INTERNAL_ERROR'));
      tb.api.failNext('upsertAccount', new RaijinApiError(500, 'INTERNAL_ERROR'));
      await send(textUpdate('/unlink'));
      expect(tb.telegram.lastText()).toContain('Something went wrong on Raijin’s side');
      expect(tb.logs.some((line) => line.includes('api:INTERNAL_ERROR'))).toBe(true);
    });

    it('journaux : type de demande, chat haché, durée, issue ; jamais de texte, de mint ni de token', async () => {
      await send(textUpdate(`/scan ${MINT} secret words`));
      await send(textUpdate(`my private note ${MINT}`));
      const logs = tb.logs.join('\n');
      expect(logs).toMatch(/update kind=scan chat=private:[0-9a-f]{16} ms=\d+ result=ok/);
      for (const forbidden of [MINT, 'secret words', 'private note', String(TEST_USER.id), TELEGRAM_FAKE_BOT_TOKEN]) expect(logs).not.toContain(forbidden);
    });

    it('messages d’un autre bot et canaux : ignorés', async () => {
      await send(textUpdate(`/scan ${MINT}`, { from: { id: 99, is_bot: true, first_name: 'Other' } }));
      await send(textUpdate(`/scan ${MINT}`, { chat: { id: -100_777, type: 'channel' } }));
      expect(tb.telegram.calls).toHaveLength(0);
      expect(tb.api.calls).toHaveLength(0);
    });
  });

  it('profil : commandes, descriptions en anglais (défaut) et en français', async () => {
    await registerBotProfile(tb.bot.api, tb.deps.logger);
    const commands = tb.telegram.sent('setMyCommands');
    expect(commands.map((call) => [call.payload['language_code'] ?? 'default', (call.payload['scope'] as { type: string }).type])).toEqual([
      ['default', 'all_private_chats'],
      ['default', 'all_group_chats'],
      ['fr', 'all_private_chats'],
      ['fr', 'all_group_chats'],
    ]);
    expect((commands[3]?.payload['commands'] as { command: string }[]).map((command) => command.command)).toEqual(['scan', 'autoscan', 'lang', 'pro', 'help']);
    expect(tb.telegram.sent('setMyDescription', 'setMyShortDescription')).toHaveLength(4);
  });
});
