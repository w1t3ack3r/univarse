// Spec 0044 Q11 to Q16: appointments, acting covers, the grants they make, and direct grants. Pure: dates in, periods and
// problems out. Days are `YYYY-MM-DD` in Africa/Lagos, which is UTC+1 all year (no daylight saving), so a day's first
// moment is fixed; instants are `Date`s.
import { NOT_STAFF_ROLES, type GrantScope, type StatusClass, type UnitKindKey } from './defaults.js';
import { staffProblem, type StaffProblem } from './status.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The first moment of a Lagos day. */
export const lagosDayStart = (day: string): Date => new Date(`${day}T00:00:00+01:00`);

/** `day` moved by `n` days. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** A real calendar day. */
export function isDay(s: string): boolean {
  if (!DAY.test(s)) return false;
  return new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
}

/** A half-open interval of instants, `[from, to)`; `to` null runs on. */
export interface Period {
  readonly from: Date;
  readonly to: Date | null;
}

/** An appointment's dates as the rules read them: `endsOn` inclusive; `endedAt` an end "now" (Q12). */
export interface Dated {
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly endedAt?: Date | null;
}

/** Q13: the instants an appointment (or a cover) runs: from its start's first moment to the moment after its last day. */
export function periodOf(a: Dated): Period {
  const byDay = a.endsOn === null ? null : lagosDayStart(addDays(a.endsOn, 1));
  const ended = a.endedAt ?? null;
  const to = byDay === null ? ended : ended === null ? byDay : ended < byDay ? ended : byDay;
  return { from: lagosDayStart(a.startsOn), to };
}

const before = (a: Date | null, b: Date | null): boolean => (a === null ? false : b === null ? true : a < b);
const maxD = (a: Date, b: Date): Date => (a > b ? a : b);
const minD = (a: Date | null, b: Date | null): Date | null => (a === null ? b : b === null ? a : a < b ? a : b);

/** Whether two periods share an instant. */
export function overlaps(a: Period, b: Period): boolean {
  return before(a.from, b.to) && before(b.from, a.to);
}

/**
 * Q13: the periods an appointment's grant counts: its own period, less every period an acting cover of it runs (only
 * one of them exercises the office on any day). Empty periods are dropped; the rest are in order.
 */
export function grantPeriods(appointment: Dated, covers: readonly Dated[]): Period[] {
  let out: Period[] = [periodOf(appointment)].filter((p) => before(p.from, p.to));
  for (const c of covers.map(periodOf)) {
    out = out.flatMap((p) => {
      if (!overlaps(p, c)) return [p];
      const pieces: Period[] = [];
      if (p.from < c.from) pieces.push({ from: p.from, to: c.from });
      if (c.to !== null && before(c.to, p.to)) pieces.push({ from: maxD(c.to, p.from), to: p.to });
      return pieces;
    });
  }
  return out.sort((x, y) => x.from.getTime() - y.from.getTime());
}

/** The overlap of two periods, or null. */
export function intersect(a: Period, b: Period): Period | null {
  const from = maxD(a.from, b.from);
  const to = minD(a.to, b.to);
  return before(from, to) ? { from, to } : null;
}

// ─── Appointments (Q11, Q12)

export interface OfficeRef {
  readonly scope: 'INSTITUTION' | 'UNIT';
  /** Spec 0047 Q26: held on a programme, not in a unit (its stored scope is UNIT). */
  readonly onProgramme: boolean;
  readonly singleHolder: boolean;
  readonly status: 'ACTIVE' | 'ARCHIVED';
  /** The unit type ids it may be held in (a unit office). */
  readonly unitTypeIds: readonly string[];
}

export interface AppointmentRef extends Dated {
  readonly id: string;
  readonly acting: boolean;
  readonly coversAppointmentId: string | null;
  readonly cancelled: boolean;
}

export interface AppointmentInput extends Dated {
  readonly acting: boolean;
  readonly coversAppointmentId: string | null;
}

/** The furthest ahead an appointment may start (Q12): a year. */
export const MAX_DAYS_AHEAD = 366;

/**
 * Q11, Q12: whether an appointment may be made. `others` are the office's other appointments at the same unit (or
 * programme, or the institution), not cancelled; `covered` is the appointment an acting one covers, with its holder's status class on the
 * acting start (Q12: `AWAY` or `SUSPENDED` only).
 */
