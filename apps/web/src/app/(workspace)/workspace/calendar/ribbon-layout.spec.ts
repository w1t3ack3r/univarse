import { describe, expect, it } from 'vitest';
import { bandRows, groups, monthTicks, scale, todayAt, windowSpan } from './ribbon-layout';
import { dayWords, days, lagosDay, nextName, sessionAround, windowTimes } from './words';

const session = { startDay: '2026-09-01', endDay: '2027-08-31' };
const sem = (id: string, number: number, startDay: string, endDay: string) => ({ id, name: `${number === 1 ? 'First' : 'Second'} semester`, special: false, number, startDay, endDay });

describe('[0049 PR C] the ribbon’s scale', () => {
  it('places a day by its share of the session, and a span from its first day to its last, both included', () => {
    const s = scale(session);
    expect(s.total).toBe(365);
    expect(s.at('2026-09-01')).toBe(0);
    const whole = s.span('2026-09-01', '2027-08-31');
    expect([whole.left, Math.round(whole.width), whole.clippedStart, whole.clippedEnd]).toEqual([0, 100, false, false]);
    expect(s.span('2026-09-01', '2026-09-14').width).toBeCloseTo((14 / 365) * 100);
    // A single day is narrower than a bar can usefully be: it's drawn as a sliver.
    expect(s.span('2026-09-01', '2026-09-01').width).toBe(0.6);
  });

  it('clips a span that starts before the session or runs past it, and keeps a sliver for a tiny one', () => {
    const s = scale(session);
    expect(s.span('2026-08-20', '2026-09-10')).toMatchObject({ left: 0, clippedStart: true, clippedEnd: false });
    expect(s.span('2027-08-20', '2027-09-10')).toMatchObject({ clippedEnd: true });
    expect(scale({ startDay: '2026-09-01', endDay: '2036-08-31' }).span('2027-01-01', '2027-01-01').width).toBe(0.6);
  });

  it('ticks the first of each month, January with its year; today only inside the session', () => {
    const t = monthTicks(session);
    expect(t.map((x) => x.text).slice(1)).toEqual(['Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug']);
    expect(t.map((x) => x.year)).toEqual([null, null, null, null, '2027', null, null, null, null, null, null, null]);
    expect(t[0]?.pos).toBe(0);
    expect(todayAt(session, '2026-12-23')).toBeCloseTo((113 / 365) * 100);
    expect(todayAt(session, '2027-09-01')).toBeNull();
  });

  it('places a window by its Lagos days: a close at 23:59:59 Lagos is that day, though it is 22:59 UTC', () => {
    const w = windowSpan(scale(session), { opensAt: '2026-09-13T23:00:00.000Z', closesAt: '2026-10-16T22:59:59.000Z' });
    const s = scale(session);
    expect(w.left).toBeCloseTo(s.at('2026-09-14'));
    expect(w.left + w.width).toBeCloseTo(s.at('2026-10-17'));
  });
});

describe('[0049 PR C] the ribbon’s lanes', () => {
  const periods = [
    { id: 'siwes', name: 'SIWES', special: true, number: null, startDay: '2027-06-01', endDay: '2027-08-31' },
    sem('s2', 2, '2027-02-01', '2027-07-31'),
    sem('s1', 1, '2026-09-01', '2027-01-31'),
  ];
  const w = (id: string, periodId: string | null, opensAt: string) => ({ id, periodId, opensAt, closesAt: '2027-12-31T22:59:59.000Z' });

  it('groups windows by period in the session’s order, each in the order it opens, the session’s own last', () => {
    const g = groups(periods, [w('fees', null, '2026-09-01T00:00:00Z'), w('exams', 's1', '2027-01-11T00:00:00Z'), w('reg', 's1', '2026-09-14T00:00:00Z'), w('lost', 'gone', '2026-10-01T00:00:00Z')]);
    expect(g.map((x) => [x.period?.id ?? 'session', x.windows.map((y) => y.id)])).toEqual([
      ['s1', ['reg', 'exams']],
      ['s2', []],
      ['siwes', []],
      ['session', ['fees', 'lost']],
    ]);
    expect(groups(periods, []).some((x) => x.period === null)).toBe(false);
  });

  it('puts the semesters on the first band row and a special period on the first row free of overlap', () => {
    const { row, rows } = bandRows(periods);
    expect([row.get('s1'), row.get('s2'), row.get('siwes'), rows]).toEqual([0, 0, 1, 2]);
    const two = bandRows([...periods, { id: 'tp', name: 'Teaching practice', special: true, number: null, startDay: '2027-07-01', endDay: '2027-08-15' }]);
    expect([two.row.get('tp'), two.rows]).toEqual([2, 3]);
    expect(bandRows([{ id: 'only', name: 'Summer', special: true, number: null, startDay: '2027-06-01', endDay: '2027-07-31' }]).row.get('only')).toBe(0);
  });
});

describe('[0049 PR C] the calendar’s words, in Lagos time', () => {
  it('reads a day-only window as its days, and any other time with it', () => {
    expect(windowTimes('2026-09-13T23:00:00.000Z', '2026-10-16T22:59:59.000Z')).toBe(`${dayWords('2026-09-14')} – ${dayWords('2026-10-16', true)}`);
    expect(windowTimes('2026-09-14T08:00:00.000Z', '2026-10-16T16:30:00.000Z')).toBe(`${dayWords('2026-09-14')}, 09:00 – ${dayWords('2026-10-16', true)}, 17:30`);
    expect(windowTimes('2026-12-20T23:00:00.000Z', '2027-01-10T22:59:59.000Z')).toContain('2026');
  });

  it('turns an instant into its Lagos day, and spans and names as people write them', () => {
    expect(lagosDay('2026-10-16T23:30:00.000Z')).toBe('2026-10-17');
    expect(days('2026-09-14', '2027-01-29')).toBe(`${dayWords('2026-09-14', true)} – ${dayWords('2027-01-29', true)}`);
    expect(days('2027-02-01', '2027-07-31')).toBe(`${dayWords('2027-02-01')} – ${dayWords('2027-07-31', true)}`);
    expect(sessionAround('2026-12-23')).toEqual({ name: '2026/2027', startDay: '2026-09-01', endDay: '2027-08-31' });
    expect(sessionAround('2026-07-01').name).toBe('2025/2026');
    expect(nextName('2026/2027')).toBe('2027/2028');
  });
});
