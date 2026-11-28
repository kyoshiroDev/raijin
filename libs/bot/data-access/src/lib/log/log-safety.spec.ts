import { GrammyError, HttpError } from 'grammy';
import { SecretValue } from '../config/secret-value';
import { hashChatId, redactSecrets, summarizeError } from './log-safety';

const TOKEN = `123456789:${'T'.repeat(35)}`;

describe('journaux sûrs', () => {
  it('hache les identifiants de chat avec le sel (HMAC)', () => {
    const salt = new SecretValue('a'.repeat(64));
    expect(hashChatId(salt, '-1001234')).toMatch(/^[0-9a-f]{16}$/);
    expect(hashChatId(salt, '-1001234')).toBe(hashChatId(salt, -1001234));
    expect(hashChatId(new SecretValue('b'.repeat(64)), '-1001234')).not.toBe(hashChatId(salt, '-1001234'));
  });

  it('masque un token et un en-tête Bearer', () => {
    expect(redactSecrets(`GET https://api.telegram.org/bot${TOKEN}/getMe Authorization: Bearer abc.def`)).toBe(
      'GET https://api.telegram.org/bot[token]/getMe Authorization: Bearer [secret]',
    );
  });

  it('résume une erreur grammY sans son message', () => {
    const api = new GrammyError('Call to sendMessage failed', { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }, 'sendMessage', {});
    expect(summarizeError(api)).toEqual({ kind: 'telegram', code: '403', method: 'sendMessage' });
    const network = new HttpError(`Network request failed https://api.telegram.org/bot${TOKEN}/sendMessage`, new Error(`fetch https://api.telegram.org/bot${TOKEN}`));
    const summary = summarizeError(network);
    expect(summary).toEqual({ kind: 'http', code: 'NETWORK' });
    expect(JSON.stringify(summary)).not.toContain(TOKEN);
    expect(summarizeError('x')).toEqual({ kind: 'other', code: 'UNKNOWN' });
  });
});
