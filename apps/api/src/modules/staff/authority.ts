// Spec 0044 Q12, Q13, Q16, Q17: the changes to authority, inside a transaction the caller holds. Every route and every
// status change that touches an appointment, a direct grant or a membership comes through here, so the grant rows,
// the appointment's changes, the audit and the emails are always written together.
import { Injectable } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import { addDays, coversToEnd, type AppointmentRef, type CoverEndReason } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { Outbox } from '../../shared/outbox/outbox.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { dayBefore, dayOf, notifyHolder, startOf, syncAppointmentGrants } from './staff-support.js';

export interface Ctx {
  readonly tenant: { readonly tenantId: string; readonly shortName: string };
  /** The person acting; null for a rule acting on its own (none yet in S3). */
  readonly actorId: string | null;
  readonly meta: SessionMeta | undefined;
  readonly now: Date;
}

const APPOINTMENT_SELECT = {
  id: true,
  officeId: true,
  staffId: true,
  unitId: true,
  programmeId: true,
  startsOn: true,
  endsOn: true,
  endedAt: true,
  acting: true,
  coversAppointmentId: true,
  cancelledAt: true,
  office: { select: { name: true } },
  staff: { select: { userId: true } },
} as const;

type Row = { id: string; startsOn: Date; endsOn: Date | null; endedAt: Date | null; acting: boolean; coversAppointmentId: string | null; cancelledAt: Date | null };
export const asRef = (a: Row): AppointmentRef => ({
  id: a.id,
  startsOn: dayOf(a.startsOn),
  endsOn: a.endsOn === null ? null : dayOf(a.endsOn),
  endedAt: a.endedAt,
  acting: a.acting,
  coversAppointmentId: a.coversAppointmentId,
  cancelled: a.cancelledAt !== null,
});

@Injectable()
export class StaffAuthority {
  constructor(
    private readonly audit: AuditWriter,
    private readonly outbox: Outbox,
  ) {}

  /**
   * Q12: an appointment ends: on `lastDay`, or "now" (`endedAt`), with `reason` (a person's, or a rule's code). An end
   * before its start is a cancellation. The covers of it end with it, and every grant row follows.
   */
  async end(tx: TenantTx, c: Ctx, id: string, end: { lastDay: string; endedAt: Date | null }, reason: string, why = 'appointment_ended'): Promise<void> {
    const a = await tx.appointment.findUniqueOrThrow({ where: { id }, select: APPOINTMENT_SELECT });
    if (a.cancelledAt !== null) return;
    if (end.endedAt === null && end.lastDay < dayOf(a.startsOn)) {
      await this.cancel(tx, c, id, reason, why);
      return;
    }
    await tx.appointment.update({
      where: { id },
      data: end.endedAt === null ? { endsOn: calendarDay(end.lastDay), version: { increment: 1 } } : { endedAt: end.endedAt, version: { increment: 1 } },
      select: { id: true },
    });
    await tx.appointmentChange.create({
      data: { tenantId: c.tenant.tenantId, appointmentId: id, kind: 'ENDED', endsOn: end.endedAt === null ? calendarDay(end.lastDay) : a.endsOn, endedAt: end.endedAt, actorId: c.actorId, reason },
    });
    const effective = end.endedAt ?? startOf(addDays(end.lastDay, 1));
    await syncAppointmentGrants(tx, c.tenant.tenantId, id, effective, c.actorId, why, c.now);
    await this.auditAppointment(tx, c, 'appointment.ended', id, { lastDay: end.endedAt === null ? end.lastDay : null, now: end.endedAt !== null }, reason);
    await notifyHolder(this.outbox, tx, c.tenant, a.staff.userId, `your appointment as ${a.office.name} ends`, [
      end.endedAt === null ? `Your appointment as ${a.office.name} ends after ${end.lastDay}.` : `Your appointment as ${a.office.name} has ended.`,
    ]);
    await this.endCovers(tx, c, { kind: 'appointment_ended', coveredId: id, lastDay: end.endedAt === null ? end.lastDay : dayOf(end.endedAt), endedAt: end.endedAt });
  }

