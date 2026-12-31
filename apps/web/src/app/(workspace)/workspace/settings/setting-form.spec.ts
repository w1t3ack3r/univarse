/** Spec 0050 acceptance 1: the registry's description drives the forms; each kind is drawn and checked here. */
import { SETTING_KEYS, SETTINGS, type SettingKind } from '@univarse/contracts';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { band, byField, changed, check, groups, inWords, options, size, storage, toDraft, type Checks, type Draft, type Errors } from './setting-form';
import { SettingFields, SettingValue } from './SettingFields';

const KINDS = {
  number: { type: 'number', unit: 'days', min: 7, max: 30 },
  range: { type: 'range', unit: 'units per semester', min: 1, max: 60 },
  choice: { type: 'choice', options: [{ value: 'any', label: 'Any order' }, { value: 'fixed', label: 'A fixed order' }] },
  switch: { type: 'switch', on: 'Shown to students', off: 'Hidden from students' },
  limits: { type: 'limits', columns: [{ key: 'idle', label: 'Without activity', unit: 'minutes', min: 5 }, { key: 'total', label: 'In total', unit: 'hours', min: 1 }], rows: [{ key: 'staff', label: 'Staff', max: { idle: 30, total: 10 } }, { key: 'student', label: 'Students', max: { idle: 60, total: 12 } }] },
} as const satisfies Record<string, SettingKind>;
const LIMITS = { staff: { idle: 20, total: 8 }, student: { idle: 60, total: 12 } };

const draw = (kind: SettingKind, value: unknown, standard: unknown, errors: Errors = {}, draft: Draft = toDraft(kind, value)) =>
  renderToStaticMarkup(createElement(SettingFields, { kind, label: 'The setting', standard, draft, errors, onEdit: () => undefined }));
