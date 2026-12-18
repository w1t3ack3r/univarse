import { describe, expect, it } from 'vitest';
import {
  changeIsConsequential,
  daysOverlap,
  firstSemester,
  instantYearOn,
  isWindowOpen,
  lagosDayCloses,
  lagosDayOpens,
  nextSemester,
  nextSessionName,
  periodProblem,
  sessionMayMove,
  sessionOverlapProblem,
  sessionDaysProblem,
  whichWindowApplies,
  windowPeriodProblem,
  windowState,
  windowTimesProblem,
  yearOn,
  type OverrideTimes,
  type PeriodDays,
} from './calendar.js';

const at = (iso: string) => new Date(iso);
const S = { name: '2025/2026', startDay: '2025-09-15', endDay: '2026-08-31' };

describe('Lagos days and a year on (Q7)', () => {
  it('a closing day closes at 23:59:59 Lagos time, and a day opens at midnight there', () => {
    expect(lagosDayCloses('2026-03-15').toISOString()).toBe('2026-03-15T22:59:59.000Z');
    expect(lagosDayOpens('2026-03-15').toISOString()).toBe('2026-03-14T23:00:00.000Z');
  });
  it('moves a day and an instant a year on, 29 February to 28 February', () => {
    expect(yearOn('2025-09-15')).toBe('2026-09-15');
    expect(yearOn('2028-02-29')).toBe('2029-02-28');
    expect(instantYearOn(at('2026-01-15T22:59:59.000Z')).toISOString()).toBe('2027-01-15T22:59:59.000Z');
    // 00:30 in Lagos on 1 January is still the 31st in UTC: the Lagos day is the one moved.
    expect(instantYearOn(at('2025-12-31T23:30:00.000Z')).toISOString()).toBe('2026-12-31T23:30:00.000Z');
  });
});

describe('sessions (Q3)', () => {
  it('takes two years in a row, real days, and days that belong to the name', () => {
    expect(sessionDaysProblem(S)).toBeNull();
    expect(sessionDaysProblem({ ...S, name: '2025/2027' })?.code).toBe('calendar.session.name_invalid');
    expect(sessionDaysProblem({ ...S, endDay: '2025-09-15' })?.code).toBe('calendar.session.dates_invalid');
    expect(sessionDaysProblem({ ...S, startDay: '2025-02-30' })?.code).toBe('calendar.session.dates_invalid');
    expect(sessionDaysProblem({ ...S, startDay: '2024-09-15' })?.code).toBe('calendar.session.dates_outside_name');
    expect(sessionDaysProblem({ ...S, startDay: '2026-01-10', endDay: '2027-06-30' })).toBeNull(); // a session delayed into its second year
    expect(sessionDaysProblem({ ...S, endDay: '2028-01-01' })?.code).toBe('calendar.session.dates_outside_name');
  });
  it('moves forward only: draft, scheduled, active, completed, archived', () => {
    expect(sessionMayMove('DRAFT', 'SCHEDULED')).toBe(true);
    expect(sessionMayMove('SCHEDULED', 'ACTIVE')).toBe(true);
    expect(sessionMayMove('ACTIVE', 'COMPLETED')).toBe(true);
    expect(sessionMayMove('COMPLETED', 'ARCHIVED')).toBe(true);
    expect(sessionMayMove('DRAFT', 'ACTIVE')).toBe(false);
    expect(sessionMayMove('SCHEDULED', 'DRAFT')).toBe(false);
    expect(sessionMayMove('COMPLETED', 'ACTIVE')).toBe(false);
  });
  it('refuses an overlap with another session, sharing a day included', () => {
    const next = { name: '2026/2027', startDay: '2026-08-31', endDay: '2027-08-31' };
    expect(sessionOverlapProblem(next, [S])).toMatchObject({ code: 'calendar.session.overlaps', details: { session: '2025/2026' } });
    expect(sessionOverlapProblem({ ...next, startDay: '2026-09-01' }, [S])).toBeNull();
    expect(sessionOverlapProblem(S, [S])).toBeNull(); // itself
    expect(daysOverlap({ startDay: '2025-01-01', endDay: '2025-01-31' }, { startDay: '2025-01-31', endDay: '2025-02-28' })).toBe(true);
  });
  it('names the next session', () => {
    expect(nextSessionName('2025/2026')).toBe('2026/2027');
  });
});

