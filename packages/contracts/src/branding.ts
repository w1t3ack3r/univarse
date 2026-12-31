// Spec 0050 Q17, Q18: how an institution looks: its colour and logo, and what its letterhead says. One line each, with
// nothing invisible in it: what's typed here is printed on documents.
import { z } from 'zod';

export const LETTERHEAD_LIMITS = { motto: 120, line: 80, lines: 4, phones: 3, website: 100 } as const;
/** C10: the template a letterhead is drawn with, kept with each version so an old document still comes out the same. */
export const LETTERHEAD_TEMPLATE = 1;

/** Control characters, and the ones nobody sees: zero-width, direction marks, soft hyphens. */
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const visible = (max: number) =>
  z
    .string()
    .max(max * 4)
    .refine((v) => !HIDDEN.test(v), { error: 'Remove the line breaks or hidden characters.', abort: true })
    .transform((v) => v.trim().replace(/\s+/g, ' '))
    .pipe(z.string().max(max, { error: `Use at most ${String(max)} characters.` }));
/** Left empty means there isn't one. */
const orNone = <T extends z.ZodType<string>>(s: T) => s.nullable().transform((v) => (v === null || v === '' ? null : v));

const Phone = visible(24).refine((v) => v === '' || (/^\+?[0-9][0-9 ()-]*[0-9]$/.test(v) && v.replace(/\D/g, '').length >= 7), { error: 'Enter a phone number, such as 0803 123 4567 or +234 803 123 4567.' });
const Email = visible(254)
  .transform((v) => v.toLowerCase())
  .refine((v) => v === '' || z.email().safeParse(v).success, { error: 'Enter an email address, such as registry@example.edu.ng.' });
/** As it's printed: no `https://`, no slash at the end. */
const Website = visible(LETTERHEAD_LIMITS.website)
  .transform((v) => v.replace(/^https?:\/\//i, '').replace(/\/+$/, ''))
  .refine((v) => v === '' || /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?:\/[\w\-./~]*)?$/i.test(v), { error: 'Enter a web address, such as www.example.edu.ng.' });
const listOf = <T extends z.ZodType<string>>(s: T, max: number, error: string) =>
  z.array(s).max(max, { error }).transform((v) => v.filter((x) => x !== ''));

/** C4: a draft may be unfinished; only publishing needs the address. */
export const LetterheadContents = z
  .object({
    motto: orNone(visible(LETTERHEAD_LIMITS.motto)),
    address: listOf(visible(LETTERHEAD_LIMITS.line), LETTERHEAD_LIMITS.lines, `Use at most ${String(LETTERHEAD_LIMITS.lines)} lines.`),
    phones: listOf(Phone, LETTERHEAD_LIMITS.phones, `Give at most ${String(LETTERHEAD_LIMITS.phones)} phone numbers.`),
    email: orNone(Email),
    website: orNone(Website),
  })
  .strict();
export type LetterheadContents = z.infer<typeof LetterheadContents>;

/** What of the institution's a letterhead shows besides its words. */
export const LETTERHEAD_PARTS = ['wording', 'name', 'colour', 'logo'] as const;
export type LetterheadPart = (typeof LETTERHEAD_PARTS)[number];

/** `#RRGGBB` in capitals. Whether text can be read on it is the domain's rule. */
export const BrandColour = z.string().regex(/^#[0-9A-F]{6}$/, { error: 'Enter a colour as #RRGGBB.' });
/** Base64 of at most 256 KB; the bytes themselves are judged by the domain's `checkLogo`. */
export const LogoBase64 = z.string().min(1).max(360_000).regex(/^[A-Za-z0-9+/]+={0,2}$/);
