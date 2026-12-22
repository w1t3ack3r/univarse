// Spec 0049 (P2-S6): the academic calendar's rules, pure. Sessions and periods are days; windows open and close at instants,
// judged on the server's clock in `Africa/Lagos` (docs/04 §13, T44). The API decides every rule again with these, and the
// database holds what it can (the one-active rules, no overlap, the days inside their session).
import { isSessionName } from '../catalogue/programme.js';
import { isCalendarDate } from '../org/tree.js';

export interface CalendarProblem {
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number>>;
}
const problem = (code: string, message: string, details?: Record<string, string | number>): CalendarProblem => ({ code, message, ...(details ? { details } : {}) });

// ─── Lagos days and instants (Q7)

/** Lagos is UTC+1 all year (no daylight saving), so a day's edges are exact. */
export const LAGOS_OFFSET = '+01:00';
/** The first instant of a Lagos day. */
export const lagosDayOpens = (day: string): Date => new Date(`${day}T00:00:00${LAGOS_OFFSET}`);
/** Q7: a window given only a closing day closes at 23:59:59 that day, Lagos time (`2026-03-15T23:59:59+01:00`). */
export const lagosDayCloses = (day: string): Date => new Date(`${day}T23:59:59${LAGOS_OFFSET}`);

/** The day a year on (29 February becomes 28 February). */
export function yearOn(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y + 1, m, 0)).getUTCDate();
  return `${String(y + 1)}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
/** An instant a year on, at the same Lagos time of day. */
export function instantYearOn(at: Date): Date {
  const lagos = new Date(at.getTime() + 3_600_000);
  const day = lagos.toISOString().slice(0, 10);
  const time = lagos.toISOString().slice(11, 23);
  return new Date(`${yearOn(day)}T${time}${LAGOS_OFFSET}`);
}

// ─── Sessions (Q3, Q6)

export const SESSION_STATUSES = Object.freeze(['DRAFT', 'SCHEDULED', 'ACTIVE', 'COMPLETED', 'ARCHIVED'] as const);
export type SessionStatus = (typeof SESSION_STATUSES)[number];

/**
 * Q3: the moves a session makes. A draft is scheduled; a scheduled session is activated (and the one active before it
 * completed, Q6); a completed one archived. Nothing goes back: a session's name is fixed once it's scheduled.
 */
const SESSION_MOVES: Readonly<Record<SessionStatus, readonly SessionStatus[]>> = {
  DRAFT: ['SCHEDULED'],
  SCHEDULED: ['ACTIVE'],
  ACTIVE: ['COMPLETED'],
  COMPLETED: ['ARCHIVED'],
  ARCHIVED: [],
};
export const sessionMayMove = (from: SessionStatus, to: SessionStatus): boolean => SESSION_MOVES[from].includes(to);

/** The session after `2025/2026`: `2026/2027`. */
export function nextSessionName(name: string): string {
  const first = Number(name.slice(0, 4)) + 1;
  return `${String(first)}/${String(first + 1)}`;
}

export interface SessionDays {
  readonly name: string;
  readonly startDay: string;
  readonly endDay: string;
}

/**
 * Q3: a name of two years in a row; real days, the end after the start; and days that belong to the name: a session
 * starts in either of its years and ends by the end of the year after its second (a session delayed by a strike runs
 * late; one that starts outside its own years is a mistyped year).
 */
export function sessionDaysProblem(s: SessionDays): CalendarProblem | null {
  if (!isSessionName(s.name)) return problem('calendar.session.name_invalid', 'Write a session as two years in a row, such as 2025/2026.');
  if (!isCalendarDate(s.startDay) || !isCalendarDate(s.endDay) || s.endDay <= s.startDay) {
    return problem('calendar.session.dates_invalid', 'Give the session a start day and a later end day.');
  }
  const first = Number(s.name.slice(0, 4));
  const startYear = Number(s.startDay.slice(0, 4));
  if (startYear < first || startYear > first + 1 || Number(s.endDay.slice(0, 4)) > first + 2) {
    return problem('calendar.session.dates_outside_name', `A ${s.name} session starts in ${String(first)} or ${String(first + 1)}.`);
  }
  return null;
}

/** Whether two spans of days share a day (both ends included). */
export const daysOverlap = (a: { startDay: string; endDay: string }, b: { startDay: string; endDay: string }): boolean => a.startDay <= b.endDay && b.startDay <= a.endDay;

/** Q3: sessions don't overlap. `others` are the institution's other sessions. */
export function sessionOverlapProblem(s: SessionDays, others: readonly SessionDays[]): CalendarProblem | null {
  const clash = others.find((o) => o.name !== s.name && daysOverlap(s, o));
  return clash ? problem('calendar.session.overlaps', `It overlaps the ${clash.name} session.`, { session: clash.name }) : null;
}

// ─── Periods (Q4)

export interface PeriodDays {
  readonly id?: string;
  /** `SEMESTER`, or a special period type's key (`siwes`, `teaching_practice`…). */
  readonly kind: string;
  /** A semester's number, 1 to 3; null for a special period. */
  readonly number: number | null;
  readonly name: string;
  readonly startDay: string;
  readonly endDay: string;
}
export const MAX_SEMESTERS = 3;

/**
 * Q4: real days inside the session; a semester numbered 1 to 3, once in its session, and not overlapping another
 * semester; a special period may overlap anything. `siblings` are the session's other periods.
 */
export function periodProblem(p: PeriodDays, session: SessionDays, siblings: readonly PeriodDays[]): CalendarProblem | null {
  const name = p.name.trim();
  if (name.length < 1 || name.length > 60) return problem('calendar.period.name_invalid', 'A period’s name is 1 to 60 characters.');
  if (!isCalendarDate(p.startDay) || !isCalendarDate(p.endDay) || p.endDay < p.startDay) {
    return problem('calendar.period.dates_invalid', 'Give the period a start day and an end day on or after it.');
  }
  if (p.startDay < session.startDay || p.endDay > session.endDay) {
    return problem('calendar.period.outside_session', `A period falls inside its session (${session.startDay} to ${session.endDay}).`);
  }
  const others = siblings.filter((x) => x.id === undefined || x.id !== p.id);
  if (p.kind === 'SEMESTER') {
    if (p.number === null || !Number.isInteger(p.number) || p.number < 1 || p.number > MAX_SEMESTERS) {
      return problem('calendar.period.number_invalid', `A semester is numbered 1 to ${String(MAX_SEMESTERS)}.`);
    }
    if (others.some((x) => x.kind === 'SEMESTER' && x.number === p.number)) {
      return problem('calendar.period.number_taken', `The session already has semester ${String(p.number)}.`, { number: p.number });
    }
    const clash = others.find((x) => x.kind === 'SEMESTER' && daysOverlap(p, x));
    if (clash) return problem('calendar.period.overlaps', `It overlaps ${clash.name}.`);
  } else if (p.number !== null) {
    return problem('calendar.period.number_invalid', 'Only a semester has a number.');
  }
  return null;
}

/** Q6: the semester activated with its session: the lowest numbered. */
export function firstSemester<T extends Pick<PeriodDays, 'kind' | 'number'>>(periods: readonly T[]): T | null {
  return [...periods].filter((p) => p.kind === 'SEMESTER').sort((a, b) => (a.number ?? 0) - (b.number ?? 0))[0] ?? null;
}

/** Q6: the semester started after `current`: the next numbered in the session, or none. */
export function nextSemester<T extends Pick<PeriodDays, 'kind' | 'number'>>(periods: readonly T[], current: Pick<PeriodDays, 'number'>): T | null {
  return [...periods].filter((p) => p.kind === 'SEMESTER' && (p.number ?? 0) > (current.number ?? 0)).sort((a, b) => (a.number ?? 0) - (b.number ?? 0))[0] ?? null;
}

// ─── Windows (Q9, Q10, Q14)

export const WINDOW_STATES = Object.freeze(['UPCOMING', 'OPEN', 'CLOSED'] as const);
export type WindowState = (typeof WINDOW_STATES)[number];

export interface WindowTimes {
  readonly opensAt: Date;
  readonly closesAt: Date;
}

/** Q9, Q14: a window's state from the server's clock: open from its opening instant to its closing instant, both included. */
export function windowState(w: WindowTimes, now: Date): WindowState {
  if (now.getTime() < w.opensAt.getTime()) return 'UPCOMING';
  return now.getTime() <= w.closesAt.getTime() ? 'OPEN' : 'CLOSED';
}

/** Q9: it opens before it closes, and both fall inside its session's days, Lagos time. */
export function windowTimesProblem(w: WindowTimes, session: Pick<SessionDays, 'startDay' | 'endDay'>): CalendarProblem | null {
  if (Number.isNaN(w.opensAt.getTime()) || Number.isNaN(w.closesAt.getTime()) || w.opensAt.getTime() >= w.closesAt.getTime()) {
    return problem('calendar.window.times_invalid', 'A window opens before it closes.');
  }
  if (w.opensAt.getTime() < lagosDayOpens(session.startDay).getTime() || w.closesAt.getTime() > lagosDayCloses(session.endDay).getTime()) {
    return problem('calendar.window.outside_session', `A window falls inside its session (${session.startDay} to ${session.endDay}).`);
  }
  return null;
}

/** Q8, Q9: a window type that needs a special period (SIWES application needs a SIWES period) is given one of that kind. */
export function windowPeriodProblem(type: { readonly needsPeriod: string | null }, period: Pick<PeriodDays, 'kind'> | null): CalendarProblem | null {
  if (type.needsPeriod === null) return null;
  return period?.kind === type.needsPeriod ? null : problem('calendar.window.needs_period', 'This kind of window needs its own period: choose one of that kind.', { period: type.needsPeriod });
}

/**
 * Q10, Q11, T44: a change needs step-up and a reason once students may have acted on it: from the moment the window (or,
 * for an override, the window or the override) opened, closed ones included. Before that it's still being planned.
 */
export const changeIsConsequential = (opensAt: Date, now: Date): boolean => now.getTime() >= opensAt.getTime();

// ─── Which window applies (Q12, Q13)

export type OverrideScope = { readonly kind: 'PROGRAMME'; readonly programmeId: string } | { readonly kind: 'UNIT'; readonly unitId: string };

export interface OverrideTimes extends WindowTimes {
  readonly id: string;
  readonly scope: OverrideScope;
}

/** Where a programme sits: its id, and the units from the institution down to its owner (the owner last). */
export interface ProgrammePlace {
  readonly programmeId: string;
  readonly unitPath: readonly string[];
}

export interface Applied extends WindowTimes {
  /** What decided: the programme's own override, a unit's (with how many steps above the owner), or the window itself. */
  readonly decidedBy: { readonly kind: 'PROGRAMME'; readonly overrideId: string } | { readonly kind: 'UNIT'; readonly overrideId: string; readonly unitId: string; readonly stepsAboveOwner: number } | { readonly kind: 'WINDOW' };
  /** The window's other overrides, and why each didn't decide. */
  readonly passedOver: readonly { readonly overrideId: string; readonly why: 'PROGRAMME_DECIDED' | 'NEARER_UNIT' | 'NOT_ABOVE_PROGRAMME' | 'ANOTHER_PROGRAMME' }[];
}

/**
 * Q12: the programme's own override; otherwise the nearest unit's above the programme's owner (its department, then its
 * school or faculty, up the tree); otherwise the window. `overrides` are this window's only (an override changes its own
 * window, Q11).
 */
export function whichWindowApplies(window: WindowTimes, overrides: readonly OverrideTimes[], place: ProgrammePlace): Applied {
  const own = overrides.find((o) => o.scope.kind === 'PROGRAMME' && o.scope.programmeId === place.programmeId);
  const depth = (o: OverrideTimes): number => (o.scope.kind === 'UNIT' ? place.unitPath.lastIndexOf(o.scope.unitId) : -1);
  const onPath = overrides.filter((o) => o.scope.kind === 'UNIT' && depth(o) >= 0).sort((a, b) => depth(b) - depth(a));
  const nearest = own ? null : (onPath[0] ?? null);
  const decided = own ?? nearest;
  const passedOver = overrides
    .filter((o) => o !== decided)
    .map((o) => ({
      overrideId: o.id,
      why:
        o.scope.kind === 'PROGRAMME'
          ? ('ANOTHER_PROGRAMME' as const)
          : depth(o) < 0
            ? ('NOT_ABOVE_PROGRAMME' as const)
            : own
              ? ('PROGRAMME_DECIDED' as const)
              : ('NEARER_UNIT' as const),
    }));
  if (own) return { opensAt: own.opensAt, closesAt: own.closesAt, decidedBy: { kind: 'PROGRAMME', overrideId: own.id }, passedOver };
  if (nearest && nearest.scope.kind === 'UNIT') {
    return {
      opensAt: nearest.opensAt,
      closesAt: nearest.closesAt,
      decidedBy: { kind: 'UNIT', overrideId: nearest.id, unitId: nearest.scope.unitId, stepsAboveOwner: place.unitPath.length - 1 - depth(nearest) },
      passedOver,
    };
  }
  return { opensAt: window.opensAt, closesAt: window.closesAt, decidedBy: { kind: 'WINDOW' }, passedOver };
}

/** Q14: whether the window is open for the programme now, by the server's clock. Every later product asks this. */
export const isWindowOpen = (window: WindowTimes, overrides: readonly OverrideTimes[], place: ProgrammePlace, now: Date): boolean =>
  windowState(whichWindowApplies(window, overrides, place), now) === 'OPEN';

// ─── The institution's own types (Q8)

export interface CalendarTypes {
  readonly periodTypes: readonly { readonly key: string; readonly name: string }[];
  readonly windowTypes: readonly { readonly key: string; readonly name: string; readonly needsPeriod: string | null }[];
}

/** Q8: the period and window types an institution is given from its profile (spec 0041). */
export function calendarProjection(profile: {
  readonly periodTypes: readonly { readonly key: string; readonly name: string }[];
  readonly windowTypes: readonly { readonly key: string; readonly name: string; readonly needsPeriod?: string }[];
}): CalendarTypes {
  return {
    periodTypes: profile.periodTypes.map((t) => ({ key: t.key, name: t.name })),
    windowTypes: profile.windowTypes.map((t) => ({ key: t.key, name: t.name, needsPeriod: t.needsPeriod ?? null })),
  };
}

/** The period type every institution has: a semester (Q4). Anything else is a special period. */
export const SEMESTER_TYPE = 'semester';
