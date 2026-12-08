// Spec 0044: what the staff use cases share. Loading a staff member with their current units (their policy context,
// Q22), the account holds (Q5), ending sessions and voiding codes (Q8, Q10), the emails about authority (Q28), and the
// one place an appointment's grant rows are brought in line with its periods (Q13).
import { calendarDay, type TenantTx } from '@univarse/db';
import {
  addDays,
  grantPeriods,
  lagosDayStart,
  lagosToday,
  periodOf,
  reconcileGrants,
  restoreToFor,
  statusAfterLift,
  type HoldReason,
  type LiftReason,
  type StaffProblem,
  type StatusClass,
} from '@univarse/domain';
import { ProblemError } from '../../shared/errors/problem.js';
import type { Outbox } from '../../shared/outbox/outbox.js';
import { hasFreshStepUp, type Actor } from '../identity/actor.js';
import { INSTITUTION, orgUnit, orgUnits, programme, type ResourceContext } from '../identity/policy.js';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const notFound = (code = 'resource.not_found') => new ProblemError(404, code, 'Not found');
export const refuse = (p: StaffProblem, status = 422) => new ProblemError(status, p.code, p.message, p.message);
export const problem = (status: number, code: string, message: string) => new ProblemError(status, code, message, message);

/** Spec 0044 F4: a create's Idempotency-Key, used before: only the person who sent it, sending the same request, is answered with what it made. */
export function requireSameRequest(actor: Actor, madeBy: string | null | undefined, same: boolean): void {
  if (madeBy !== actor.userId || !same) throw problem(409, 'staff.key_reused', 'Idempotency key reused');
}

/**
 * F5: a create, and its answer when the same request was sent twice at once: the second waits for the first, then is refused as
 * its duplicate (the key, the number, the seat, the name), so it looks again for what the key made.
 */
export async function makeOnce<T>(make: () => Promise<T>, made: () => Promise<T | null>): Promise<T> {
  try {
    return await make();
  } catch (err) {
    if (!(err instanceof ProblemError) && (err as { code?: unknown } | null)?.code !== 'P2002') throw err;
    const first = await made();
    if (first === null) throw err;
    return first;
  }
}
/**
 * The people's rows held to the end of this transaction, before their status is read: a status change (it takes the row
 * alone) comes wholly before or after what they're being given, and two things given to one person come in turn. In id
 * order, and before a programme, a seat or an appointment. An id that isn't one holds nothing.
 */
export async function holdStaff(tx: TenantTx, ids: readonly string[]): Promise<void> {
  const wanted = [...new Set(ids.filter((i) => UUID.test(i)).map((i) => i.toLowerCase()))];
  if (wanted.length > 0) await tx.$queryRaw`SELECT 1 FROM staff_profile WHERE id = ANY (${wanted}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
}

/** One office in one place: the institution, a unit or a programme. */
export interface Seat {
  readonly officeId: string;
  readonly unitId: string | null;
  readonly programmeId: string | null;
}

/**
 * The seats held to the end of this transaction, so that who holds each is decided one appointment at a time. There's no
 * row to lock when a seat is empty, hence an advisory lock. In one order, and before any appointment's row.
 */
export async function holdSeats(tx: TenantTx, tenantId: string, seats: readonly Seat[]): Promise<void> {
  const keys = [...new Set(seats.map((s) => [tenantId, s.officeId, s.unitId ?? '', s.programmeId ?? ''].join(':').toLowerCase()))].sort();
  for (const key of keys) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`seat:${key}`}, 0))`;
}

/** A `date` column's value as `YYYY-MM-DD`. */
export const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
export const today = (now: Date): string => lagosToday(now);

/** Q5, Q8, Q9, Q10, Q16: the actions whose step-up is decided by what they change, not by their route. */
export function requireStepUp(actor: Actor, now = new Date()): void {
  if (!hasFreshStepUp(actor, now)) throw new ProblemError(428, 'auth.step_up_required', 'Confirm your identity to continue');
}

/** A unit as the staff use cases read it. */
export interface UnitBrief {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
  readonly path: string;
  readonly parentId: string | null;
  readonly state: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  readonly typeId: string | null;
}
export const UNIT_BRIEF = { id: true, name: true, code: true, path: true, parentId: true, state: true, typeId: true } as const;
export const unitRef = (u: { id: string; name: string; code: string | null }) => ({ id: u.id, name: u.name, code: u.code });

/** Spec 0047 Q26: the programme an appointment is held on, as its policy context and its views read it. */
export const PROGRAMME_BRIEF = { id: true, name: true, code: true, owner: { select: { path: true } } } as const;
export interface ProgrammeBrief {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
  readonly owner: { readonly path: string };
}
export const programmeRef = (p: { id: string; name: string; code: string | null }) => ({ id: p.id, code: p.code, name: p.name });
/** Where an appointment is held: its unit, its programme, or the institution. */
export const placeOf = (a: { readonly unit: { readonly path: string } | null; readonly programme: ProgrammeBrief | null }): ResourceContext =>
  a.unit ? orgUnit(a.unit) : a.programme ? programme(a.programme) : INSTITUTION;

