// Faux serveur Bot API local (docs/BOT.md §11) pour essayer le bot sans compte Telegram :
//   terminal 1 : pnpm nx run bot:fake-telegram
//   terminal 2 : BOT_TRANSPORT=fake pnpm nx serve bot
//   terminal 3 : curl -s localhost:8081/_raijin/say -d '{"text":"/start"}'
//                curl -s localhost:8081/_raijin/say -d '{"chat":"group","text":"@RaijinShieldBot <mint>"}'
//                curl -s localhost:8081/_raijin/added        (ajout du bot à un groupe)
//                curl -s localhost:8081/_raijin/click -d '{"data":"r:<mint>"}'
//                curl -s localhost:8081/_raijin/sent         (tout ce que le bot a envoyé)
//                curl -s localhost:8081/_raijin/fail -d '{"methods":["sendMessage"],"code":403,"times":1}'
//                                                            (prochains envois en échec : 403 bloqué, 429 avec retry_after)
// Écoute sur 127.0.0.1 seulement. Aucune donnée réelle : utilisateurs, groupe et token sont factices.
import { createServer } from 'node:http';

const PORT = Number(process.env.FAKE_TELEGRAM_PORT ?? 8081);
const ADMIN = process.env.FAKE_TELEGRAM_ADMIN !== '0';
const BOT = {
  id: 1000000001,
  is_bot: true,
  first_name: 'Raijin Shield',
  username: process.env.TELEGRAM_BOT_USERNAME ?? 'RaijinShieldBot',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
};
const USER = { id: 424242, is_bot: false, first_name: 'Demo', language_code: process.env.FAKE_TELEGRAM_LANG ?? 'fr' };
const PRIVATE = { id: USER.id, type: 'private', first_name: USER.first_name };
const GROUP = { id: -1001234567890, type: 'supergroup', title: 'Groupe de démo' };

const updates = [];
const sent = [];
const waiters = [];
let updateId = 1;
let messageId = 100;
let fileSeq = 0;
/** Échecs simulés (tests de bout en bout : 403 « bot bloqué », 429 « trop de requêtes ») : méthode → réglage. */
const failures = new Map();

function now() {
  return Math.floor(Date.now() / 1000);
}

function entities(text) {
  const list = [];
  const command = /^\/[A-Za-z0-9_]+(@[A-Za-z0-9_]+)?/.exec(text);
  if (command) list.push({ type: 'bot_command', offset: 0, length: command[0].length });
  for (const match of text.matchAll(/(^|\s)(@[A-Za-z0-9_]{5,32})/g)) {
    list.push({ type: 'mention', offset: match.index + match[1].length, length: match[2].length });
  }
  return list;
}

function push(update) {
  updates.push({ update_id: updateId++, ...update });
  while (waiters.length > 0) waiters.shift()();
}

function chatOf(name) {
  return name === 'group' ? GROUP : PRIVATE;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 5 * 1024 * 1024) reject(new Error('too large'));
      else chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

/** JSON, formulaire ou multipart (photo téléversée) : seuls les champs texte utiles sont lus. */
function parsePayload(request, raw) {
  const type = request.headers['content-type'] ?? '';
  if (type.includes('application/json')) return raw.length > 0 ? JSON.parse(raw.toString('utf8')) : {};
  if (type.includes('multipart/form-data')) {
    const text = raw.toString('latin1');
    const fields = {};
    for (const match of text.matchAll(/name="([a-z_]+)"\r\n\r\n([\s\S]*?)\r\n--/g)) fields[match[1]] = Buffer.from(match[2], 'latin1').toString('utf8');
    for (const key of ['reply_markup', 'reply_parameters']) if (fields[key]) fields[key] = JSON.parse(fields[key]);
    if (!fields.photo) fields.photo = '[fichier téléversé]';
    return fields;
  }
  return Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
}

function record(method, payload) {
  const entry = { at: new Date().toISOString(), method, chat_id: payload.chat_id, text: payload.text ?? payload.caption, photo: payload.photo, reply_markup: payload.reply_markup };
  sent.push(entry);
  if (sent.length > 500) sent.shift();
  const where = Number(payload.chat_id) < 0 ? 'groupe' : 'privé';
  console.log(`\n[bot → ${where}] ${method}${entry.photo ? ` (photo ${typeof entry.photo === 'string' && entry.photo.startsWith('[') ? 'téléversée' : 'file_id'})` : ''}`);
  if (entry.text) console.log(String(entry.text));
  const buttons = entry.reply_markup?.inline_keyboard?.flat() ?? [];
  for (const button of buttons) console.log(`  [${button.text}] ${button.url ?? button.callback_data ?? ''}`);
}

function simulatedFailure(method) {
  const failure = failures.get(method);
  if (!failure || failure.times <= 0) return null;
  failure.times -= 1;
  if (failure.times <= 0) failures.delete(method);
  const description = failure.code === 403 ? 'Forbidden: bot was blocked by the user' : failure.code === 429 ? `Too Many Requests: retry after ${failure.retryAfter}` : 'Bad Request';
  return Object.assign(new Error(description), {
    code: failure.code,
    description,
    ...(failure.code === 429 ? { parameters: { retry_after: failure.retryAfter } } : {}),
  });
}