describe('periods (Q4, Q6)', () => {
  const first: PeriodDays = { id: 'p1', kind: 'SEMESTER', number: 1, name: 'Harmattan Semester', startDay: '2025-09-15', endDay: '2026-02-15' };
  const second: PeriodDays = { id: 'p2', kind: 'SEMESTER', number: 2, name: 'Rain Semester', startDay: '2026-02-16', endDay: '2026-07-31' };
  it('falls inside its session; a semester is numbered once and overlaps no other semester', () => {
    expect(periodProblem(first, S, [])).toBeNull();
    expect(periodProblem({ ...first, startDay: '2025-09-01' }, S, [])?.code).toBe('calendar.period.outside_session');
    expect(periodProblem({ ...first, endDay: '2025-09-14' }, S, [])?.code).toBe('calendar.period.dates_invalid');
    expect(periodProblem({ ...first, number: 4 }, S, [])?.code).toBe('calendar.period.number_invalid');
    expect(periodProblem({ ...second, number: 1 }, S, [first])?.code).toBe('calendar.period.number_taken');
    expect(periodProblem({ ...second, startDay: '2026-02-15' }, S, [first])?.code).toBe('calendar.period.overlaps');
    expect(periodProblem(second, S, [first])).toBeNull();
    expect(periodProblem({ ...first, name: ' ' }, S, [])?.code).toBe('calendar.period.name_invalid');
    expect(periodProblem(first, S, [first])).toBeNull(); // itself, when edited
  });
  it('lets a special period overlap a semester, and gives it no number', () => {
    const siwes: PeriodDays = { kind: 'siwes', number: null, name: 'SIWES', startDay: '2026-03-01', endDay: '2026-08-31' };
    expect(periodProblem(siwes, S, [first, second])).toBeNull();
    expect(periodProblem({ ...siwes, number: 1 }, S, [])?.code).toBe('calendar.period.number_invalid');
  });
  it('starts with the lowest numbered semester, then the next', () => {
    const siwes = { kind: 'siwes', number: null };
    expect(firstSemester([second, siwes, first])).toBe(first);
    expect(nextSemester([second, siwes, first], first)).toBe(second);
    expect(nextSemester([second, first], second)).toBeNull();
    expect(firstSemester([siwes])).toBeNull();
  });
});

describe('windows (Q9, Q10, Q14)', () => {
  const w = { opensAt: at('2026-01-05T08:00:00+01:00'), closesAt: lagosDayCloses('2026-01-15') };
  it('is upcoming, open from its opening instant to its closing instant, then closed', () => {
    expect(windowState(w, at('2026-01-05T07:59:59.999+01:00'))).toBe('UPCOMING');
    expect(windowState(w, at('2026-01-05T08:00:00+01:00'))).toBe('OPEN');
    expect(windowState(w, at('2026-01-15T23:59:59+01:00'))).toBe('OPEN');
    expect(windowState(w, at('2026-01-15T23:59:59.001+01:00'))).toBe('CLOSED');
  });
  it('opens before it closes, inside its session, Lagos time', () => {
    expect(windowTimesProblem(w, S)).toBeNull();
    expect(windowTimesProblem({ opensAt: w.closesAt, closesAt: w.opensAt }, S)?.code).toBe('calendar.window.times_invalid');
    expect(windowTimesProblem({ opensAt: lagosDayOpens('2025-09-15'), closesAt: lagosDayCloses('2026-08-31') }, S)).toBeNull();
    expect(windowTimesProblem({ opensAt: at('2025-09-14T23:59:59+01:00'), closesAt: w.closesAt }, S)?.code).toBe('calendar.window.outside_session');
    expect(windowTimesProblem({ opensAt: w.opensAt, closesAt: at('2026-09-01T00:00:00+01:00') }, S)?.code).toBe('calendar.window.outside_session');
  });
  it('gives a type that needs a special period one of that kind', () => {
    expect(windowPeriodProblem({ needsPeriod: null }, null)).toBeNull();
    expect(windowPeriodProblem({ needsPeriod: 'siwes' }, { kind: 'siwes' })).toBeNull();
    expect(windowPeriodProblem({ needsPeriod: 'siwes' }, { kind: 'SEMESTER' })?.code).toBe('calendar.window.needs_period');
    expect(windowPeriodProblem({ needsPeriod: 'siwes' }, null)?.code).toBe('calendar.window.needs_period');
  });
  it('treats a change as consequential from the moment it opened', () => {
    expect(changeIsConsequential(w.opensAt, at('2026-01-05T07:59:59+01:00'))).toBe(false);
    expect(changeIsConsequential(w.opensAt, w.opensAt)).toBe(true);
    expect(changeIsConsequential(w.opensAt, at('2026-02-01T00:00:00+01:00'))).toBe(true);
  });
});

