// Tenant settings registry (spec 0007 ST1). The only place a setting key exists. The API validates
// writes and stored values with these schemas, and the web form uses the same ones.
import { z } from 'zod';
import type { Permission } from './permissions.js';
import type { ProductKey } from './products.js';

export type SettingScope = 'INSTITUTION' | 'ORG_UNIT' | 'PROGRAMME';

/** Spec 0050 Q3: where a setting sits on the Settings page, in the order shown. */
export const SETTING_GROUPS = ['security', 'records', 'registration'] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

const label = z.string().min(1);
const bounds = { min: z.number().int(), max: z.number().int() } as const;

/**
 * Spec 0050 Q3, A1: how a setting is shown. One generic form draws each kind, so a new key needs no new page. The bounds
 * only help the reader: the key's schema decides.
 */
export const SettingKind = z.discriminatedUnion('type', [
  /** One whole number: the value is a number. */
  z.object({ type: z.literal('number'), unit: label, ...bounds }).strict(),
  /** A lowest and a highest: the value is `{ min, max }`. */
  z.object({ type: z.literal('range'), unit: label, ...bounds }).strict(),
  /** One of a few: the value is one of the options'. */
  z.object({ type: z.literal('choice'), options: z.array(z.object({ value: label, label }).strict()).min(2) }).strict(),
  /** On or off: the value is a boolean. */
  z.object({ type: z.literal('switch'), on: label, off: label }).strict(),
  /** A small table of whole numbers: the value is `{ [row]: { [column]: number } }`. Each row states its own maximum. */
  z
    .object({
      type: z.literal('limits'),
      columns: z.array(z.object({ key: label, label, unit: label, min: z.number().int() }).strict()).min(1),
      rows: z.array(z.object({ key: label, label, max: z.record(z.string(), z.number().int()) }).strict()).min(1),
    })
    .strict(),
]);
type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;
export type SettingKind = DeepReadonly<z.infer<typeof SettingKind>>;

export interface SettingDef<S extends z.ZodType = z.ZodType> {
  readonly schema: S;
  readonly default: z.infer<S>;
  readonly scopes: readonly SettingScope[];
  /** Owning product: the key is 404 while that product isn't active for the tenant (spec 0003). */
  readonly product: ProductKey;
  /** Who may change it. Narrow per area (spec 0007 D3); reading needs `settings.tenant.view`. */
  readonly manage: Permission;
  /** Applies from a date or session (later keys). False: takes effect when it changes. */
  readonly effectiveDated: boolean;
  /** Values are redacted in audit events. */
  readonly sensitive: boolean;
  /** Plain-language name for the UI. */
  readonly label: string;
  /** Spec 0050 Q3: the page's section, a line or two of help, and how it's drawn. */
  readonly group: SettingGroup;
  readonly help: string;
  readonly kind: SettingKind;
}

const whole = { error: 'Enter a whole number.' } as const;
const units = z
  .number(whole)
  .int(whole)
  .min(1, { error: 'Must be at least 1.' })
  .max(60, { error: 'Must be 60 or fewer.' });

export const UnitLimits = z
  .object({ min: units, max: units })
  .strict()
  .refine((v) => v.min <= v.max, { path: ['max'], error: 'The maximum must be at least the minimum.' })
  // JSON Schema can't compare two fields, so the document states it as a runtime rule (spec 0011).
  .meta({ description: 'Runtime rule (not expressible in JSON Schema): min ≤ max, otherwise 422 settings.invalid_value.' });

/**
 * docs/08 §3.3: how long a session lasts, by user type. The platform's baseline: the default, and the most an institution
 * may set (spec 0050 Q5). The setting's schema is built from it, so no permission can pass it.
 */
export const SESSION_BASELINE = {
  student: { idleMinutes: 60, totalHours: 12 },
  staff: { idleMinutes: 30, totalHours: 10 },
  privileged: { idleMinutes: 15, totalHours: 8 },
} as const;

/** Spec 0050 A4: the least, so a mistake can't sign everyone out for good, the person who'd fix it included. */
export const SESSION_FLOOR = { idleMinutes: 5, totalHours: 1 } as const;

const atMost = (min: number, max: number, unit: string) =>
  z
    .number(whole)
    .int(whole)
    .min(min, { error: `Must be at least ${String(min)} ${min === 1 ? unit : `${unit}s`}.` })
    .max(max, { error: `Can’t be more than ${String(max)} ${unit}s.` });
const sessionLimit = (most: { idleMinutes: number; totalHours: number }) =>
  z
    .object({
      idleMinutes: atMost(SESSION_FLOOR.idleMinutes, most.idleMinutes, 'minute'),
      totalHours: atMost(SESSION_FLOOR.totalHours, most.totalHours, 'hour'),
    })
    .strict();

