import { parseStartPayload } from './start-payload';

const CODE = 'A'.repeat(16) + 'b_-9'.repeat(4);

describe('parseStartPayload', () => {
  it('sans charge utile', () => {
    expect(parseStartPayload(undefined)).toEqual({ kind: 'none' });
    expect(parseStartPayload('  ')).toEqual({ kind: 'none' });
  });

  it('link_<32 car. base64url>', () => {
    expect(parseStartPayload(`link_${CODE}`)).toEqual({ kind: 'link', code: CODE });
  });

  it('ref_<code>', () => {
    expect(parseStartPayload('ref_abcd')).toEqual({ kind: 'ref', code: 'abcd' });
  });

  it.each([`link_${CODE}x`, 'link_short', 'ref_ab', 'ref_<script>', `ref_${'a'.repeat(61)}`, 'hello', 'a'.repeat(65), 'link_ ' + CODE])(
    '%s → other',
    (payload) => {
      expect(parseStartPayload(payload)).toEqual({ kind: 'other' });
    },
  );
});