  /** Q12: a cancellation (a mistake): the appointment grants nothing from now, and its covers end now. */
  async cancel(tx: TenantTx, c: Ctx, id: string, reason: string, why = 'appointment_cancelled'): Promise<void> {
    const a = await tx.appointment.findUniqueOrThrow({ where: { id }, select: APPOINTMENT_SELECT });
    if (a.cancelledAt !== null) return;
    await tx.appointment.update({ where: { id }, data: { cancelledAt: c.now, version: { increment: 1 } }, select: { id: true } });
    await tx.appointmentChange.create({ data: { tenantId: c.tenant.tenantId, appointmentId: id, kind: 'CANCELLED', actorId: c.actorId, reason } });
    await syncAppointmentGrants(tx, c.tenant.tenantId, id, c.now, c.actorId, why, c.now);
    await this.auditAppointment(tx, c, 'appointment.cancelled', id, {}, reason);
    await notifyHolder(this.outbox, tx, c.tenant, a.staff.userId, `your appointment as ${a.office.name} is cancelled`, [`Your appointment as ${a.office.name} has been cancelled.`]);
    await this.endCovers(tx, c, { kind: 'appointment_ended', coveredId: id, lastDay: dayOf(c.now), endedAt: c.now });
  }

  /**
   * Q12: the acting appointments an event ends (a holder's return, a covered appointment's end, a vacancy filled), each
   * with its change, its grants, and the covered appointment's grants given back.
   */
  async endCovers(
    tx: TenantTx,
    c: Ctx,
    event:
      | { readonly kind: 'holder_returned'; readonly coveredIds: readonly string[]; readonly returnOn: string }
      | { readonly kind: 'appointment_ended'; readonly coveredId: string; readonly lastDay: string; readonly endedAt?: Date | null }
      | { readonly kind: 'vacancy_filled'; readonly officeId: string; readonly unitId: string | null; readonly programmeId: string | null; readonly startsOn: string },
  ): Promise<number> {
    const where =
      event.kind === 'holder_returned'
        ? { coversAppointmentId: { in: [...event.coveredIds] } }
        : event.kind === 'appointment_ended'
          ? { coversAppointmentId: event.coveredId }
          : { officeId: event.officeId, unitId: event.unitId, programmeId: event.programmeId, coversAppointmentId: null };
    const acting = await tx.appointment.findMany({ where: { ...where, acting: true, cancelledAt: null }, select: APPOINTMENT_SELECT });
    const domainEvent = event.kind === 'vacancy_filled' ? { kind: event.kind, startsOn: event.startsOn } : event;
    const ends = coversToEnd(domainEvent, acting.map(asRef));
    for (const e of ends) {
      const a = acting.find((x) => x.id === e.id);
      if (!a) continue;
      await this.endActing(tx, c, a, e);
    }
    return ends.length;
  }

  private async endActing(
    tx: TenantTx,
    c: Ctx,
    a: { id: string; startsOn: Date; coversAppointmentId: string | null; office: { name: string }; staff: { userId: string } },
    e: { lastDay: string; endedAt: Date | null; reason: CoverEndReason },
  ): Promise<void> {
    if (e.endedAt === null && e.lastDay < dayOf(a.startsOn)) {
      await tx.appointment.update({ where: { id: a.id }, data: { cancelledAt: c.now, version: { increment: 1 } }, select: { id: true } });
      await tx.appointmentChange.create({ data: { tenantId: c.tenant.tenantId, appointmentId: a.id, kind: 'CANCELLED', actorId: c.actorId, reason: e.reason } });
    } else {
      await tx.appointment.update({
        where: { id: a.id },
        data: e.endedAt === null ? { endsOn: calendarDay(e.lastDay), version: { increment: 1 } } : { endedAt: e.endedAt, version: { increment: 1 } },
        select: { id: true },
      });
      await tx.appointmentChange.create({
        data: { tenantId: c.tenant.tenantId, appointmentId: a.id, kind: 'ENDED', endsOn: e.endedAt === null ? calendarDay(e.lastDay) : null, endedAt: e.endedAt, actorId: c.actorId, reason: e.reason },
      });
    }
    const effective = e.endedAt ?? startOf(addDays(e.lastDay, 1));
    await syncAppointmentGrants(tx, c.tenant.tenantId, a.id, effective, c.actorId, e.reason, c.now);
    if (a.coversAppointmentId !== null) await syncAppointmentGrants(tx, c.tenant.tenantId, a.coversAppointmentId, effective, c.actorId, e.reason, c.now);
    await this.auditAppointment(tx, c, 'appointment.ended', a.id, { lastDay: e.endedAt === null ? e.lastDay : null, now: e.endedAt !== null }, e.reason);
    await notifyHolder(this.outbox, tx, c.tenant, a.staff.userId, `your acting appointment as ${a.office.name} ends`, [
      `Your acting appointment as ${a.office.name} ends after ${e.endedAt === null ? e.lastDay : dayOf(e.endedAt)}.`,
    ]);
    if (e.reason === 'covered_holder_returned' && a.coversAppointmentId !== null) {
      const covered = await tx.appointment.findUniqueOrThrow({ where: { id: a.coversAppointmentId }, select: { staff: { select: { userId: true } } } });
      await notifyHolder(this.outbox, tx, c.tenant, covered.staff.userId, `you exercise your office as ${a.office.name} again`, [
        `The acting appointment covering you as ${a.office.name} has ended. Your appointment grants its role again from ${addDays(e.lastDay, 1)}.`,
      ]);
    }
  }