async function botMethod(method, payload) {
  const chat = Number(payload.chat_id) < 0 ? GROUP : PRIVATE;
  const failure = simulatedFailure(method);
  if (failure) {
    sent.push({ at: new Date().toISOString(), method, chat_id: payload.chat_id, failed: failure.code });
    throw failure;
  }
  switch (method) {
    case 'getMe':
      return BOT;
    case 'getUpdates': {
      const offset = Number(payload.offset ?? 0);
      const pending = () => updates.filter((update) => update.update_id >= offset);
      if (pending().length === 0) {
        const timeout = Math.min(Number(payload.timeout ?? 0), 30) * 1000;
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, timeout);
          waiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      const result = pending();
      updates.splice(0, updates.length, ...result);
      return result;
    }
    case 'setWebhook':
      throw Object.assign(new Error('webhook'), { code: 400, description: 'Bad Request: webhook not supported by the fake server' });
    case 'sendMessage':
      record(method, payload);
      return { message_id: ++messageId, date: now(), chat, text: payload.text };
    case 'sendPhoto': {
      record(method, payload);
      const fileId = typeof payload.photo === 'string' && !payload.photo.startsWith('[') ? payload.photo : `AgACfake${++fileSeq}`;
      return { message_id: ++messageId, date: now(), chat, caption: payload.caption, photo: [{ file_id: fileId, file_unique_id: `u${fileSeq}`, width: 1200, height: 630 }] };
    }
    case 'editMessageText':
      record(method, payload);
      return { message_id: Number(payload.message_id), date: now(), chat, text: payload.text, edit_date: now() };
    case 'answerCallbackQuery':
      if (payload.text) console.log(`\n[bot → notification] ${payload.text}`);
      return true;
    case 'getChatMember':
      return { status: ADMIN ? 'administrator' : 'member', user: { ...USER } };
    default:
      return true;
  }
}

async function control(path, body) {
  switch (path) {
    case '/_raijin/say': {
      const chat = chatOf(body.chat);
      const text = String(body.text ?? '');
      const list = entities(text);
      push({
        message: {
          message_id: ++messageId,
          date: now(),
          chat,
          from: USER,
          text,
          ...(list.length > 0 ? { entities: list } : {}),
          ...(body.replyToBot ? { reply_to_message: { message_id: 1, date: now(), chat, from: BOT, text: '…' } } : {}),
        },
      });
      return { ok: true };
    }
    case '/_raijin/click':
      push({
        callback_query: {
          id: `cb${updateId}`,
          from: USER,
          chat_instance: 'demo',
          data: String(body.data ?? ''),
          message: { message_id: messageId, date: now(), chat: chatOf(body.chat), from: BOT, text: '…' },
        },
      });
      return { ok: true };
    case '/_raijin/added':
    case '/_raijin/removed': {
      const added = path.endsWith('added');
      push({
        my_chat_member: {
          chat: GROUP,
          from: USER,
          date: now(),
          old_chat_member: { status: added ? 'left' : 'member', user: BOT },
          new_chat_member: { status: added ? 'member' : 'left', user: BOT },
        },
      });
      return { ok: true };
    }
    case '/_raijin/update':
      push(body);
      return { ok: true };
    case '/_raijin/sent':
      return { ok: true, sent };
    case '/_raijin/fail': {
      const code = [403, 429].includes(Number(body.code)) ? Number(body.code) : 400;
      const times = Math.max(1, Math.min(Number(body.times ?? 1) || 1, 100));
      const retryAfter = Math.max(1, Math.min(Number(body.retry_after ?? 1) || 1, 60));
      for (const method of Array.isArray(body.methods) ? body.methods : []) failures.set(String(method), { code, times, retryAfter });
      return { ok: true };
    }
    default:
      return null;
  }
}

const server = createServer(async (request, response) => {
  const reply = (status, value) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  };
  try {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const raw = await readBody(request);
    if (url.pathname.startsWith('/_raijin/')) {
      const body = raw.length > 0 ? JSON.parse(raw.toString('utf8')) : {};
      const result = await control(url.pathname, body);
      return result ? reply(200, result) : reply(404, { ok: false });
    }
    // /bot<token>/<method> : le token n'est ni vérifié ni affiché (il est factice en mode fake).
    const match = /^\/bot[^/]+\/([A-Za-z]+)$/.exec(url.pathname);
    if (!match) return reply(404, { ok: false, error_code: 404, description: 'Not Found' });
    try {
      return reply(200, { ok: true, result: await botMethod(match[1], parsePayload(request, raw)) });
    } catch (error) {
      return reply(error.code ?? 500, {
        ok: false,
        error_code: error.code ?? 500,
        description: error.description ?? 'Internal Server Error',
        ...(error.parameters ? { parameters: error.parameters } : {}),
      });
    }
  } catch {
    return reply(400, { ok: false, error_code: 400, description: 'Bad Request' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Faux Telegram à l'écoute sur http://127.0.0.1:${PORT} (admin de groupe : ${ADMIN ? 'oui' : 'non'})`);
});
