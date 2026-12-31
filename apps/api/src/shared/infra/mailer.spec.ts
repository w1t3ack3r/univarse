// Spec 0050 Q16 (acceptance 10): what an email's headers really say, read from a mail server on this machine. A name or an
// address with a line break or a comma in it can never become another header or another recipient.
import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SmtpMailer, type OutboundEmail } from './mailer.js';

let server: Server;
let mailer: SmtpMailer;
let commands: string[] = [];
let message = '';

/** Just enough SMTP to take a message. */
beforeAll(async () => {
  server = createServer((s) => {
    let data = false;
    let buffer = '';
    s.write('220 test\r\n');
    s.on('error', () => undefined);
    s.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (data) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          message = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          data = false;
          s.write('250 ok\r\n');
          continue;
        }
        const eol = buffer.indexOf('\r\n');
        if (eol < 0) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        commands.push(line);
        if (line === 'DATA') data = true;
        s.write(line === 'DATA' ? '354 go\r\n' : line === 'QUIT' ? '221 bye\r\n' : '250 ok\r\n');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  mailer = new SmtpMailer(`smtp://127.0.0.1:${String((server.address() as AddressInfo).port)}`, 'UniVarse <no-reply@univarse.test>');
});
beforeEach(() => {
  commands = [];
  message = '';
});
afterAll(() => new Promise((r) => server.close(r)));

/** The headers, unfolded, as [name, value]. */
const headers = () =>
  message
    .split('\r\n\r\n')[0]!
    .replace(/\r\n[ \t]+/g, ' ')
    .split('\r\n')
    .map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()] as const);
const header = (name: string) => headers().filter(([n]) => n === name).map(([, v]) => v);
const send = (mail: Partial<OutboundEmail> = {}) => mailer.send({ to: 'student@example.test', subject: 'Hello', text: 'Hi', ...mail });

describe('[Q16] who an email is from', () => {
  it('UniVarse, with no reply address, unless the institution chose', async () => {
    await send();
    expect([header('from'), header('reply-to')]).toEqual([['UniVarse <no-reply@univarse.test>'], []]);
  });

  it('the institution’s name on UniVarse’s own address, and replies to its own', async () => {
    await send({ fromName: 'Test State Polytechnic', replyTo: 'registry@example.test' });
    expect([header('from'), header('reply-to')]).toEqual([['Test State Polytechnic <no-reply@univarse.test>'], ['registry@example.test']]);
    expect(commands.filter((c) => c.startsWith('MAIL FROM') || c.startsWith('RCPT'))).toEqual(['MAIL FROM:<no-reply@univarse.test>', 'RCPT TO:<student@example.test>']);
  });

  it.each(['Uni, Attacker <a@evil.test>', 'Uni" <a@evil.test>, "', 'Uni\r\nBcc: a@evil.test', 'Uni\nX-Other: 1'])('a name like %j stays a name', async (fromName) => {
    await send({ fromName });
    expect(header('from')).toHaveLength(1);
    expect(header('from')[0]).toMatch(/<no-reply@univarse\.test>$/);
    expect([header('bcc'), header('x-other')]).toEqual([[], []]);
    expect(commands.filter((c) => c.startsWith('MAIL') || c.startsWith('RCPT'))).toEqual(['MAIL FROM:<no-reply@univarse.test>', 'RCPT TO:<student@example.test>']);
  });

  it('nor does a reply address with a line break add a header, if one ever got this far', async () => {
    await send({ replyTo: 'a@example.test\r\nBcc: b@evil.test' });
    expect([header('bcc'), header('reply-to').length, commands.filter((c) => c.startsWith('RCPT')).length]).toEqual([[], 1, 1]);
  });
});