/** Q6: the rows of the units a person is in on `day`: started on or before it, not ended by it. */
export const currentUnitWhere = (day: string) => ({
  startsOn: { lte: calendarDay(day) },
  OR: [{ endsOn: null }, { endsOn: { gt: calendarDay(day) } }],
});

/** Q20: what a viewer sees of the status: a suspension shows as away. */
export const serviceState = (c: StatusClass): 'IN_SERVICE' | 'AWAY' | 'SEPARATED' => (c === 'SUSPENDED' ? 'AWAY' : c);

/** Q22: a staff member's policy context, from the units loaded for them. */
export const staffContext = (units: readonly { readonly path: string }[]): ResourceContext => orgUnits(units);

// ─── Accounts (Q5, Q8, Q10)

/** Q5: places a hold and disables the account; the first unlifted hold records the status to restore. */
export async function placeHold(
  tx: TenantTx,
  tenantId: string,
  userId: string,
  reason: HoldReason,
  effectiveOn: string | null,
  actorId: string | null,
  now: Date,
): Promise<string> {
  const user = await tx.userAccount.findUniqueOrThrow({ where: { id: userId }, select: { status: true } });
  const open = await tx.accountHold.findMany({ where: { userId, liftedAt: null }, orderBy: { placedAt: 'asc' }, select: { reason: true, restoreTo: true } });
  const restoreTo = restoreToFor(open.map((h) => ({ reason: h.reason, restoreTo: h.restoreTo })), user.status);
  const hold = await tx.accountHold.create({
    data: { tenantId, userId, reason, effectiveOn: effectiveOn === null ? null : calendarDay(effectiveOn), placedAt: now, placedById: actorId, restoreTo },
    select: { id: true },
  });
  if (user.status !== 'DISABLED') await tx.userAccount.update({ where: { id: userId }, data: { status: 'DISABLED', version: { increment: 1 } }, select: { id: true } });
  return hold.id;
}

/**
 * Q5: lifts the unlifted hold of `reason`, if any. The account stays DISABLED while another hold remains; the last lift
 * restores what the holds recorded, so a LOCKED account comes back LOCKED with its lock untouched.
 */
export async function liftHold(tx: TenantTx, userId: string, reason: HoldReason, why: LiftReason, actorId: string | null, now: Date): Promise<boolean> {
  const hold = await tx.accountHold.findFirst({ where: { userId, reason, liftedAt: null }, select: { id: true, restoreTo: true } });
  if (!hold) return false;
  await tx.accountHold.update({ where: { id: hold.id }, data: { liftedAt: now, liftedById: actorId, liftReason: why }, select: { id: true } });
  const remaining = await tx.accountHold.findMany({ where: { userId, liftedAt: null }, select: { reason: true, restoreTo: true } });
  const status = statusAfterLift(
    remaining.map((h) => ({ reason: h.reason, restoreTo: h.restoreTo })),
    hold.restoreTo,
  );
  await tx.userAccount.update({ where: { id: userId }, data: { status, version: { increment: 1 } }, select: { id: true } });
  return true;
}

/** Ends every live session of the account, at once. */
export async function endSessions(tx: TenantTx, userId: string, reason: string, now: Date): Promise<number> {
  return (await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now, revokeReason: reason } })).count;
}

/** Q8, Q10: voids every outstanding activation and reset code of the account. */
export async function voidCodes(tx: TenantTx, userId: string, now: Date): Promise<number> {
  return (await tx.oneTimeToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } })).count;
}

/**
 * Q10: whether the account bears authority: a current or future appointment (whatever its office grants), direct
 * grant, or membership.
 */
export async function bearsAuthority(tx: TenantTx, staffId: string, userId: string, now: Date): Promise<boolean> {
  const t = calendarDay(today(now));
  const [appointments, grants, memberships] = await Promise.all([
    tx.appointment.count({ where: { staffId, cancelledAt: null, endedAt: null, OR: [{ endsOn: null }, { endsOn: { gte: t } }] } }),
    tx.roleAssignment.count({ where: { userId, revokedAt: null, OR: [{ validTo: null }, { validTo: { gt: now } }] } }),
    tx.governanceMembership.count({ where: { staffId, endedAt: null, OR: [{ endsOn: null }, { endsOn: { gte: t } }] } }),
  ]);
  return appointments + grants + memberships > 0;
}

// ─── Emails about authority (Q28)

/**
 * Q28: an email to the account's holder, through the outbox in the caller's transaction, if the account was ever
 * activated (it has a password), whatever its status now. A never-activated account isn't emailed (T46).
 */
