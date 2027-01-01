// Spec 0050 PR C: the Branding page's words and form values, apart from its drawing.
import { LetterheadContents, messageFor, type LetterheadPart } from '@univarse/contracts';
import { textColorOn } from '@univarse/domain';

export type Field = keyof LetterheadContents;
/** What's in the form: one line of text for each line of an address or phone list. */
export type Typed = Record<Field, string>;

/** A blank line is nothing to print, so it doesn't count towards the most there can be. */
const lines = (v: string) => v.split(/\r?\n/).filter((l) => l.trim() !== '');
export const typedFrom = (c: LetterheadContents): Typed => ({ motto: c.motto ?? '', address: c.address.join('\n'), phones: c.phones.join('\n'), email: c.email ?? '', website: c.website ?? '' });
const contents = (t: Typed) => ({ ...t, address: lines(t.address), phones: lines(t.phones) });

/** The form as it'll be saved, or what's wrong with each field. */
export function readForm(t: Typed): { ok: true; contents: LetterheadContents } | { ok: false; wrong: Partial<Record<Field, string>> } {
  const r = LetterheadContents.safeParse(contents(t));
  if (r.success) return { ok: true, contents: r.data };
  const wrong: Partial<Record<Field, string>> = {};
  for (const i of r.error.issues) wrong[i.path[0] as Field] ??= i.message;
  return { ok: false, wrong };
}

/** What the preview shows while they type: every word as typed, tidied, whether or not it's right yet. */
export function showing(t: Typed): LetterheadContents {
  const tidy = (v: string) => v.trim().replace(/\s+/g, ' ');
  const all = (v: string) => lines(v).map(tidy);
  return { motto: tidy(t.motto) || null, address: all(t.address), phones: all(t.phones), email: tidy(t.email) || null, website: tidy(t.website) || null };
}

const PART: Record<LetterheadPart, string> = { wording: 'wording', name: 'registered name', colour: 'colour', logo: 'logo' };
/** "Your colour and logo have changed since version 2." */
export function changedSince(changed: readonly LetterheadPart[], version: number): string {
  const names = changed.map((p) => PART[p]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}` : (names[0] ?? '');
  return `Your ${list} ${names.length > 1 ? 'have' : 'has'} changed since version ${String(version)}.`;
}

/** `0b3d91` and `#0B3D91` are the same colour; anything else is given back as typed, for the check to refuse. */
export function hexOf(typed: string): string {
  const v = typed.trim().toUpperCase();
  return /^[0-9A-F]{6}$/.test(v) ? `#${v}` : v;
}
export type ColourCheck = { ok: true; text: string; says: string } | { ok: false; says: string };
export function checkColour(hex: string): ColourCheck {
  if (!/^#[0-9A-F]{6}$/.test(hex)) return { ok: false, says: 'Enter a colour as six letters and digits, such as #1A3A6B.' };
  const text = textColorOn(hex);
  return text === null ? { ok: false, says: messageFor('tenant.color_contrast') } : { ok: true, text, says: `Text on it will be ${text === '#FFFFFF' ? 'white' : 'dark green'}, and easy to read.` };
}
