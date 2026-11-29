import type { Transformer } from 'grammy';
import { InputFile } from 'grammy';
import type { BotFullInfo, Update } from 'grammy/types';

/**
 * Faux Telegram en mémoire pour les tests (`bot-feature`, `apps/bot`) : transformateur de la Bot API
 * qui enregistre chaque appel et répond comme Telegram, sans réseau. Erreurs injectables (429 avec
 * `retry_after`, 403, 400) et statuts de membres de groupe (admin ou non).
 */
export const FAKE_BOT_INFO: BotFullInfo = {
  id: 7_000_000_001,
  is_bot: true,
  first_name: 'Raijin Shield',
  username: 'RaijinShieldBot',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_guest_queries: false,
  supports_inline_queries: false,
  needs_inline_query_location: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
} as BotFullInfo;

export interface FakeApiCall {
  readonly method: string;
  readonly payload: Record<string, unknown>;
}

export interface FakeApiError {
  readonly error_code: number;
  readonly description: string;
  readonly parameters?: { readonly retry_after?: number };
}

export class FakeTelegram {
  readonly calls: FakeApiCall[] = [];
  private readonly errors = new Map<string, FakeApiError[]>();
  private readonly members = new Map<string, string>();
  private messageId = 1_000;
  private fileSeq = 0;

  readonly transformer: Transformer = async (_prev, method, payload) => {
    const body = (payload ?? {}) as Record<string, unknown>;
    this.calls.push({ method, payload: body });
    const error = this.errors.get(method)?.shift();
    if (error) return { ok: false, ...error } as never;
    // Long polling simulé : aucune mise à jour, courte attente (pas de boucle active).
    if (method === 'getUpdates') await new Promise((resolve) => setTimeout(resolve, 10));
    return { ok: true, result: this.result(method, body) } as never;
  };

  /** Le prochain appel à `method` échoue. */
  failNext(method: string, error: FakeApiError): void {
    this.errors.set(method, [...(this.errors.get(method) ?? []), error]);
  }

  setMemberStatus(chatId: number, userId: number, status: 'creator' | 'administrator' | 'member'): void {
    this.members.set(`${chatId}:${userId}`, status);
  }

  /** Appels d'une méthode (tous, ou un type parmi plusieurs). */
  sent(...methods: string[]): FakeApiCall[] {
    return this.calls.filter((call) => methods.includes(call.method));
  }

  /** Messages envoyés aux utilisateurs (texte, photo, éditions), dans l'ordre. */
  outbox(): FakeApiCall[] {
    return this.sent('sendMessage', 'sendPhoto', 'editMessageText');
  }

  /** Dernier texte visible (texte d'un message, d'une édition ou légende d'une photo). */
  lastText(): string {
    const last = this.outbox().at(-1);
    return String(last?.payload['text'] ?? last?.payload['caption'] ?? '');
  }

  reset(): void {
    this.calls.length = 0;
  }

  private result(method: string, payload: Record<string, unknown>): unknown {
    const chat = { id: Number(payload['chat_id'] ?? 0), type: Number(payload['chat_id']) < 0 ? 'supergroup' : 'private' };
    const date = 1_764_150_000;
    switch (method) {
      case 'getMe':
        return FAKE_BOT_INFO;
      case 'getUpdates':
        return [];
      case 'sendMessage':
        return { message_id: ++this.messageId, date, chat, text: payload['text'] };
      case 'sendPhoto': {
        const id = ++this.messageId;
        const fileId = typeof payload['photo'] === 'string' ? (payload['photo'] as string) : `AgAC-fake-${++this.fileSeq}`;
        return {
          message_id: id,
          date,
          chat,
          caption: payload['caption'],
          photo: [
            { file_id: `${fileId}-small`, file_unique_id: `u${id}s`, width: 90, height: 47 },
            { file_id: fileId, file_unique_id: `u${id}`, width: 1200, height: 630 },
          ],
        };
      }
      case 'editMessageText':
        return { message_id: payload['message_id'], date, chat, text: payload['text'], edit_date: date };
      case 'getChatMember': {
        const status = this.members.get(`${String(payload['chat_id'])}:${String(payload['user_id'])}`) ?? 'member';
        return { status, user: { id: Number(payload['user_id']), is_bot: false, first_name: 'Member' } };
      }
      default:
        return true;
    }
  }
}

