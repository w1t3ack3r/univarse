import { describe, expect, it } from 'vitest';
import {
  activationPlan,
  preparePlan,
  preparedSessionProblem,
  rolloverMayMove,
  rolloverTargetProblem,
  ROLLOVER_OPEN,
  samePeriod,
  structureReport,
  type CalendarSnapshot,
  type InstitutionTypes,
} from './rollover.js';

const at = (iso: string) => new Date(iso);
const types: InstitutionTypes = {
  periodTypes: new Set(['semester', 'siwes']),
  windowTypes: new Map([
    ['registration', { name: 'Course registration', needsPeriod: null }],
    ['score_entry', { name: 'Score entry', needsPeriod: null }],
    ['siwes_application', { name: 'SIWES application', needsPeriod: 'siwes' }],
  ]),
};
const sem = (number: number, startDay: string, endDay: string) => ({ kind: 'SEMESTER', number, name: number === 1 ? 'First semester' : 'Second semester', startDay, endDay });
const source: CalendarSnapshot = {
  session: { name: '2025/2026', startDay: '2025-09-15', endDay: '2026-08-31', status: 'ACTIVE' },
  periods: [sem(2, '2026-02-02', '2026-06-30'), sem(1, '2025-09-15', '2026-01-30'), { kind: 'siwes', number: null, name: 'SIWES', startDay: '2026-07-01', endDay: '2026-08-31' }],
  windows: [
    {
      typeKey: 'registration',
      period: { kind: 'SEMESTER', number: 1, name: 'First semester' },
      opensAt: at('2025-09-15T00:00:00+01:00'),
      closesAt: at('2026-01-15T23:59:59+01:00'),
      overrides: [
        { unitId: 'u-sci', programmeId: null, scopeName: 'Faculty of Science', scopeActive: true, opensAt: at('2025-09-15T00:00:00+01:00'), closesAt: at('2026-01-17T23:59:59+01:00'), reason: 'Late lab allocation' },
        { unitId: 'u-old', programmeId: null, scopeName: 'Old Department', scopeActive: false, opensAt: at('2025-09-15T00:00:00+01:00'), closesAt: at('2026-01-20T23:59:59+01:00'), reason: 'Merged' },
      ],
    },
    { typeKey: 'siwes_application', period: { kind: 'siwes', number: null, name: 'SIWES' }, opensAt: at('2026-05-01T00:00:00+01:00'), closesAt: at('2026-06-01T23:59:59+01:00'), overrides: [] },
    { typeKey: 'retired_window', period: null, opensAt: at('2025-10-01T00:00:00+01:00'), closesAt: at('2025-10-30T23:59:59+01:00'), overrides: [] },
  ],
};

describe('[0049 Q15] a run’s moves', () => {
  it('runs forward, pauses before activation, resumes from partial, and ends', () => {
    expect(rolloverMayMove('DRY_RUN', 'CONFIRMED')).toBe(true);
    expect(rolloverMayMove('RUNNING', 'AWAITING_ACTIVATION')).toBe(true);
    expect(rolloverMayMove('AWAITING_ACTIVATION', 'RUNNING')).toBe(true);
    expect(rolloverMayMove('PARTIAL', 'CONFIRMED')).toBe(true);
    // A running run isn't cancelled; nothing leaves the end states; confirming twice isn't a move.
    expect(rolloverMayMove('RUNNING', 'CANCELLED')).toBe(false);
    expect(rolloverMayMove('DONE', 'RUNNING')).toBe(false);
    expect(rolloverMayMove('CANCELLED', 'CONFIRMED')).toBe(false);
    expect(rolloverMayMove('CONFIRMED', 'CONFIRMED')).toBe(false);
    expect([...ROLLOVER_OPEN].sort()).toEqual(['AWAITING_ACTIVATION', 'CONFIRMED', 'PARTIAL', 'RUNNING']);
  });
});