const shown = (kind: SettingKind, value: unknown) => renderToStaticMarkup(createElement(SettingValue, { kind, value })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const anything: Checks<unknown> = { safeParse: (data) => ({ success: true, data }) };

describe('[1] each kind has its form', () => {
  it('a number: one labelled field, with what it allows and its default', () => {
    const html = draw(KINDS.number, 14, 30);
    expect(html.match(/<input/g)).toHaveLength(1);
    expect(html).toContain('>Days</label>');
    expect(html).toContain('value="14"');
    expect(html).toContain('7 to 30. Default 30.');
    expect(shown(KINDS.number, 14)).toBe('14 days');
  });

  it('a range: a minimum and a maximum, and the bar beside the figure', () => {
    const html = draw(KINDS.range, { min: 16, max: 26 }, { min: 15, max: 24 });
    for (const t of ['>Minimum units</label>', '>Maximum units</label>', '1 to 60. Default 15.', '1 to 60. Default 24.']) expect(html).toContain(t);
    expect(shown(KINDS.range, { min: 16, max: 26 })).toBe('16–26 units per semester 1 60');
    expect(band(KINDS.range, { min: 1, max: 60 })).toEqual({ left: 0, width: 100 });
    expect(band(KINDS.range, { min: 60, max: 60 })).toEqual({ left: 98.5, width: 1.5 });
  });

  it('a choice and a switch: one answer of a named group, the default marked', () => {
    const choice = draw(KINDS.choice, 'fixed', 'any');
    expect(choice).toMatch(/<legend[^>]*>The setting<\/legend>/);
    expect(choice.match(/type="radio"/g)).toHaveLength(2);
    expect(choice).toMatch(/<input[^>]*checked=""[^>]*value="fixed"|<input[^>]*value="fixed"[^>]*checked=""/);
    expect(choice).toMatch(/Any order<span[^>]*>Default<\/span>/);
    const on = draw(KINDS.switch, true, false);
    expect(on).toMatch(/<input[^>]*checked=""[^>]*value="true"|<input[^>]*value="true"[^>]*checked=""/);
    expect(on).toMatch(/Hidden from students<span[^>]*>Default<\/span>/);
    expect([shown(KINDS.choice, 'fixed'), shown(KINDS.switch, false)]).toEqual(['A fixed order', 'Hidden from students']);
    expect(draw(KINDS.choice, 'any', 'any', { value: 'Choose one.' })).toMatch(/aria-describedby="([^"]+)".*id="\1"/s);
  });

  it('limits: a group per row, each field with its own row’s most', () => {
    const html = draw(KINDS.limits, LIMITS, LIMITS);
    expect(html.match(/<fieldset/g)).toHaveLength(2);
    for (const t of ['<legend>Staff</legend>', '>Without activity (minutes)</label>', '5 to 30. Default 20.', '5 to 60. Default 60.', '1 to 12. Default 12.', 'name="student.total"']) expect(html).toContain(t);
    expect(shown(KINDS.limits, LIMITS)).toBe('Who Without activity In total Staff 20 minutes 8 hours Students 60 minutes 12 hours');
  });

  it('an error is tied to its field', () => {
    const html = draw(KINDS.range, { min: 30, max: 20 }, { min: 15, max: 24 }, { max: 'Too small.' });
    expect(html.match(/aria-invalid="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-invalid="true"[^>]*name="max"|name="max"[^>]*aria-invalid="true"/);
  });
});

describe('a draft and its value', () => {
  it.each([
    [KINDS.number, 14],
    [KINDS.range, { min: 16, max: 26 }],
    [KINDS.choice, 'fixed'],
    [KINDS.switch, false],
    [KINDS.switch, true],
    [KINDS.limits, LIMITS],
  ] as const)('%# comes back as it went in, and counts as unchanged', (kind, value) => {
    const draft = toDraft(kind, value);
    expect(check(anything, kind, draft).value).toEqual(value);
    expect(changed(kind, draft, value)).toBe(false);
  });

  it('changed: any field that differs, spaces aside', () => {
    const draft = toDraft(KINDS.limits, LIMITS);
    expect(changed(KINDS.limits, { ...draft, 'student.idle': ' 60 ' }, LIMITS)).toBe(false);
    expect(changed(KINDS.limits, { ...draft, 'student.idle': '59' }, LIMITS)).toBe(true);
    expect(changed(KINDS.switch, { value: 'false' }, true)).toBe(true);
  });

  it('empty, a word, a fraction, a minus sign or an exponent is never a number', () => {
    const { schema, kind } = SETTINGS['imports.retentionDays'];
    for (const typed of ['', ' ', 'abc', '7.5', '-8', '1e1', '٣']) expect([typed, check(schema, kind, { value: typed }).errors]).toEqual([typed, { value: 'Enter a whole number.' }]);
    expect(check(schema, kind, { value: ' 14 ' })).toEqual({ value: 14, errors: {} });
  });

  it('the schema’s words land on the field they’re about', () => {
    const session = SETTINGS['security.sessionLimits'];
    const draft = { ...toDraft(session.kind, session.default), 'staff.idleMinutes': '31', 'privileged.totalHours': '0' };
    expect(check(session.schema, session.kind, draft)).toEqual({ errors: { 'staff.idleMinutes': 'Can’t be more than 30 minutes.', 'privileged.totalHours': 'Must be at least 1 hour.' } });
    const units = SETTINGS['registration.unitLimits'];
    expect(check(units.schema, units.kind, { min: '30', max: '20' }).errors).toEqual({ max: 'The maximum must be at least the minimum.' });
  });

  it('the API’s problems too, and one about no field of this form is left out', () => {
    expect(byField(KINDS.number, [{ path: '', message: 'a' }, { path: '', message: 'b' }])).toEqual({ value: 'a' });
    expect(byField(KINDS.range, [{ path: 'max', message: 'a' }, { path: 'other', message: 'b' }])).toEqual({ max: 'a' });
  });
});

describe('[1] every key in the registry', () => {
  it.each(SETTING_KEYS)('%s: its description draws its own default, and allows what its schema does', (key) => {
    const def = SETTINGS[key];
    const kind: SettingKind = def.kind;
    const draft = toDraft(kind, def.default);
    expect(Object.values(draft)).not.toContain('undefined');
    expect(check(def.schema as Checks<unknown>, kind, draft)).toEqual({ value: def.default, errors: {} });
    expect(inWords(kind, def.default) ?? shown(kind, def.default)).not.toContain('undefined');
    // Each field's stated bounds are the schema's own: at either end nothing is refused for that field, past it something is.
    for (const f of groups(kind, def.default).flatMap((g) => g.fields)) {
      const [least = 0, most = 0] = f.hint.split(/ to |\. /).map(Number);
      const problem = (n: number) => check(def.schema as Checks<unknown>, kind, { ...(kind.type === 'range' ? { min: String(n), max: String(n) } : draft), [f.path]: String(n) }).errors[f.path];
      expect([f.path, problem(least), problem(most)]).toEqual([f.path, undefined, undefined]);
      expect([f.path, problem(least - 1) !== undefined, problem(most + 1) !== undefined]).toEqual([f.path, true, true]);
    }
    for (const o of options(kind)) expect(check(def.schema as Checks<unknown>, kind, { value: o.value }).errors).toEqual({});
  });
});

describe('[4] storage, in words', () => {
  const GB = 1024 ** 3;
  it.each([
    [0, '0 KB'],
    [1, '1 KB'],
    [640 * 1024, '640 KB'],
    [13_002_342, '12.4 MB'],
    [GB, '1 GB'],
    [1.5 * GB, '1.5 GB'],
    [10_240 * GB, '10,240 GB'],
  ])('%d bytes is %s', (bytes, words) => {
    expect(size(bytes)).toBe(words);
  });

  it('full at the limit and past it; the least use still shows', () => {
    expect(storage({ limitBytes: GB, usedBytes: 0 })).toEqual({ words: '0 KB of 1 GB', percent: 0, full: false });
    expect(storage({ limitBytes: GB, usedBytes: 1024 })).toMatchObject({ percent: 1.5, full: false });
    expect(storage({ limitBytes: GB, usedBytes: GB / 2 })).toMatchObject({ percent: 50, full: false });
    for (const usedBytes of [GB, 3 * GB]) expect(storage({ limitBytes: GB, usedBytes })).toMatchObject({ percent: 100, full: true });
  });
});