export function appointmentProblem(i: {
  readonly office: OfficeRef;
  readonly unit: { readonly typeId: string | null; readonly state: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED' } | null;
  /** Spec 0047 Q26: the programme a programme office is held on. */
  readonly programme: { readonly status: 'PLANNED' | 'ACTIVE' | 'PHASING_OUT' | 'CLOSED' } | null;
  readonly staffClass: StatusClass;
  readonly self: boolean;
  readonly input: AppointmentInput;
  readonly today: string;
  readonly others: readonly AppointmentRef[];
  readonly covered: { readonly appointment: AppointmentRef; readonly holderClassAtStart: StatusClass } | null;
}): StaffProblem | null {
  const { office, unit, input } = i;
  if (i.self) return staffProblem('staff.appointment.self', 'Nobody appoints themselves. Ask another person who can make appointments.');
  if (office.status !== 'ACTIVE') return staffProblem('staff.appointment.office_archived', 'That office is archived.');
  if (i.staffClass === 'SEPARATED') return staffProblem('staff.appointment.separated', 'Someone separated from the institution can’t be appointed.');
  if (!isDay(input.startsOn) || (input.endsOn !== null && !isDay(input.endsOn))) return staffProblem('staff.appointment.date_invalid', 'Give the dates as calendar days.');
  if (input.endsOn !== null && input.endsOn < input.startsOn) return staffProblem('staff.appointment.ends_before_start', 'An appointment can’t end before it starts.');
  if (input.startsOn > addDays(i.today, MAX_DAYS_AHEAD)) return staffProblem('staff.appointment.too_far', 'An appointment starts within a year.');
  if (!office.onProgramme && i.programme !== null) return staffProblem('staff.appointment.no_programme', 'This office isn’t held on a programme.');
  if (office.onProgramme) {
    if (unit !== null) return staffProblem('staff.appointment.programme_not_unit', 'This office is held on a programme, not in a unit.');
    if (i.programme === null) return staffProblem('staff.appointment.programme_required', 'Choose the programme the office is held on.');
    if (i.programme.status === 'CLOSED') return staffProblem('staff.appointment.programme_closed', 'That programme is closed.');
  } else if (office.scope === 'UNIT') {
    if (unit === null) return staffProblem('staff.appointment.unit_required', 'Choose the unit the office is held in.');
    if (unit.state !== 'ACTIVE') return staffProblem('staff.appointment.unit_inactive', 'That unit isn’t active.');
    if (unit.typeId === null || !office.unitTypeIds.includes(unit.typeId)) {
      return staffProblem('staff.appointment.unit_type', 'This office isn’t held in that kind of unit.');
    }
  } else if (unit !== null) {
    return staffProblem('staff.appointment.no_unit', 'This office is held at the institution, not in a unit.');
  }
  const mine = periodOf(input);
  const live = i.others.filter((o) => !o.cancelled && overlaps(periodOf(o), mine));
  if (!input.acting) {
    if (office.singleHolder && live.some((o) => !o.acting)) {
      return staffProblem('staff.appointment.office_held', 'Someone else holds this office for some of those dates.');
    }
    return null;
  }
  if (input.coversAppointmentId !== null) {
    const c = i.covered;
    if (c === null || c.appointment.id !== input.coversAppointmentId || c.appointment.acting || c.appointment.cancelled) {
      return staffProblem('staff.appointment.cover_unknown', 'An acting appointment covers a substantive one in the same office.');
    }
    if (!overlaps(periodOf(c.appointment), periodOf({ startsOn: input.startsOn, endsOn: input.startsOn }))) {
      return staffProblem('staff.appointment.cover_outside', 'The appointment it covers isn’t running on its start.');
    }
    if (c.holderClassAtStart !== 'AWAY' && c.holderClassAtStart !== 'SUSPENDED') {
      return staffProblem('staff.appointment.cover_not_away', 'An acting appointment covers someone away or suspended, or a vacancy.');
    }
    if (live.some((o) => o.acting && o.coversAppointmentId === input.coversAppointmentId)) {
      return staffProblem('staff.appointment.cover_taken', 'Someone already acts for that holder on some of those dates.');
    }
    return null;
  }
  // A vacancy: no substantive holder of a single-holder office, and one acting holder at a time.
  if (office.singleHolder) {
    if (live.some((o) => !o.acting)) return staffProblem('staff.appointment.not_vacant', 'The office isn’t vacant on those dates: cover the holder instead.');
    if (live.some((o) => o.acting && o.coversAppointmentId === null)) {
      return staffProblem('staff.appointment.acting_held', 'Someone already acts in this vacancy on some of those dates.');
    }
  }
  return null;
}

/** Why an acting appointment ends with its reason (Q12, revision 2). */
export type CoverEndReason = 'covered_holder_returned' | 'covered_appointment_ended' | 'vacancy_filled';

/**
 * Q12: the acting appointments a change ends, and the last day each runs. A cover runs until the day before the holder
 * returns, and no further than the appointment it covers; a vacancy's acting holder until the day before a substantive
 * appointment starts. One already ending sooner is left alone.
 */
export function coversToEnd(
  event:
    | { readonly kind: 'holder_returned'; readonly coveredIds: readonly string[]; readonly returnOn: string }
    | { readonly kind: 'appointment_ended'; readonly coveredId: string; readonly lastDay: string; readonly endedAt?: Date | null }
    | { readonly kind: 'vacancy_filled'; readonly startsOn: string },
  acting: readonly AppointmentRef[],
): { readonly id: string; readonly lastDay: string; readonly endedAt: Date | null; readonly reason: CoverEndReason }[] {
  const runsPast = (a: AppointmentRef, lastDay: string, endedAt: Date | null) => before(periodOf({ startsOn: lastDay, endsOn: lastDay, endedAt }).to, periodOf(a).to);
  const out: { id: string; lastDay: string; endedAt: Date | null; reason: CoverEndReason }[] = [];
  for (const a of acting) {
    if (!a.acting || a.cancelled) continue;
    if (event.kind === 'holder_returned' && a.coversAppointmentId !== null && event.coveredIds.includes(a.coversAppointmentId)) {
      const lastDay = addDays(event.returnOn, -1);
      if (runsPast(a, lastDay, null)) out.push({ id: a.id, lastDay, endedAt: null, reason: 'covered_holder_returned' });
    } else if (event.kind === 'appointment_ended' && a.coversAppointmentId === event.coveredId) {
      const endedAt = event.endedAt ?? null;
      if (runsPast(a, event.lastDay, endedAt)) out.push({ id: a.id, lastDay: event.lastDay, endedAt, reason: 'covered_appointment_ended' });
    } else if (event.kind === 'vacancy_filled' && a.coversAppointmentId === null) {
      const lastDay = addDays(event.startsOn, -1);
      if (runsPast(a, lastDay, null)) out.push({ id: a.id, lastDay, endedAt: null, reason: 'vacancy_filled' });
    }
  }
  return out;
}

// ─── Grants (Q14 to Q16)

export interface RoleRef {
  readonly key: string;
  readonly grantableAt: readonly GrantScope[];
  readonly directGrant: boolean;
  readonly unitKinds: readonly UnitKindKey[];
  readonly permissions: readonly string[];
}

/** Q14: whether a role may be granted at a scope at all (the policy and the trigger hold the same rule). */
export const grantableAt = (role: Pick<RoleRef, 'grantableAt'>, scope: GrantScope): boolean => role.grantableAt.includes(scope);

/** Where an office is held: spec 0047 Q26 adds the programme. */
export type HeldAt = 'INSTITUTION' | 'UNIT' | 'PROGRAMME';
const GRANTED_AT: Readonly<Record<HeldAt, { readonly scope: GrantScope; readonly words: string }>> = Object.freeze({
  INSTITUTION: { scope: 'INSTITUTION', words: 'That role can’t be given across the institution.' },
  UNIT: { scope: 'ORG_UNIT', words: 'That role can’t be given on a unit.' },
  PROGRAMME: { scope: 'PROGRAMME', words: 'That role can’t be given on a programme.' },
});

/** Q14, Q15: whether an office held there may grant a role. */
export function officeRoleProblem(heldAt: HeldAt, role: RoleRef): StaffProblem | null {
  if (role.permissions.includes('identity.role.assign')) {
    return staffProblem('staff.office.role_grants_grants', 'No office may give the power to grant roles: give that role directly.');
  }
  if (NOT_STAFF_ROLES.has(role.key)) return staffProblem('staff.grant.not_staff_role', 'That role isn’t given to staff.');
  if (!grantableAt(role, GRANTED_AT[heldAt].scope)) return staffProblem('staff.office.role_scope', GRANTED_AT[heldAt].words);
  return null;
}

/**
 * Q16: whether a role may be granted directly. `unit` is the target for a unit-scoped grant, with whether it's the root
 * and its kind; `personUnitIds` the grantee's current units.
 */
export function directGrantProblem(i: {
  readonly role: RoleRef;
  readonly self: boolean;
  readonly scope: 'INSTITUTION' | 'ORG_UNIT';
  readonly unit: { readonly id: string; readonly isRoot: boolean; readonly kind: UnitKindKey | null } | null;
  readonly personUnitIds: readonly string[];
}): StaffProblem | null {
  const { role } = i;
  if (i.self) return staffProblem('staff.grant.self', 'Nobody grants a role to themselves.');
  if (NOT_STAFF_ROLES.has(role.key)) return staffProblem('staff.grant.not_staff_role', 'That role isn’t given to staff.');
  if (!role.directGrant) return staffProblem('staff.grant.office_only', 'That role comes only with an appointment to an office.');
  if (!grantableAt(role, i.scope)) {
    return staffProblem('staff.grant.scope', i.scope === 'ORG_UNIT' ? 'That role can’t be given on a unit.' : 'That role is given on a unit, not across the institution.');
  }
  if (i.scope === 'ORG_UNIT') {
    const u = i.unit;
    if (u === null) return staffProblem('staff.grant.unit_required', 'Choose the unit.');
    if (u.isRoot) return staffProblem('staff.grant.root', 'A role on the whole institution is given at the institution, not on its root.');
    if (!i.personUnitIds.includes(u.id)) return staffProblem('staff.grant.not_their_unit', 'Give the role on a unit the person works in.');
    if (role.unitKinds.length > 0 && (u.kind === null || !role.unitKinds.includes(u.kind))) {
      return staffProblem('staff.grant.unit_kind', 'That role isn’t given on that kind of unit.');
    }
  } else if (i.unit !== null) {
    return staffProblem('staff.grant.no_unit', 'A grant at the institution names no unit.');
  }
  return null;
}

// ─── Grant rows (Q13)

/** A `role_assignment` row of one appointment, unrevoked. */
export interface GrantRow {
  readonly id: string;
  readonly from: Date;
  readonly to: Date | null;
}

/**
 * Q13: how an appointment's grant rows change when its periods do. `cut` is the change's moment: its effective moment,
 * or now if that is still to come (a revocation never takes effect after it's recorded, so the rollback images, which
 * skip revoked rows, agree with this code on every revoked row). A row that still lies inside one of the new periods is kept; any
 * other row still counting at or after `cut` is revoked with effect from `cut`; what the kept rows don't cover from
 * `cut` on is added. An extension so adds a row from the old end to the new one, and history before `cut` is never
 * rewritten.
 */
export function reconcileGrants(rows: readonly GrantRow[], periods: readonly Period[], cut: Date): { revoke: string[]; add: Period[] } {
  const inside = (r: GrantRow) => periods.some((p) => p.from <= r.from && (p.to === null || (r.to !== null && r.to <= p.to)));
  const kept = rows.filter(inside);
  const revoke = rows.filter((r) => !inside(r) && before(cut, r.to)).map((r) => r.id);
  // A row ending before `cut` and outside the new periods (a back-dated change) is already over; only a revocation
  // from `cut` is recorded for rows reaching past it.
  let add: Period[] = periods.flatMap((p) => {
    const c = intersect(p, { from: cut, to: null });
    return c === null ? [] : [c];
  });
  for (const k of kept) {
    add = add.flatMap((p) => {
      if (!overlaps(p, k)) return [p];
      const pieces: Period[] = [];
      if (p.from < k.from) pieces.push({ from: p.from, to: k.from });
      if (k.to !== null && before(k.to, p.to)) pieces.push({ from: k.to, to: p.to });
      return pieces;
    });
  }
  return { revoke, add: add.sort((x, y) => x.from.getTime() - y.from.getTime()) };
}