/** Le fichier envoyé par `sendPhoto` est-il un téléversement (et non un `file_id` en cache) ? */
export function isUpload(call: FakeApiCall): boolean {
  return call.payload['photo'] instanceof InputFile;
}

let updateSeq = 10_000;
const DATE = 1_764_150_000;

export const TEST_USER = { id: 424_242, is_bot: false, first_name: 'Kai', language_code: 'en' } as const;
export const TEST_USER_FR = { id: 515_151, is_bot: false, first_name: 'Rin', language_code: 'fr-FR' } as const;
export const TEST_GROUP = { id: -1_001_234_567_890, type: 'supergroup', title: 'Solana degen <b>room</b>' } as const;
export const TEST_BASIC_GROUP = { id: -4_200_000, type: 'group', title: 'Basic' } as const;

type FakeUser = { readonly id: number; readonly is_bot: boolean; readonly first_name: string; readonly language_code?: string };
type FakeChat = { readonly id: number; readonly type: string; readonly title?: string };

/** Entités de commande et de mention calculées comme le ferait Telegram. */
function entitiesOf(text: string): { type: string; offset: number; length: number }[] {
  const entities: { type: string; offset: number; length: number }[] = [];
  const command = /^\/[A-Za-z0-9_]+(@[A-Za-z0-9_]+)?/.exec(text);
  if (command) entities.push({ type: 'bot_command', offset: 0, length: command[0].length });
  for (const match of text.matchAll(/(^|\s)(@[A-Za-z0-9_]{5,32})/g)) {
    entities.push({ type: 'mention', offset: (match.index ?? 0) + (match[1]?.length ?? 0), length: match[2]?.length ?? 0 });
  }
  return entities;
}

export interface TextUpdateOptions {
  readonly from?: FakeUser;
  readonly chat?: FakeChat;
  readonly replyToBot?: boolean;
  readonly senderChat?: FakeChat;
  readonly messageId?: number;
}

/** Message texte simulé (privé par défaut). */
export function textUpdate(text: string, options: TextUpdateOptions = {}): Update {
  const from = options.from ?? TEST_USER;
  const chat = options.chat ?? { id: from.id, type: 'private', first_name: from.first_name };
  const entities = entitiesOf(text);
  return {
    update_id: ++updateSeq,
    message: {
      message_id: options.messageId ?? updateSeq,
      date: DATE,
      chat,
      from,
      text,
      ...(entities.length > 0 ? { entities } : {}),
      ...(options.senderChat ? { sender_chat: options.senderChat } : {}),
      ...(options.replyToBot
        ? { reply_to_message: { message_id: 7, date: DATE, chat, from: { id: FAKE_BOT_INFO.id, is_bot: true, first_name: 'Raijin Shield', username: 'RaijinShieldBot' }, text: 'x' } }
        : {}),
    },
  } as unknown as Update;
}

/** Appui sur un bouton d'un message du bot. */
export function callbackUpdate(data: string, options: { from?: FakeUser; chat?: FakeChat } = {}): Update {
  const from = options.from ?? TEST_USER;
  const chat = options.chat ?? { id: from.id, type: 'private', first_name: from.first_name };
  return {
    update_id: ++updateSeq,
    callback_query: {
      id: `cb-${updateSeq}`,
      from,
      chat_instance: 'ci-1',
      data,
      message: { message_id: 99, date: DATE, chat, from: { id: FAKE_BOT_INFO.id, is_bot: true, first_name: 'Raijin Shield' }, text: 'x' },
    },
  } as unknown as Update;
}

/** Changement de statut du bot dans un chat (`my_chat_member`). */
export function memberUpdate(chat: FakeChat, before: string, after: string, from: FakeUser = TEST_USER): Update {
  const bot = { id: FAKE_BOT_INFO.id, is_bot: true, first_name: 'Raijin Shield', username: 'RaijinShieldBot' };
  return {
    update_id: ++updateSeq,
    my_chat_member: {
      chat,
      from,
      date: DATE,
      old_chat_member: { status: before, user: bot },
      new_chat_member: { status: after, user: bot, ...(after === 'administrator' ? { can_be_edited: false } : {}) },
    },
  } as unknown as Update;
}
