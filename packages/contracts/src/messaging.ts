// Spec 0050 Q15, Q16: how an institution's messages are signed: its SMS sender ID (asked for here, registered in Phase 3),
// the name its email carries, and where replies go.
import { z } from 'zod';
import { hasControlCharacter } from './integrations.js';

/** Q15: names the networks refuse because anyone could claim them [VERIFY with the SMS provider], and UniVarse's own. */
export const GENERIC_SENDER_IDS = ['INFO', 'SMS', 'ALERT', 'ALERTS', 'NOTICE', 'MESSAGE', 'TEST', 'VERIFY', 'OTP', 'BANK', 'ADMIN', 'SUPPORT', 'SCHOOL', 'UNIVERSITY', 'UNIVARSE'] as const;

const oneLine = (s: z.ZodString) => s.refine((v) => !hasControlCharacter(v), { error: 'Remove the line breaks.', abort: true });

export const SmsSenderId = oneLine(z.string().max(100))
  .transform((v) => v.trim())
  .pipe(
    z
      .string()
      .regex(/^[A-Za-z0-9]{3,11}$/, { error: 'Use 3 to 11 letters and digits, with no spaces.' })
      .regex(/[A-Za-z]/, { error: 'Include at least one letter.' })
      .refine((v) => !(GENERIC_SENDER_IDS as readonly string[]).includes(v.toUpperCase()), { error: 'That word is too general. Use your institution’s name or initials.' }),
  );

export const EMAIL_NAMES = ['SHORT', 'LEGAL'] as const;
export type EmailName = (typeof EMAIL_NAMES)[number];

/** A line break here would let someone add headers to an email, so it's refused, never quietly removed. */
export const ReplyAddress = oneLine(z.string().max(320))
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.email({ error: 'Enter an email address, such as registry@example.edu.ng.' }).max(254, { error: 'That’s too long.' }));
