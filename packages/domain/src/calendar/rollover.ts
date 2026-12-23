// Spec 0049 Q15–Q19 (P2-S6 PR B): the session rollover's rules, pure. A run moves the institution from its active session
// (the source) to the next (the target) through registered operations, in order. Phase 2's: prepare the target (a year on
// from the source, never overwriting what it has), check the academic structure (a report, never a change), and activate.
// The dry run is these functions' answer, kept with the run; the operations write what it planned, checked again.
import {
  firstSemester,
  instantYearOn,
  nextSessionName,
  periodProblem,
  sessionDaysProblem,
  windowPeriodProblem,
  windowTimesProblem,
  yearOn,
  type CalendarProblem,
  type PeriodDays,
  type SessionDays,
  type SessionStatus,
} from './calendar.js';

const problem = (code: string, message: string): CalendarProblem => ({ code, message });

// ─── A run's lifecycle (Q15, Q18)

export const ROLLOVER_STATUSES = Object.freeze(['DRY_RUN', 'CONFIRMED', 'RUNNING', 'AWAITING_ACTIVATION', 'DONE', 'PARTIAL', 'FAILED', 'CANCELLED'] as const);
export type RolloverStatus = (typeof ROLLOVER_STATUSES)[number];

/** T50: the runs that hold the institution's rollover. One at a time per institution; a dry run holds nothing. */
export const ROLLOVER_OPEN: readonly RolloverStatus[] = Object.freeze(['CONFIRMED', 'RUNNING', 'AWAITING_ACTIVATION', 'PARTIAL']);

/**
 * Q15, Q18, Q19: the moves a run makes. Confirmed, it runs; it pauses before activation, which runs again once that's
 * confirmed; an operation that fails leaves it partial, and confirming it again resumes it. Done, failed and cancelled are
 * final; a running run isn't cancelled (an operation is under way).
 */
const ROLLOVER_MOVES: Readonly<Record<RolloverStatus, readonly RolloverStatus[]>> = {
  DRY_RUN: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['RUNNING', 'CANCELLED'],
  RUNNING: ['AWAITING_ACTIVATION', 'DONE', 'PARTIAL', 'FAILED'],
  AWAITING_ACTIVATION: ['RUNNING', 'CANCELLED'],
  PARTIAL: ['CONFIRMED', 'CANCELLED'],
  DONE: [],
  FAILED: [],
  CANCELLED: [],
};
export const rolloverMayMove = (from: RolloverStatus, to: RolloverStatus): boolean => ROLLOVER_MOVES[from].includes(to);

// ─── The target (Q16)

/**
 * Q16: the session a run moves to. With an active session (the source), a target that doesn't exist yet is the session
 * after it (its days a year on); one that exists is a draft or a scheduled session after the source. Without an active
 * session there's nothing to copy, so the target is set up by hand first and the run checks and activates it.
 */
export function rolloverTargetProblem(source: { readonly name: string } | null, target: { readonly name: string; readonly status: SessionStatus } | null, targetName: string): CalendarProblem | null {
  if (target) {
    if (target.status !== 'DRAFT' && target.status !== 'SCHEDULED') return problem('calendar.rollover.target_invalid', `${target.name} has already started, so the rollover can’t move to it.`);
    if (source && target.name <= source.name) return problem('calendar.rollover.target_invalid', `The rollover moves to a session after ${source.name}.`);
    return null;
  }
  if (!source) return problem('calendar.rollover.no_source', 'There’s no active session to copy from: set up the new session, its semesters and windows first, then run the rollover to check and activate it.');
  const next = nextSessionName(source.name);
  if (targetName !== next) return problem('calendar.rollover.target_not_next', `A new session copied from ${source.name} is ${next}.`);
  return null;
}

// ─── The plan (Q16, Q17)

/** A period, by what makes it the same period a year on: a semester's number, a special period's type and name. */
export interface PeriodKey {
  readonly kind: string;
  readonly number: number | null;
  readonly name: string;
}
export const samePeriod = (a: PeriodKey, b: PeriodKey): boolean => a.kind === b.kind && (a.kind === 'SEMESTER' ? a.number === b.number : a.name.trim() === b.name.trim());

export interface SnapshotOverride {
  readonly unitId: string | null;
  readonly programmeId: string | null;
  /** The unit's or programme's name, for the report. */
  readonly scopeName: string;
  /** False for an archived unit (A8) or a closed programme: it isn't copied. */
  readonly scopeActive: boolean;
  readonly opensAt: Date;
  readonly closesAt: Date;
  readonly reason: string;
}
export interface SnapshotWindow {
  readonly typeKey: string;
  readonly period: PeriodKey | null;
  readonly opensAt: Date;
  readonly closesAt: Date;
  readonly overrides: readonly SnapshotOverride[];
}
/** A session's calendar, as the rollover reads it. */
export interface CalendarSnapshot {
  readonly session: SessionDays & { readonly status: SessionStatus };
  readonly periods: readonly PeriodDays[];
  readonly windows: readonly SnapshotWindow[];
}
export interface InstitutionTypes {
  /** The active period types' keys (`semester` included). */
  readonly periodTypes: ReadonlySet<string>;
  /** The active window types, by key. */
  readonly windowTypes: ReadonlyMap<string, { readonly name: string; readonly needsPeriod: string | null }>;
}