export const SessionLimits = z
  .object({
    student: sessionLimit(SESSION_BASELINE.student),
    staff: sessionLimit(SESSION_BASELINE.staff),
    privileged: sessionLimit(SESSION_BASELINE.privileged),
  })
  .strict();
export type SessionLimits = z.infer<typeof SessionLimits>;

/** docs/16 §5: an import's file and rows hold personal data. Never kept longer than this. */
export const IMPORT_RETENTION_MAX_DAYS = 30;
const IMPORT_RETENTION_MIN_DAYS = 7;

export const SETTINGS = {
  /** docs/08 §3.3; spec 0050 Q5. Read by the session service on every request. */
  'security.sessionLimits': {
    schema: SessionLimits,
    default: SESSION_BASELINE,
    scopes: ['INSTITUTION'],
    product: 'core',
    manage: 'settings.tenant.manage',
    effectiveDated: false,
    sensitive: false,
    label: 'How long people stay signed in',
    group: 'security',
    help: 'You can shorten these times, but not go past UniVarse’s limits. A change applies to people who are signed in too: anyone already past a new limit is signed out when they next do something, including you.',
    kind: {
      type: 'limits',
      columns: [
        { key: 'idleMinutes', label: 'Without activity', unit: 'minutes', min: SESSION_FLOOR.idleMinutes },
        { key: 'totalHours', label: 'In total', unit: 'hours', min: SESSION_FLOOR.totalHours },
      ],
      rows: [
        { key: 'student', label: 'Students and applicants', max: SESSION_BASELINE.student },
        { key: 'staff', label: 'Staff', max: SESSION_BASELINE.staff },
        { key: 'privileged', label: 'Staff with administrative access', max: SESSION_BASELINE.privileged },
      ],
    },
  },
  /** docs/07 §9, docs/16 §5; spec 0050 Q6. Read by the imports' clean-up. */
  'imports.retentionDays': {
    schema: z
      .number(whole)
      .int(whole)
      .min(IMPORT_RETENTION_MIN_DAYS, { error: `Must be at least ${String(IMPORT_RETENTION_MIN_DAYS)} days.` })
      .max(IMPORT_RETENTION_MAX_DAYS, { error: `Can’t be more than ${String(IMPORT_RETENTION_MAX_DAYS)} days.` }),
    default: IMPORT_RETENTION_MAX_DAYS,
    scopes: ['INSTITUTION'],
    product: 'core',
    manage: 'settings.tenant.manage',
    effectiveDated: false,
    sensitive: false,
    label: 'Keep imported files for',
    group: 'records',
    help: 'An imported file holds people’s details, so it’s deleted after this time, counted from when the import ended. A shorter time also applies to files you already have. What was imported stays, and so does the record of who imported it.',
    kind: { type: 'number', unit: 'days', min: IMPORT_RETENTION_MIN_DAYS, max: IMPORT_RETENTION_MAX_DAYS },
  },
  /**
   * docs/04 §5. 15 and 24 are configurable demo defaults; each institution sets its own (spec 0007 D1).
   * Not yet enforced: course registration consumes it in Phase 4.
   */
  'registration.unitLimits': {
    schema: UnitLimits,
    default: { min: 15, max: 24 },
    scopes: ['INSTITUTION'],
    product: 'academics',
    manage: 'settings.registration.manage',
    effectiveDated: false,
    sensitive: false,
    label: 'Units per semester',
    group: 'registration',
    help: 'The fewest and the most units a student may register for in one semester. Course registration will use these limits once it opens in UniVarse. Nothing changes for students yet.',
    kind: { type: 'range', unit: 'units per semester', min: 1, max: 60 },
  },
} as const satisfies Record<string, SettingDef>;

export type SettingKey = keyof typeof SETTINGS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTINGS)[K]['schema']>;

export const isSettingKey = (k: string): k is SettingKey => Object.hasOwn(SETTINGS, k);
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

/** The read shape every client sees (ST2, ST6). */
export interface SettingView<K extends SettingKey = SettingKey> {
  readonly key: K;
  readonly label: string;
  readonly group: SettingGroup;
  readonly help: string;
  readonly kind: SettingKind;
  readonly value: SettingValue<K>;
  readonly default: SettingValue<K>;
  readonly source: 'default' | 'tenant';
  /** 0 while on the default. Sent back as `If-Match: "v{version}"`. */
  readonly version: number;
  readonly updatedAt: string | null;
  readonly updatedBy: { readonly id: string; readonly displayName: string } | null;
  /** Whether this user may change it (drives the UI; the API still checks). */
  readonly canManage: boolean;
}
