import { BOT_FIXTURE_MINTS, findForbiddenContent } from '@raijin/bot-util';
import type { BotScanRequest } from '@raijin/shared-contracts';
import {
  TEST_BASIC_GROUP,
  TEST_GROUP,
  TEST_USER,
  TEST_USER_FR,
  callbackUpdate,
  memberUpdate,
  textUpdate,
} from '../testing/fake-telegram';
import { createTestBot, type TestBot } from '../testing/test-bot';

const MINT = BOT_FIXTURE_MINTS.warn;
const GROUP_ID = String(TEST_GROUP.id);
/** Compte « GroupAnonymousBot » de Telegram (admin anonyme). */
const ANONYMOUS_ADMIN = { id: 1_087_968_824, is_bot: true, first_name: 'Group' } as const;

function scanCalls(tb: TestBot): BotScanRequest[] {
  return tb.api.calls.filter((call) => call.method === 'scan').map((call) => call.args[0] as BotScanRequest);
}

describe('bot en groupe', () => {
  let tb: TestBot;
  const send = (update: Parameters<TestBot['bot']['handleUpdate']>[0]) => tb.bot.handleUpdate(update);
  const inGroup = (text: string, options: Parameters<typeof textUpdate>[1] = {}) => textUpdate(text, { chat: TEST_GROUP, ...options });

  beforeEach(() => {
    tb = createTestBot();
  });

  afterEach(() => {
    for (const call of tb.telegram.outbox()) {
      expect(findForbiddenContent(String(call.payload['text'] ?? call.payload['caption'] ?? '')).emojis).toEqual([]);
    }
  });

  it('adresse sans mention, autoscan coupé : ignorée, une seule lecture des réglages, aucun envoi', async () => {
    await send(inGroup(`gm ${MINT}`));
    await send(inGroup('just chatting'));
    expect(tb.telegram.calls).toHaveLength(0);
    expect(tb.api.calls.map((call) => call.method)).toEqual(['upsertChat']);
  });

  it('/scan@RaijinShieldBot : analyse en réponse au message, UTM group', async () => {
    await send(inGroup(`/scan@RaijinShieldBot ${MINT}`, { messageId: 55 }));
    const [photo] = tb.telegram.sent('sendPhoto');
    expect(photo?.payload['reply_parameters']).toEqual({ message_id: 55, allow_sending_without_reply: true });
    const keyboard = photo?.payload['reply_markup'] as { inline_keyboard: { url?: string }[][] };
    expect(keyboard.inline_keyboard[0]?.[0]?.url).toContain('utm_campaign=group');
    expect(scanCalls(tb)[0]).toMatchObject({ chatKind: 'group', trigger: 'command' });
  });

  it('commande adressée à un autre bot : ignorée', async () => {
    await send(inGroup(`/scan@OtherBot ${MINT}`));
    expect(tb.telegram.calls).toHaveLength(0);
  });

  it('mention avec adresse, réponse au bot avec lien : analyses', async () => {
    await send(inGroup(`@RaijinShieldBot what about ${MINT}?`));
    await send(inGroup(`and https://solscan.io/token/${BOT_FIXTURE_MINTS.danger}`, { replyToBot: true, from: TEST_USER_FR }));
    expect(scanCalls(tb).map((call) => call.trigger)).toEqual(['mention', 'reply']);
  });

  it('mention sans adresse : mode d’emploi ; réponse au bot sans adresse : rien', async () => {
    await send(inGroup('@raijinshieldbot hello'));
    expect(tb.telegram.lastText()).toContain('Send a token address or a link');
    tb.telegram.reset();
    await send(inGroup('thanks!', { replyToBot: true }));
    expect(tb.telegram.calls).toHaveLength(0);
  });

  it('même token en moins de 10 min : « Déjà analysé », en réponse à l’analyse précédente (lien en supergroupe)', async () => {
    await send(inGroup(`/scan ${MINT}`));
    const previous = tb.telegram.sent('sendPhoto')[0];
    tb.clock.now += 3 * 60_000;
    await send(inGroup(`/scan ${MINT}`, { from: TEST_USER_FR }));
    const [duplicate] = tb.telegram.sent('sendMessage');
    expect(scanCalls(tb)).toHaveLength(1);
    expect(duplicate?.payload['text']).toMatch(/^Already analysed 3 min ago: <a href="https:\/\/t\.me\/c\/1234567890\/\d+">see the message<\/a>\.$/);
    expect(duplicate?.payload['reply_parameters']).toMatchObject({ allow_sending_without_reply: true });
    expect(previous).toBeDefined();
    tb.clock.now += 8 * 60_000;
    await send(inGroup(`/scan ${MINT}`, { from: TEST_USER_FR }));
    expect(scanCalls(tb)).toHaveLength(2);
  });

  it('groupe simple : « Déjà analysé » sans lien', async () => {
    await send(textUpdate(`/scan ${MINT}`, { chat: TEST_BASIC_GROUP }));
    await send(textUpdate(`/scan ${MINT}`, { chat: TEST_BASIC_GROUP }));
    expect(tb.telegram.lastText()).toBe('Already analysed 1 min ago, see the reply above.');
  });

  it('limite horaire du groupe : refus annoncé une seule fois', async () => {
    await tb.api.upsertChat(GROUP_ID, { type: 'supergroup' });
    tb.api.chats.set(GROUP_ID, { ...tb.api.chats.get(GROUP_ID)!, analysesPerHour: 2 });
    const mints = [BOT_FIXTURE_MINTS.safe, BOT_FIXTURE_MINTS.danger, BOT_FIXTURE_MINTS.degraded, BOT_FIXTURE_MINTS.owner];
    const users = [TEST_USER, TEST_USER_FR, { id: 3, is_bot: false, first_name: 'C' }, { id: 4, is_bot: false, first_name: 'D' }];
    for (const [index, mint] of mints.entries()) await send(inGroup(`/scan ${mint}`, { from: users[index] }));
    expect(scanCalls(tb)).toHaveLength(2);
    const refusals = tb.telegram.sent('sendMessage').filter((call) => String(call.payload['text']).includes('limit of 2 scans per hour'));
    expect(refusals).toHaveLength(1);
  });

  describe('/autoscan et /lang (admins seulement)', () => {
    it('non-admin refusé ; admin accepté ; puis toute adresse est analysée', async () => {
      await send(inGroup('/autoscan on'));
      expect(tb.telegram.lastText()).toBe('Only group admins can change this setting.');
      tb.telegram.setMemberStatus(TEST_GROUP.id, TEST_USER_FR.id, 'administrator');
      await send(inGroup('/autoscan on', { from: TEST_USER_FR }));
      expect(tb.telegram.lastText()).toContain('privacy mode is turned off for me in @BotFather');
      expect(tb.api.chats.get(GROUP_ID)?.autoscan).toBe(true);
      await send(inGroup(`new one https://birdeye.so/token/${MINT}?chain=solana`));
      expect(scanCalls(tb).map((call) => call.trigger)).toEqual(['autoscan']);
      tb.telegram.reset();
      await send(inGroup('/autoscan off', { from: TEST_USER_FR }));
      await send(inGroup(BOT_FIXTURE_MINTS.danger));
      expect(scanCalls(tb)).toHaveLength(1);
    });

    it('statut d’admin mis en cache 5 min (un seul getChatMember)', async () => {
      tb.telegram.setMemberStatus(TEST_GROUP.id, TEST_USER.id, 'creator');
      await send(inGroup('/autoscan on'));
      await send(inGroup('/autoscan off'));
      expect(tb.telegram.sent('getChatMember')).toHaveLength(1);
    });

    it('admin anonyme (message au nom du groupe) accepté', async () => {
      await send(inGroup('/lang fr', { from: ANONYMOUS_ADMIN, senderChat: TEST_GROUP }));
      expect(tb.telegram.lastText()).toBe('Langue réglée sur le français.');
      expect(tb.api.chats.get(GROUP_ID)?.lang).toBe('fr');
      await send(inGroup('/help'));
      expect(tb.telegram.lastText()).toContain('<b>Raijin Shield dans un groupe</b>');
      expect(tb.telegram.sent('getChatMember')).toHaveLength(0);
    });

    it('/lang par un non-admin refusé', async () => {
      await send(inGroup('/lang fr'));
      expect(tb.telegram.lastText()).toBe('Only group admins can change this setting.');
      expect(tb.api.chats.get(GROUP_ID)?.lang ?? 'en').toBe('en');
    });
  });

  it('/watch, /alerts, /unlink en groupe : privé seulement', async () => {
    for (const command of [`/watch ${MINT}`, '/watchlist', '/alerts on', '/unlink']) {
      await send(inGroup(command));
      expect(tb.telegram.lastText()).toBe('This command only works in a private chat with me.');
    }
    expect(tb.api.calls.some((call) => ['addWatch', 'listWatches', 'updateAccount', 'unlink'].includes(call.method))).toBe(false);
  });

  it('/help explique l’autoscan ; /pro en groupe : UTM group', async () => {
    await send(inGroup('/help'));
    expect(tb.telegram.lastText()).toContain('privacy mode is turned off for me in @BotFather');
    await send(inGroup('/pro'));
    const markup = tb.telegram.outbox().at(-1)?.payload['reply_markup'] as { inline_keyboard: { url: string }[][] };
    expect(markup.inline_keyboard[0]?.[0]?.url).toBe('https://api.raijin.test/api/v1/go/pro?c=group');
  });

  it('ajout au groupe : réglages, accueil en 3 lignes, bot_group_added ; retrait : left, bot_group_removed', async () => {
    await send(memberUpdate(TEST_GROUP, 'left', 'member'));
    const welcome = tb.telegram.lastText();
    expect(welcome.split('\n')).toHaveLength(3);
    expect(welcome).toContain('/help');
    expect(welcome).toContain('Risk analysis, not investment advice.');
    // Le titre du groupe (donnée hostile) n'est ni affiché ni transmis.
    expect(welcome).not.toContain('degen');
    expect(JSON.stringify(tb.api.calls)).not.toContain('degen');
    expect(tb.api.chats.get(GROUP_ID)?.status).toBe('member');
    await send(memberUpdate(TEST_GROUP, 'member', 'kicked'));
    expect(tb.api.chats.get(GROUP_ID)?.status).toBe('left');
    expect(tb.api.events.map((event) => event.type)).toEqual(['bot_group_added', 'bot_group_removed']);
  });

  it('403 en groupe (bot retiré ou muet) : chat marqué left', async () => {
    tb.telegram.failNext('sendMessage', { error_code: 403, description: 'Forbidden: bot was kicked from the supergroup chat' });
    await send(inGroup('/help'));
    expect(tb.api.chats.get(GROUP_ID)?.status).toBe('left');
    expect(tb.logs.some((line) => line.includes('reason=blocked'))).toBe(true);
  });

  it('« Rescan » en groupe : pas d’anti-doublon, limite horaire comptée', async () => {
    await send(inGroup(`/scan ${MINT}`));
    tb.clock.now += 61_000;
    await send(callbackUpdate(`r:${MINT}`, { chat: TEST_GROUP }));
    expect(scanCalls(tb).map((call) => call.trigger)).toEqual(['command', 'rescan']);
  });
});