export interface PlannedPeriod extends PeriodKey {
  readonly startDay: string;
  readonly endDay: string;
}
export interface PlannedOverride {
  readonly unitId: string | null;
  readonly programmeId: string | null;
  readonly scopeName: string;
  readonly opensAt: string;
  readonly closesAt: string;
  readonly reason: string;
}
export interface PlannedWindow {
  readonly typeKey: string;
  readonly period: PeriodKey | null;
  readonly opensAt: string;
  readonly closesAt: string;
  readonly overrides: readonly PlannedOverride[];
}
/** What wasn't copied, and why (a problem code): the Registrar adds it by hand. */
export interface Skipped {
  readonly what: string;
  readonly code: string;
}
export interface PreparePlan {
  /** CREATE: a new session (scheduled); SCHEDULE: a draft that exists is scheduled; KEEP: a scheduled one, as it is. */
  readonly session: { readonly name: string; readonly startDay: string; readonly endDay: string; readonly action: 'CREATE' | 'SCHEDULE' | 'KEEP' };
  /** COPY: the source's, a year on; KEEP: the target has its own, and they stay; NONE: neither has any. */
  readonly periods: { readonly action: 'COPY' | 'KEEP' | 'NONE'; readonly items: readonly PlannedPeriod[]; readonly skipped: readonly Skipped[] };
  readonly windows: { readonly action: 'COPY' | 'KEEP' | 'NONE'; readonly items: readonly PlannedWindow[]; readonly skipped: readonly Skipped[] };
}

const periodLabel = (p: PeriodKey): string => p.name.trim();
const iso = (d: Date): string => d.toISOString();

/**
 * Q16 operation 1, Q17: what preparing the target does. A target that doesn't exist is created a year after the source;
 * a draft is scheduled. Its periods are the source's a year on only if it has none; its windows and their overrides
 * likewise. Nothing that exists is overwritten. Each copy is checked as if the Registrar had entered it; one that fails
 * (a period type archived since, an archived unit, a day that no longer fits) is left out and listed.
 */
export function preparePlan(source: CalendarSnapshot | null, target: CalendarSnapshot | null, targetName: string, types: InstitutionTypes): PreparePlan {
  const session: PreparePlan['session'] = target
    ? { name: target.session.name, startDay: target.session.startDay, endDay: target.session.endDay, action: target.session.status === 'DRAFT' ? 'SCHEDULE' : 'KEEP' }
    : { name: targetName, startDay: yearOn(source?.session.startDay ?? ''), endDay: yearOn(source?.session.endDay ?? ''), action: 'CREATE' };
  const days: SessionDays = { name: session.name, startDay: session.startDay, endDay: session.endDay };

  const periodSkips: Skipped[] = [];
  let periodAction: PreparePlan['periods']['action'];
  const periods: PlannedPeriod[] = [];
  if (target && target.periods.length > 0) {
    periodAction = 'KEEP';
    for (const p of target.periods) periods.push({ kind: p.kind, number: p.number, name: p.name, startDay: p.startDay, endDay: p.endDay });
  } else if (source && source.periods.length > 0) {
    periodAction = 'COPY';
    for (const p of [...source.periods].sort((a, b) => a.startDay.localeCompare(b.startDay) || a.name.localeCompare(b.name))) {
      const copy: PeriodDays = { kind: p.kind, number: p.number, name: p.name.trim(), startDay: yearOn(p.startDay), endDay: yearOn(p.endDay) };
      const type = p.kind === 'SEMESTER' ? 'semester' : p.kind;
      const issue = types.periodTypes.has(type) ? periodProblem(copy, days, periods) : problem('calendar.period.type_unknown', 'An archived period type.');
      if (issue) periodSkips.push({ what: `period:${periodLabel(p)}`, code: issue.code });
      else periods.push({ ...copy });
    }
  } else periodAction = 'NONE';

  const windowSkips: Skipped[] = [];
  let windowAction: PreparePlan['windows']['action'];
  const windows: PlannedWindow[] = [];
  if (target && target.windows.length > 0) {
    windowAction = 'KEEP';
    for (const w of target.windows) windows.push({ typeKey: w.typeKey, period: w.period, opensAt: iso(w.opensAt), closesAt: iso(w.closesAt), overrides: w.overrides.map((o) => plannedOverride(o, o.opensAt, o.closesAt)) });
  } else if (source && source.windows.length > 0) {
    windowAction = 'COPY';
    const ordered = [...source.windows].sort((a, b) => a.opensAt.getTime() - b.opensAt.getTime() || a.typeKey.localeCompare(b.typeKey));
    for (const w of ordered) {
      const what = `window:${w.typeKey}${w.period ? `:${periodLabel(w.period)}` : ''}`;
      const type = types.windowTypes.get(w.typeKey);
      if (!type) {
        windowSkips.push({ what, code: 'calendar.window.type_unknown' });
        continue;
      }
      const period = w.period ? (periods.find((p) => samePeriod(p, w.period as PeriodKey)) ?? null) : null;
      if (w.period && !period) {
        windowSkips.push({ what, code: 'calendar.rollover.period_missing' });
        continue;
      }
      const times = { opensAt: instantYearOn(w.opensAt), closesAt: instantYearOn(w.closesAt) };
      const issue = windowPeriodProblem(type, period) ?? windowTimesProblem(times, days);
      if (issue) {
        windowSkips.push({ what, code: issue.code });
        continue;
      }
      const overrides: PlannedOverride[] = [];
      for (const o of w.overrides) {
        const at = { opensAt: instantYearOn(o.opensAt), closesAt: instantYearOn(o.closesAt) };
        const bad = o.scopeActive ? windowTimesProblem(at, days) : problem('calendar.rollover.scope_inactive', 'An archived unit or a closed programme.');
        if (bad) windowSkips.push({ what: `override:${w.typeKey}:${o.scopeName}`, code: bad.code });
        else overrides.push(plannedOverride(o, at.opensAt, at.closesAt));
      }
      windows.push({ typeKey: w.typeKey, period: period ? { kind: period.kind, number: period.number, name: period.name } : null, opensAt: iso(times.opensAt), closesAt: iso(times.closesAt), overrides });
    }
  } else windowAction = 'NONE';

  return { session, periods: { action: periodAction, items: periods, skipped: periodSkips }, windows: { action: windowAction, items: windows, skipped: windowSkips } };
}

