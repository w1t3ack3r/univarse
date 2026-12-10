import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDays, attentionOf, duration, ending, fullName, isUuid, param, type ProgrammeRow, type Standing } from './words';

const standing = (s: Standing['standing'], validTo: string | null = null): Standing => ({ regulator: 'nuc', name: 'National Universities Commission', standing: s, validTo }) as Standing;
const row = (...s: Standing[]) => ({ accreditation: s }) as unknown as ProgrammeRow;

describe('[spec 0047 PR D1] the programme words', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says a duration in years, halves included, and one semester as a semester', () => {
    expect(duration(8)).toBe('4 years');
    expect(duration(2)).toBe('1 year');
    expect(duration(3)).toBe('1½ years');
    expect(duration(1)).toBe('1 semester');
  });

  it('says when accreditation ends, or ended', () => {
    expect(ending(standing('INTERIM', '2027-02-07'))).toBe('ends 7 Feb 2027');
    expect(ending(standing('EXPIRED', '2026-01-31'))).toBe('ended 31 Jan 2026');
    expect(ending(standing('FULL'))).toBe('');
  });

  it('finds what needs attention as the API does: ending within 180 days or ended, and none recorded', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T09:00:00Z'));
    const soon = standing('INTERIM', addDays('2026-12-09', 180));
    const later = standing('FULL', addDays('2026-12-09', 181));
    const ended = standing('EXPIRED', '2026-11-30');
    const open = standing('APPROVED_TO_RUN'); // no end: never "ending"
    const none = standing('NONE_RECORDED');
    expect(attentionOf(row(soon, later, ended, open, none), 'ACCREDITATION_ENDING')).toEqual([soon, ended]);
    expect(attentionOf(row(soon, later, ended, open, none), 'ACCREDITATION_NONE')).toEqual([none]);
    expect(attentionOf({ accreditation: null } as unknown as ProgrammeRow, 'ACCREDITATION_NONE')).toEqual([]);
  });

  it('names a programme with its award, and reads its parameters strictly', () => {
    expect(fullName({ name: 'Computer Science', qualification: { abbreviation: 'B.Sc.' } })).toBe('B.Sc. Computer Science');
    expect(isUuid('0193a0c2-0000-7000-8000-000000000001')).toBe(true);
    expect(isUuid('../programmes')).toBe(false);
    expect(param({ q: 'phy', s: ['a', 'b'], e: '' }, 'q')).toBe('phy');
    expect(param({ q: 'phy', s: ['a', 'b'], e: '' }, 's')).toBeUndefined();
    expect(param({ q: 'phy', s: ['a', 'b'], e: '' }, 'e')).toBeUndefined();
  });

  it('adds days across a month and a year', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });
});