describe('[0049 Q16] the target', () => {
  it('is the session after the source, or one that exists and hasn’t started', () => {
    expect(rolloverTargetProblem({ name: '2025/2026' }, null, '2026/2027')).toBeNull();
    expect(rolloverTargetProblem({ name: '2025/2026' }, null, '2027/2028')?.code).toBe('calendar.rollover.target_not_next');
    expect(rolloverTargetProblem({ name: '2025/2026' }, { name: '2026/2027', status: 'DRAFT' }, '2026/2027')).toBeNull();
    expect(rolloverTargetProblem({ name: '2025/2026' }, { name: '2027/2028', status: 'SCHEDULED' }, '2027/2028')).toBeNull();
    expect(rolloverTargetProblem({ name: '2025/2026' }, { name: '2026/2027', status: 'COMPLETED' }, '2026/2027')?.code).toBe('calendar.rollover.target_invalid');
    expect(rolloverTargetProblem({ name: '2025/2026' }, { name: '2024/2025', status: 'SCHEDULED' }, '2024/2025')?.code).toBe('calendar.rollover.target_invalid');
  });

  it('without an active session, is set up by hand first', () => {
    expect(rolloverTargetProblem(null, null, '2026/2027')?.code).toBe('calendar.rollover.no_source');
    expect(rolloverTargetProblem(null, { name: '2026/2027', status: 'SCHEDULED' }, '2026/2027')).toBeNull();
  });
});

describe('[0049 Q16 op 1, acceptance 11] preparing copies a year on and overwrites nothing', () => {
  it('creates the next session a year on, with its periods, windows and overrides', () => {
    const plan = preparePlan(source, null, '2026/2027', types);
    expect(plan.session).toEqual({ name: '2026/2027', startDay: '2026-09-15', endDay: '2027-08-31', action: 'CREATE' });
    expect(preparedSessionProblem(plan)).toBeNull();
    expect(plan.periods.action).toBe('COPY');
    // In day order, whatever order they were read in.
    expect(plan.periods.items.map((p) => [p.name, p.startDay, p.endDay])).toEqual([
      ['First semester', '2026-09-15', '2027-01-30'],
      ['Second semester', '2027-02-02', '2027-06-30'],
      ['SIWES', '2027-07-01', '2027-08-31'],
    ]);
    expect(plan.windows.action).toBe('COPY');
    const registration = plan.windows.items.find((w) => w.typeKey === 'registration');
    // The same Lagos times, a year on; the archived unit's override isn't copied.
    expect([registration?.opensAt, registration?.closesAt]).toEqual(['2026-09-14T23:00:00.000Z', '2027-01-15T22:59:59.000Z']);
    expect(registration?.period).toEqual({ kind: 'SEMESTER', number: 1, name: 'First semester' });
    expect(registration?.overrides.map((o) => [o.scopeName, o.closesAt, o.reason])).toEqual([['Faculty of Science', '2027-01-17T22:59:59.000Z', 'Late lab allocation']]);
    expect(plan.windows.items.map((w) => w.typeKey)).toEqual(['registration', 'siwes_application']);
    expect(plan.windows.skipped).toEqual([
      { what: 'override:registration:Old Department', code: 'calendar.rollover.scope_inactive' },
      { what: 'window:retired_window', code: 'calendar.window.type_unknown' },
    ]);
  });

  it('keeps a target’s own periods and windows, and schedules a draft', () => {
    const target: CalendarSnapshot = {
      session: { name: '2026/2027', startDay: '2026-10-01', endDay: '2027-09-30', status: 'DRAFT' },
      periods: [sem(1, '2026-10-01', '2027-02-28')],
      windows: [],
    };
    const plan = preparePlan(source, target, '2026/2027', types);
    expect(plan.session).toEqual({ name: '2026/2027', startDay: '2026-10-01', endDay: '2027-09-30', action: 'SCHEDULE' });
    expect(plan.periods).toEqual({ action: 'KEEP', items: [{ kind: 'SEMESTER', number: 1, name: 'First semester', startDay: '2026-10-01', endDay: '2027-02-28' }], skipped: [] });
    // Windows are copied onto the target's own periods; one whose period it doesn't have, or that falls outside its days, isn't.
    expect(plan.windows.action).toBe('COPY');
    expect(plan.windows.items).toEqual([]);
    expect(plan.windows.skipped).toEqual([
      { what: 'window:registration:First semester', code: 'calendar.window.outside_session' },
      { what: 'window:retired_window', code: 'calendar.window.type_unknown' },
      { what: 'window:siwes_application:SIWES', code: 'calendar.rollover.period_missing' },
    ]);
    const withWindows = preparePlan(source, { ...target, session: { ...target.session, status: 'SCHEDULED' }, windows: [{ typeKey: 'score_entry', period: null, opensAt: at('2027-01-01T00:00:00+01:00'), closesAt: at('2027-01-31T23:59:59+01:00'), overrides: [] }] }, '2026/2027', types);
    expect([withWindows.session.action, withWindows.windows.action, withWindows.windows.items.map((w) => w.typeKey)]).toEqual(['KEEP', 'KEEP', ['score_entry']]);
  });

  it('leaves out a period whose type was archived, and a window that needed it', () => {
    const plan = preparePlan(source, null, '2026/2027', { ...types, periodTypes: new Set(['semester']) });
    expect(plan.periods.skipped).toEqual([{ what: 'period:SIWES', code: 'calendar.period.type_unknown' }]);
    expect(plan.windows.skipped.map((s) => s.what)).toContain('window:siwes_application:SIWES');
  });

  it('a 29 February becomes the 28th', () => {
    const leap: CalendarSnapshot = { session: { name: '2027/2028', startDay: '2027-09-01', endDay: '2028-08-31', status: 'ACTIVE' }, periods: [sem(2, '2028-02-01', '2028-02-29')], windows: [] };
    expect(preparePlan(leap, null, '2028/2029', types).periods.items[0]).toMatchObject({ startDay: '2029-02-01', endDay: '2029-02-28' });
  });

  it('with nothing to copy and nothing set, plans the session alone', () => {
    const bare = preparePlan({ ...source, periods: [], windows: [] }, null, '2026/2027', types);
    expect([bare.periods.action, bare.windows.action]).toEqual(['NONE', 'NONE']);
  });

  it('matches a semester by number and a special period by its type and name', () => {
    expect(samePeriod({ kind: 'SEMESTER', number: 1, name: 'First' }, { kind: 'SEMESTER', number: 1, name: 'Harmattan semester' })).toBe(true);
    expect(samePeriod({ kind: 'siwes', number: null, name: 'SIWES' }, { kind: 'siwes', number: null, name: 'SIWES II' })).toBe(false);
  });
});

