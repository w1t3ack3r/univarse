// Spec 0050 Q3, A1: what every settings form needs, by kind: its fields, a draft as typed, the check with the key's own
// schema (the API's), and the value in words. No kind knows a key, so a new key needs nothing here.
import type { SettingKind } from '@univarse/contracts';

/** As typed: a field's path (`max`, `student.idleMinutes`, or `value` when the value isn't an object) to its text. */
export type Draft = Readonly<Record<string, string>>;
export type Errors = Readonly<Record<string, string>>;

export interface NumberField {
  readonly path: string;
  readonly label: string;
  /** What the field allows, and its default. */
  readonly hint: string;
}
export interface FieldGroup {
  /** Who or what these fields are about, when there's more than one group. */
  readonly legend: string | null;
  readonly fields: readonly NumberField[];
}

/** The whole value's own field. */
export const WHOLE = 'value';
const isText = (kind: SettingKind) => kind.type === 'choice' || kind.type === 'switch';

const at = (value: unknown, path: string): unknown =>
  path === WHOLE ? value : path.split('.').reduce<unknown>((v, k) => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>)[k] : undefined), value);
const allows = (min: number, max: number, standard: unknown) => `${String(min)} to ${String(max)}. Default ${String(standard)}.`;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The number fields of a kind, with the default beside each. A choice and a switch have none (see `options`). */
export function groups(kind: SettingKind, standard: unknown): readonly FieldGroup[] {
  switch (kind.type) {
    case 'number':
      return [{ legend: null, fields: [{ path: WHOLE, label: capital(kind.unit), hint: allows(kind.min, kind.max, standard) }] }];
    case 'range': {
      const unit = kind.unit.split(' ')[0] ?? kind.unit;
      return [
        {
          legend: null,
          fields: [
            { path: 'min', label: `Minimum ${unit}`, hint: allows(kind.min, kind.max, at(standard, 'min')) },
            { path: 'max', label: `Maximum ${unit}`, hint: allows(kind.min, kind.max, at(standard, 'max')) },
          ],
        },
      ];
    }
    case 'limits':
      return kind.rows.map((r) => ({
        legend: r.label,
        fields: kind.columns.map((c) => {
          const path = `${r.key}.${c.key}`;
          return { path, label: `${c.label} (${c.unit})`, hint: allows(c.min, r.max[c.key] ?? c.min, at(standard, path)) };
        }),
      }));
    case 'choice':
    case 'switch':
      return [];
  }
}

/** The answers of a choice or a switch: a switch is saved with the form, so it's asked as two answers too. */
export function options(kind: SettingKind): readonly { readonly value: string; readonly label: string }[] {
  if (kind.type === 'choice') return kind.options;
  if (kind.type === 'switch') return [{ value: 'true', label: kind.on }, { value: 'false', label: kind.off }];
  return [];
}

const paths = (kind: SettingKind) => (isText(kind) ? [WHOLE] : groups(kind, undefined).flatMap((g) => g.fields.map((f) => f.path)));

export const toDraft = (kind: SettingKind, value: unknown): Draft => Object.fromEntries(paths(kind).map((p) => [p, String(at(value, p))]));

/** Whether anything differs from the saved value, as typed. */
export function changed(kind: SettingKind, draft: Draft, value: unknown): boolean {
  const saved = toDraft(kind, value);
  return paths(kind).some((p) => (draft[p] ?? '').trim() !== saved[p]);
}

/** Whole numbers only: an empty field isn't 0, and the schema says what's wrong. */
const number = (s: string | undefined) => (/^\d+$/.test((s ?? '').trim()) ? Number((s ?? '').trim()) : Number.NaN);

function toValue(kind: SettingKind, draft: Draft): unknown {
  switch (kind.type) {
    case 'number':
      return number(draft[WHOLE]);
    case 'range':
      return { min: number(draft.min), max: number(draft.max) };
    case 'limits':
      return Object.fromEntries(kind.rows.map((r) => [r.key, Object.fromEntries(kind.columns.map((c) => [c.key, number(draft[`${r.key}.${c.key}`])]))]));
    case 'switch':
      return draft[WHOLE] === 'true';
    case 'choice':
      return draft[WHOLE];
  }
}

interface Issue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}
/** A key's schema, as far as the form needs it. */
export interface Checks<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: { issues: readonly Issue[] } };
}

/** The first problem of each field, by its path. The API's own (dotted paths) read the same way. */
export function byField(kind: SettingKind, issues: readonly { readonly path: string; readonly message: string }[]): Errors {
  const known = new Set(paths(kind));
  const out: Record<string, string> = {};
  for (const i of issues) {
    const p = i.path === '' ? WHOLE : i.path;
    if (known.has(p) && out[p] === undefined) out[p] = i.message;
  }
  return out;
}

export function check<T>(schema: Checks<T>, kind: SettingKind, draft: Draft): { readonly value?: T; readonly errors: Errors } {
  const r = schema.safeParse(toValue(kind, draft));
  if (r.success) return { value: r.data, errors: {} };
  return { errors: byField(kind, r.error.issues.map((i) => ({ path: i.path.map(String).join('.'), message: i.message }))) };
}

/** The value in a sentence ("16 to 26 units per semester"), or null for a table, which is shown instead. */
export function inWords(kind: SettingKind, value: unknown): string | null {
  switch (kind.type) {
    case 'number':
      return `${String(value)} ${kind.unit}`;
    case 'range':
      return `${String(at(value, 'min'))} to ${String(at(value, 'max'))} ${kind.unit}`;
    case 'choice':
    case 'switch':
      return options(kind).find((o) => o.value === String(value))?.label ?? String(value);
    case 'limits':
      return null;
  }
}

/** Where a range sits on its own scale, in percent. A range of one value still shows. */
export function band(kind: Extract<SettingKind, { type: 'range' }>, value: unknown): { readonly left: number; readonly width: number } {
  const span = kind.max - kind.min;
  const min = Number(at(value, 'min'));
  const width = Math.max(((Number(at(value, 'max')) - min) / span) * 100, 1.5);
  return { left: Math.min(((min - kind.min) / span) * 100, 100 - width), width };
}

const count = new Intl.NumberFormat('en-NG', { maximumFractionDigits: 1 });
/** Storage as people say it: 0 KB, 640 KB, 12.4 MB, 1 GB. */
export function size(bytes: number): string {
  const KB = 1024;
  if (bytes < KB ** 2) return `${count.format(Math.ceil(bytes / KB))} KB`;
  if (bytes < KB ** 3) return `${count.format(bytes / KB ** 2)} MB`;
  return `${count.format(bytes / KB ** 3)} GB`;
}

/** How full the institution's storage is: the bar, and whether uploads are being refused. */
export function storage(use: { readonly limitBytes: number; readonly usedBytes: number }): { readonly words: string; readonly percent: number; readonly full: boolean } {
  const full = use.usedBytes >= use.limitBytes;
  const percent = full ? 100 : use.usedBytes === 0 ? 0 : Math.max((use.usedBytes / use.limitBytes) * 100, 1.5);
  return { words: `${size(use.usedBytes)} of ${size(use.limitBytes)}`, percent, full };
}