function plannedOverride(o: SnapshotOverride, opensAt: Date, closesAt: Date): PlannedOverride {
  return { unitId: o.unitId, programmeId: o.programmeId, scopeName: o.scopeName, opensAt: iso(opensAt), closesAt: iso(closesAt), reason: o.reason };
}

/** Q16: the new session's days are its name's (A1); a year on from a valid session always are, but the check stays. */
export const preparedSessionProblem = (plan: PreparePlan): CalendarProblem | null =>
  plan.session.action === 'CREATE' ? sessionDaysProblem({ name: plan.session.name, startDay: plan.session.startDay, endDay: plan.session.endDay }) : null;

// ─── The structure report (Q16 operation 2)

export interface ProgrammeRef {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
}
export interface StructureReport {
  /** The target's semesters: activation needs at least one. */
  readonly semesters: number;
  /** Null when Academics is off for the institution: curricula weren't checked (ADR-020). */
  readonly curricula: { readonly programmes: number; readonly without: readonly ProgrammeRef[]; readonly inReview: number } | null;
  /** Window types that need a special period the target doesn't have: none of that kind can be set this session. */
  readonly windowTypesWithoutPeriod: readonly { readonly typeKey: string; readonly name: string; readonly needs: string }[];
}

/**
 * Q16 operation 2: a report, never a change. The target's semesters; every active programme with a published curriculum
 * for the cohort the target admits (its own name), or the list of those without; the curricula in review; the window
 * types whose period the target lacks. It warns: only activation's own rule (a semester) stops anything.
 */
export function structureReport(
  periods: readonly PeriodKey[],
  types: InstitutionTypes,
  curricula: { readonly programmes: readonly ProgrammeRef[]; readonly covered: ReadonlySet<string>; readonly inReview: number } | null,
): StructureReport {
  const kinds = new Set(periods.map((p) => p.kind));
  return {
    semesters: periods.filter((p) => p.kind === 'SEMESTER').length,
    curricula: curricula
      ? { programmes: curricula.programmes.length, without: [...curricula.programmes].filter((p) => !curricula.covered.has(p.id)).sort((a, b) => a.name.localeCompare(b.name)), inReview: curricula.inReview }
      : null,
    windowTypesWithoutPeriod: [...types.windowTypes]
      .filter(([, t]) => t.needsPeriod !== null && !kinds.has(t.needsPeriod))
      .map(([typeKey, t]) => ({ typeKey, name: t.name, needs: t.needsPeriod as string }))
      .sort((a, b) => a.typeKey.localeCompare(b.typeKey)),
  };
}

// ─── Activation (Q16 operation 3, Q18)

export interface ActivationPlan {
  /** The session completed: the active one now, if any. */
  readonly completes: string | null;
  readonly activates: string;
  /** The semester started with it: its lowest numbered. */
  readonly firstSemester: string | null;
  /** Why it can't be activated now, or null. */
  readonly problem: string | null;
}

/** Q6, Q18: what activating the target does now: the fresh dry run shown before the activation is confirmed. */
export function activationPlan(active: { readonly name: string } | null, target: { readonly name: string; readonly status: SessionStatus }, periods: readonly PeriodKey[]): ActivationPlan {
  const first = firstSemester(periods);
  const why = target.status !== 'SCHEDULED' ? 'calendar.session.wrong_state' : first === null ? 'calendar.session.no_semester' : null;
  return { completes: active && active.name !== target.name ? active.name : null, activates: target.name, firstSemester: first?.name ?? null, problem: why };
}