describe('[0049 Q16 op 2, acceptance 11] the structure report', () => {
  const periods = [{ kind: 'SEMESTER', number: 1, name: 'First semester' }];
  it('lists the programmes without a published curriculum for the cohort, and the window types without their period', () => {
    const r = structureReport(periods, types, {
      programmes: [
        { id: 'p1', name: 'Physics', code: 'PHY' },
        { id: 'p2', name: 'Computer Science', code: 'CSC' },
        { id: 'p3', name: 'Accounting', code: null },
      ],
      covered: new Set(['p1']),
      inReview: 2,
    });
    expect(r).toEqual({
      semesters: 1,
      curricula: { programmes: 3, without: [{ id: 'p3', name: 'Accounting', code: null }, { id: 'p2', name: 'Computer Science', code: 'CSC' }], inReview: 2 },
      windowTypesWithoutPeriod: [{ typeKey: 'siwes_application', name: 'SIWES application', needs: 'siwes' }],
    });
  });

  it('says curricula weren’t checked when Academics is off', () => {
    expect(structureReport([], types, null)).toMatchObject({ semesters: 0, curricula: null });
  });
});

describe('[0049 Q18] what activation does', () => {
  it('completes the active session and starts the target’s first semester; refuses one with no semester', () => {
    const p = [{ kind: 'SEMESTER', number: 2, name: 'Second' }, { kind: 'SEMESTER', number: 1, name: 'First' }];
    expect(activationPlan({ name: '2025/2026' }, { name: '2026/2027', status: 'SCHEDULED' }, p)).toEqual({ completes: '2025/2026', activates: '2026/2027', firstSemester: 'First', problem: null });
    expect(activationPlan(null, { name: '2026/2027', status: 'SCHEDULED' }, [])).toEqual({ completes: null, activates: '2026/2027', firstSemester: null, problem: 'calendar.session.no_semester' });
    expect(activationPlan({ name: '2026/2027' }, { name: '2026/2027', status: 'ACTIVE' }, p).problem).toBe('calendar.session.wrong_state');
  });
});