describe('which window applies (Q12): the programme, then the nearest unit up the tree, then the window', () => {
  // The institution ROOT; the Faculty of Science SCI; Computer Science CSC under it, owning the B.Sc. P1; Physics PHY.
  const place = { programmeId: 'P1', unitPath: ['ROOT', 'SCI', 'CSC'] };
  const window = { opensAt: at('2026-01-05T08:00:00+01:00'), closesAt: lagosDayCloses('2026-01-15') };
  const o = (id: string, scope: OverrideTimes['scope'], closeDay: string): OverrideTimes => ({ id, scope, opensAt: window.opensAt, closesAt: lagosDayCloses(closeDay) });
  const faculty = o('oSCI', { kind: 'UNIT', unitId: 'SCI' }, '2026-01-17');
  const department = o('oCSC', { kind: 'UNIT', unitId: 'CSC' }, '2026-01-18');
  const programme = o('oP1', { kind: 'PROGRAMME', programmeId: 'P1' }, '2026-01-20');
  const physics = o('oPHY', { kind: 'UNIT', unitId: 'PHY' }, '2026-01-25');
  const other = o('oP2', { kind: 'PROGRAMME', programmeId: 'P2' }, '2026-01-30');

  it('the window, with no override on the way', () => {
    const r = whichWindowApplies(window, [physics, other], place);
    expect(r.decidedBy).toEqual({ kind: 'WINDOW' });
    expect(r.closesAt).toBe(window.closesAt);
    expect(r.passedOver).toEqual([
      { overrideId: 'oPHY', why: 'NOT_ABOVE_PROGRAMME' },
      { overrideId: 'oP2', why: 'ANOTHER_PROGRAMME' },
    ]);
  });
  it('the faculty over the window, two steps above the owner', () => {
    expect(whichWindowApplies(window, [faculty], place).decidedBy).toEqual({ kind: 'UNIT', overrideId: 'oSCI', unitId: 'SCI', stepsAboveOwner: 1 });
  });
  it('the department over the faculty', () => {
    const r = whichWindowApplies(window, [faculty, department, physics], place);
    expect(r.decidedBy).toEqual({ kind: 'UNIT', overrideId: 'oCSC', unitId: 'CSC', stepsAboveOwner: 0 });
    expect(r.closesAt.toISOString()).toBe('2026-01-18T22:59:59.000Z');
    expect(r.passedOver).toContainEqual({ overrideId: 'oSCI', why: 'NEARER_UNIT' });
  });
  it('the programme over every unit', () => {
    const r = whichWindowApplies(window, [faculty, department, programme, other], place);
    expect(r.decidedBy).toEqual({ kind: 'PROGRAMME', overrideId: 'oP1' });
    expect(r.passedOver).toEqual([
      { overrideId: 'oSCI', why: 'PROGRAMME_DECIDED' },
      { overrideId: 'oCSC', why: 'PROGRAMME_DECIDED' },
      { overrideId: 'oP2', why: 'ANOTHER_PROGRAMME' },
    ]);
  });
  it('an override at the institution itself is the nearest only when nothing is nearer', () => {
    const root = o('oROOT', { kind: 'UNIT', unitId: 'ROOT' }, '2026-01-16');
    expect(whichWindowApplies(window, [root], place).decidedBy).toMatchObject({ kind: 'UNIT', unitId: 'ROOT', stepsAboveOwner: 2 });
    expect(whichWindowApplies(window, [root, faculty], place).decidedBy).toMatchObject({ unitId: 'SCI' });
  });
  it('is open for a programme by the time that decided (Q14)', () => {
    const late = at('2026-01-19T12:00:00+01:00');
    expect(isWindowOpen(window, [faculty, department], place, late)).toBe(false); // the department closed on the 18th
    expect(isWindowOpen(window, [faculty, department, programme], place, late)).toBe(true); // the programme's runs to the 20th
    expect(isWindowOpen(window, [department], { programmeId: 'P3', unitPath: ['ROOT', 'SCI', 'PHY'] }, late)).toBe(false); // Physics has none
  });
});