export async function notifyHolder(
  outbox: Outbox,
  tx: TenantTx,
  tenant: { readonly tenantId: string; readonly shortName: string },
  userId: string,
  subject: string,
  lines: readonly string[],
): Promise<boolean> {
  const u = await tx.userAccount.findUniqueOrThrow({ where: { id: userId }, select: { email: true, passwordHash: true, displayName: true } });
  if (u.passwordHash === null || u.email === null) return false;
  await outbox.enqueueEmail(tx, tenant.tenantId, {
    to: u.email,
    subject: `${tenant.shortName}: ${subject}`,
    text: [`Hello ${u.displayName},`, '', ...lines, '', 'If you think this is a mistake, contact your institution’s Registry.'].join('\n'),
  });
  return true;
}

// ─── An appointment's grants (Q13)

/**
 * Q13: brings one appointment's grant rows in line with what it now grants: the office's role, over the appointment's
 * dates less every running acting cover of it. `effective` is the change's moment; nothing before it (or before now,
 * if it's still to come) is rewritten. Returns how many rows it revoked and added.
 */
export async function syncAppointmentGrants(
  tx: TenantTx,
  tenantId: string,
  appointmentId: string,
  effective: Date,
  actorId: string | null,
  reason: string,
  now: Date,
): Promise<{ revoked: number; added: number }> {
  const a = await tx.appointment.findUniqueOrThrow({
    where: { id: appointmentId },
    select: { id: true, staffId: true, unitId: true, programmeId: true, startsOn: true, endsOn: true, endedAt: true, cancelledAt: true, office: { select: { roleId: true, scope: true, onProgramme: true } }, staff: { select: { userId: true } } },
  });
  const covers = await tx.appointment.findMany({ where: { coversAppointmentId: a.id, cancelledAt: null }, select: { startsOn: true, endsOn: true, endedAt: true } });
  const roleId = a.office.roleId;
  const periods =
    roleId === null || a.cancelledAt !== null
      ? []
      : grantPeriods(
          { startsOn: dayOf(a.startsOn), endsOn: a.endsOn === null ? null : dayOf(a.endsOn), endedAt: a.endedAt },
          covers.map((c) => ({ startsOn: dayOf(c.startsOn), endsOn: c.endsOn === null ? null : dayOf(c.endsOn), endedAt: c.endedAt })),
        );
  const cut = effective < now ? effective : now;
  const rows = await tx.roleAssignment.findMany({ where: { appointmentId: a.id, revokedAt: null }, select: { id: true, roleId: true, validFrom: true, validTo: true } });
  const sameRole = rows.filter((r) => r.roleId === roleId);
  // A row of another role (the office's role changed) still counting at or after the cut is revoked from it.
  const otherRole = rows.filter((r) => r.roleId !== roleId && (r.validTo === null || r.validTo > cut)).map((r) => r.id);
  const plan = reconcileGrants(
    sameRole.map((r) => ({ id: r.id, from: r.validFrom, to: r.validTo })),
    periods,
    cut,
  );
  const revoke = [...otherRole, ...plan.revoke];
  if (revoke.length > 0) {
    await tx.roleAssignment.updateMany({
      where: { id: { in: revoke }, revokedAt: null },
      data: { revokedAt: now, revokedEffectiveAt: cut, revokedById: actorId, revokeReason: reason },
    });
  }
  if (roleId !== null && plan.add.length > 0) {
    // Spec 0047 Q26: a programme office's role is granted on its programme, and nowhere else.
    const scope = a.office.onProgramme
      ? { scopeType: 'PROGRAMME' as const, scopeId: a.programmeId }
      : a.office.scope === 'UNIT'
        ? { scopeType: 'ORG_UNIT' as const, scopeId: a.unitId }
        : { scopeType: 'INSTITUTION' as const, scopeId: null };
    await tx.roleAssignment.createMany({
      data: plan.add.map((p) => ({
        tenantId,
        userId: a.staff.userId,
        roleId,
        ...scope,
        validFrom: p.from,
        validTo: p.to,
        appointmentId: a.id,
        grantedById: actorId,
        reason,
      })),
    });
  }
  return { revoked: revoke.length, added: roleId === null ? 0 : plan.add.length };
}

/** The moment an effective day starts (Africa/Lagos). */
export const startOf = (day: string): Date => lagosDayStart(day);
/** The day before. */
export const dayBefore = (day: string): string => addDays(day, -1);
/** Whether an appointment (as stored) runs on `day`. */
export const runsOn = (a: { startsOn: Date; endsOn: Date | null; endedAt: Date | null; cancelledAt: Date | null }, day: string, now: Date): boolean => {
  if (a.cancelledAt !== null) return false;
  const p = periodOf({ startsOn: dayOf(a.startsOn), endsOn: a.endsOn === null ? null : dayOf(a.endsOn), endedAt: a.endedAt });
  const at = startOf(day) > now ? startOf(day) : now;
  return p.from <= at && (p.to === null || at < p.to);
};