  /**
   * Q5: a separation effective `day`: every current and future appointment ends the day before (one not yet started
   * is cancelled), with its covers; every direct grant is revoked from that day's start (or now, if it's still to
   * come); every membership ends the day before.
   */
  async separate(tx: TenantTx, c: Ctx, staffId: string, userId: string, day: string): Promise<void> {
    const lastDay = dayBefore(day);
    const appointments = await tx.appointment.findMany({
      where: { staffId, cancelledAt: null, endedAt: null, OR: [{ endsOn: null }, { endsOn: { gte: calendarDay(day) } }] },
      select: { id: true, startsOn: true },
    });
    for (const a of appointments) {
      if (dayOf(a.startsOn) >= day) await this.cancel(tx, c, a.id, 'separated', 'separated');
      else await this.end(tx, c, a.id, { lastDay, endedAt: null }, 'separated', 'separated');
    }
    const cut = startOf(day) < c.now ? startOf(day) : c.now;
    await tx.roleAssignment.updateMany({
      where: { userId, appointmentId: null, revokedAt: null, OR: [{ validTo: null }, { validTo: { gt: cut } }] },
      data: { revokedAt: c.now, revokedEffectiveAt: cut, revokedById: c.actorId, revokeReason: 'separated' },
    });
    await tx.governanceMembership.updateMany({
      where: { staffId, endedAt: null, OR: [{ endsOn: null }, { endsOn: { gte: calendarDay(day) } }] },
      data: { endsOn: calendarDay(lastDay), endedAt: c.now, endedById: c.actorId, endReason: 'separated' },
    });
  }

  /**
   * Spec 0047 Q26: a programme closes from `day`: every current and future appointment on it ends the day before (one not
   * yet started is cancelled), as a separation's do. The holders go first, taking their covers with them; what's still
   * running after that (someone acting in a vacancy) is read again, so nothing is ended twice.
   */
  async closeProgramme(tx: TenantTx, c: Ctx, programmeId: string, day: string): Promise<void> {
    for (const acting of [false, true]) {
      const appointments = await tx.appointment.findMany({
        where: { programmeId, acting, cancelledAt: null, endedAt: null, OR: [{ endsOn: null }, { endsOn: { gte: calendarDay(day) } }] },
        orderBy: { id: 'asc' },
        select: { id: true, startsOn: true },
      });
      for (const a of appointments) {
        if (dayOf(a.startsOn) >= day) await this.cancel(tx, c, a.id, 'programme_closed', 'programme_closed');
        else await this.end(tx, c, a.id, { lastDay: dayBefore(day), endedAt: null }, 'programme_closed', 'programme_closed');
      }
    }
  }

  /** Q16: a person leaves a unit: their direct grants on it are revoked from that day (or now, if it's still to come). */
  async leaveUnit(tx: TenantTx, c: Ctx, userId: string, unitId: string, day: string): Promise<number> {
    const cut = startOf(day) < c.now ? startOf(day) : c.now;
    const r = await tx.roleAssignment.updateMany({
      where: { userId, appointmentId: null, scopeType: 'ORG_UNIT', scopeId: unitId, revokedAt: null, OR: [{ validTo: null }, { validTo: { gt: cut } }] },
      data: { revokedAt: c.now, revokedEffectiveAt: cut, revokedById: c.actorId, revokeReason: 'unit_left' },
    });
    return r.count;
  }

  private async auditAppointment(tx: TenantTx, c: Ctx, action: string, id: string, after: Record<string, unknown>, reason: string): Promise<void> {
    await this.audit.write(tx, c.tenant.tenantId, {
      actorType: c.actorId === null ? 'SYSTEM' : 'USER',
      actorId: c.actorId,
      action,
      entityType: 'appointment',
      entityId: id,
      after,
      reason,
      ...SessionService.auditMeta(c.meta),
    });
  }
}
