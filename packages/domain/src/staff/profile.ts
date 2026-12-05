// Spec 0044 Q4, Q7, Q8: a staff profile's own rules. The staff number (the account's username), names, and the
// field-level history read "as at" a day.
import { staffProblem, type StaffProblem } from './status.js';

/** Q8: trimmed, upper-cased, inner spaces removed. `pu/ac/0001 ` → `PU/AC/0001`. */
export function normaliseStaffNumber(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

const STAFF_NUMBER = /^[A-Z0-9][A-Z0-9/.-]{1,29}$/;

/** Q8: 2 to 30 letters, digits and `/ - .`, starting with a letter or a digit. Checked on the normalised number. */
export function staffNumberProblem(n: string): StaffProblem | null {
  return STAFF_NUMBER.test(n) ? null : staffProblem('staff.number_invalid', 'A staff number has 2 to 30 letters, digits, slashes, dots or hyphens.');
}

/** Q4: a name part, trimmed with inner spaces collapsed; empty is no value. */
export function tidyName(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const t = raw.trim().replace(/\s+/g, ' ');
  return t === '' ? null : t;
}

/** Q4: the account's display name, "Title First Other SURNAME" as the institution writes it: title, names, surname. */
export function displayName(p: { readonly title: string | null; readonly firstName: string; readonly otherNames: string | null; readonly surname: string }): string {
  return [p.title, p.firstName, p.otherNames, p.surname].filter((s): s is string => s !== null && s !== '').join(' ');
}

/** Q4: the titles suggested in the form; any other is typed. */
export const SUGGESTED_TITLES: readonly string[] = Object.freeze(['Prof.', 'Dr', 'Engr', 'Arc.', 'Barr.', 'Pharm.', 'Mr', 'Mrs', 'Ms', 'Miss']);

/** Q7: the fields whose history is kept. Units have their own dated rows (Q6). */
export type StaffField =
  | 'title'
  | 'surname'
  | 'first_name'
  | 'other_names'
  | 'category'
  | 'cadre'
  | 'rank'
  | 'grade'
  | 'employment_type'
  | 'status'
  | 'staff_number';

/** One recorded change to one field. `seq` orders changes recorded on the same day. */
export interface FieldChange {
  readonly field: StaffField;
  readonly after: string | null;
  readonly effectiveOn: string;
  readonly seq: number;
}

/**
 * Q7: a field's value as at a day: the change to it with the latest `effectiveOn` on or before the day; between two
 * effective the same day, the later recorded. A back-dated change fills the history before a later-effective one and
 * never overrides it. `undefined` when the field had no value yet on that day.
 */
export function valueAsAt(changes: readonly FieldChange[], field: StaffField, day: string): string | null | undefined {
  let best: FieldChange | undefined;
  for (const c of changes) {
    if (c.field !== field || c.effectiveOn > day) continue;
    if (best === undefined || c.effectiveOn > best.effectiveOn || (c.effectiveOn === best.effectiveOn && c.seq > best.seq)) best = c;
  }
  return best === undefined ? undefined : best.after;
}

/** Q7: an effective date is a real day, today or earlier. */
export function staffEffectiveDateProblem(day: string, today: string): StaffProblem | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
    return staffProblem('staff.effective_date_invalid', 'Give the date as a calendar day.');
  }
  if (day > today) return staffProblem('staff.effective_date_future', 'A change can’t take effect in the future. Record it on the day.');
  return null;
}
