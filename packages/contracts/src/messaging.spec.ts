// Spec 0050 Q15, Q16: what a sender ID and a reply address may be.
import { describe, expect, it } from 'vitest';
import { GENERIC_SENDER_IDS, ReplyAddress, SmsSenderId } from './messaging.js';

describe('[Q15] a sender ID', () => {
  it.each(['DMU', 'DemoUni', 'TESTPOLY1', 'ABCDEFGHIJK', ' DemoU '])('%j is accepted', (v) => {
    expect(SmsSenderId.parse(v)).toBe(v.trim());
  });
  it.each(['AB', 'ABCDEFGHIJKL', 'MY UNI', 'UNI-1', '12345', 'ÙNI', '', 'DMU\n', '\r\nDMU', ...GENERIC_SENDER_IDS, 'info', ' Sms '])('%j is refused', (v) => {
    expect(SmsSenderId.safeParse(v).success).toBe(false);
  });
});

describe('[Q16] a reply address', () => {
  it('is trimmed and lower-cased', () => expect(ReplyAddress.parse(' Registry@Example.edu.ng ')).toBe('registry@example.edu.ng'));
  it.each(['', 'registry', 'a@b', 'a@example.test, b@example.test', 'Registry <a@example.test>', 'a@example.test\n', 'a@example.test\r\nBcc: b@example.test', 'a\u0000@example.test', `${'a'.repeat(250)}@example.test`])('%j is refused', (v) => {
    expect(ReplyAddress.safeParse(v).success).toBe(false);
  });
});
