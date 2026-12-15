import { describe, expect, it } from 'vitest';
import { codes, creditUnits, pairWords, sessionOn, sessionsAround } from './words';

const c = (...cs: string[]) => cs.map((code) => ({ code }));

describe('[D2] course and equivalence words', () => {
  it('names courses in a list, the last joined by “and”', () => {
    expect(codes([])).toBe('');
    expect(codes(c('CSC 101'))).toBe('CSC 101');
    expect(codes(c('CSC 101', 'CSC 102'))).toBe('CSC 101 and CSC 102');
    expect(codes(c('CSC 101', 'CSC 102', 'MTH 101'))).toBe('CSC 101, CSC 102 and MTH 101');
  });

  it('counts units in words', () => {
    expect(creditUnits(0)).toBe('0 units');
    expect(creditUnits(1)).toBe('1 unit');
    expect(creditUnits(3)).toBe('3 units');
  });

  it('writes an equivalence in the glossary’s words, never arrows (E9)', () => {
    expect(pairWords({ passed: c('CSC 201'), countsAs: c('CSC 101'), oneWay: false })).toBe('CSC 201 and CSC 101 count for one another');
    expect(pairWords({ passed: c('CSC 201'), countsAs: c('CSC 101'), oneWay: true })).toBe('CSC 201 counts for CSC 101');
    expect(pairWords({ passed: c('CSC 201', 'CSC 202'), countsAs: c('CSC 101'), oneWay: true })).toBe('CSC 201 and CSC 202 count for CSC 101');
  });

  it('takes today’s session to begin in September, as a default only (E6)', () => {
    expect(sessionOn('2026-08-31')).toBe('2025/2026');
    expect(sessionOn('2026-09-01')).toBe('2026/2027');
    expect(sessionOn('2027-01-15')).toBe('2026/2027');
    expect(sessionOn('2026-12-13')).toBe('2026/2027');
  });

  it('offers sessions either side of today’s, oldest first, today’s among them', () => {
    const around = sessionsAround('2026-12-13', 2, 1);
    expect(around).toEqual(['2024/2025', '2025/2026', '2026/2027', '2027/2028']);
    expect(sessionsAround('2026-12-13')).toHaveLength(10);
    expect(sessionsAround('2026-12-13')).toContain('2026/2027');
  });
});
