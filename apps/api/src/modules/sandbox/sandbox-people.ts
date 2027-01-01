// Spec 0051 Q11: writes a sandbox's made-up staff, from the domain's plan and the sandbox's own structure alone. Each is
// an account that was never activated, at an address that can't exist, so nobody can sign in as one and nothing can reach
// them. They hold their offices as real people do (an appointment, and the grants it gives), because that's what an
// approval looks for. One transaction: everybody, or nobody.
import { Injectable } from '@nestjs/common';
import { lagosDay, type TenantTx } from '@univarse/db';
import { lagosToday, planTrainingStaff, type TrainingStaffPlan } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { startOf, syncAppointmentGrants } from '../staff/staff-support.js';
import { copyId, PEOPLE_MADE, type Counts, type Place, type Registry } from './sandbox-copy.js';

const REASON = 'Made up for training.';
const LONG = { timeoutMs: 300_000 } as const;

@Injectable()
export class SandboxPeople {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
  ) {}

  /** Fills the sandbox; done before, it answers with its counts. */
  async fill(sandbox: Place, jobId: string, now = new Date()): Promise<Counts> {
    return this.shards.tx(
      sandbox.shardId,
      sandbox.id,
      async (tx) => {
        const before = await tx.auditEvent.findFirst({ where: { action: PEOPLE_MADE }, select: { after: true } });
        if (before) return (before.after as { rows?: Counts } | null)?.rows ?? {};
        const plan = await this.plan(tx);
        const staff = await this.people(tx, sandbox.id, plan, now);
        await this.seats(tx, sandbox.id, plan, staff, now);
        const counts: Counts = { staff_profile: plan.people.length, appointment: plan.appointments.length, governance_membership: plan.memberships.length };
        await this.audit.write(tx, sandbox.id, { actorType: 'SYSTEM', actorId: null, action: PEOPLE_MADE, entityType: 'tenant', entityId: sandbox.id, after: { jobId, rows: counts } });
        return counts;
      },
      LONG,
    );
  }

  /** The accounts of the Registry's first two, who prepare and record (the domain's plan: they hold no office). */
  async registry(sandbox: Place): Promise<Registry> {
    return this.shards.tx(sandbox.shardId, sandbox.id, async (tx) => {
      const two = await tx.staffProfile.findMany({ where: { id: { in: [staffId(sandbox.id, 0), staffId(sandbox.id, 1)] } }, orderBy: { staffNumber: 'asc' }, select: { userId: true } });
      const [prepares, records] = two;
      if (!prepares || !records) throw new Error('the sandbox has no made-up staff yet');
      return { prepares: prepares.userId, records: records.userId };
    });
  }

  private async plan(tx: TenantTx): Promise<TrainingStaffPlan> {
    const units = await tx.orgUnit.findMany({ where: { state: 'ACTIVE' }, select: { id: true, name: true, parentId: true, typeId: true } });
    const administrative = new Set((await tx.unitType.findMany({ where: { kind: 'ADMINISTRATIVE' }, select: { id: true } })).map((t) => t.id));
    const inUse = new Set(units.map((u) => u.id));
    const offices = await tx.office.findMany({ where: { status: 'ACTIVE' }, orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }], select: { id: true, scope: true, onProgramme: true, unitTypes: { select: { unitTypeId: true } } } });
    const bodies = await tx.governanceBody.findMany({ where: { status: 'ACTIVE' }, orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }], select: { id: true, scope: true } });
    const programmes = await tx.programme.findMany({ where: { status: { not: 'CLOSED' } }, select: { id: true, name: true, ownerId: true } });
    return planTrainingStaff({
      units: units.map((u) => ({ id: u.id, name: u.name, parentId: u.parentId, typeId: u.typeId, academic: u.typeId !== null && !administrative.has(u.typeId) })),
      offices: offices.map((o) => ({ id: o.id, scope: o.scope, onProgramme: o.onProgramme, unitTypeIds: o.unitTypes.map((t) => t.unitTypeId) })),
      bodies,
      programmes: programmes.filter((p) => inUse.has(p.ownerId)),
    });
  }

  private async people(tx: TenantTx, tenantId: string, plan: TrainingStaffPlan, now: Date): Promise<{ readonly staffId: string; readonly userId: string }[]> {
    const day = lagosDay(now);
    const categories = await tx.staffCategory.findMany({ where: { status: 'ACTIVE' }, orderBy: { sortOrder: 'asc' }, select: { id: true, key: true, cadres: { where: { status: 'ACTIVE' }, orderBy: { sortOrder: 'asc' }, take: 1, select: { id: true, ranks: { where: { status: 'ACTIVE' }, orderBy: { position: 'asc' }, select: { id: true } } } } } });
    const employmentType = await tx.employmentType.findFirst({ where: { status: 'ACTIVE' }, orderBy: { sortOrder: 'asc' }, select: { id: true } });
    const status = await tx.employmentStatus.findFirstOrThrow({ where: { statusClass: 'IN_SERVICE', status: 'ACTIVE' }, orderBy: { sortOrder: 'asc' }, select: { id: true } });
    const teaching = categories.find((c) => c.key === 'academic') ?? categories[0];
    const other = categories.find((c) => c !== teaching) ?? teaching;

    const rows = plan.people.map((p, i) => {
      const category = p.academic ? teaching : other;
      const cadre = category?.cadres[0];
      const rank = cadre && cadre.ranks.length > 0 ? cadre.ranks[i % cadre.ranks.length] : undefined;
      return { p, staffId: staffId(tenantId, i), userId: copyId(tenantId, `user:${String(i)}`), categoryId: category?.id ?? null, cadreId: cadre?.id ?? null, rankId: rank?.id ?? null };
    });
    await tx.userAccount.createMany({ data: rows.map((r) => ({ id: r.userId, tenantId, username: r.p.number, email: r.p.email, displayName: [r.p.title, r.p.firstName, r.p.surname].filter((x) => x !== null).join(' ') })) });
    await tx.staffProfile.createMany({
      data: rows.map((r) => ({
        id: r.staffId,
        tenantId,
        userId: r.userId,
        staffNumber: r.p.number,
        title: r.p.title,
        surname: r.p.surname,
        firstName: r.p.firstName,
        categoryId: r.categoryId,
        cadreId: r.cadreId,
        rankId: r.rankId,
        employmentTypeId: employmentType?.id ?? null,
        statusId: status.id,
        primaryUnitId: r.p.unitId,
      })),
    });
    await tx.staffNumber.createMany({ data: rows.map((r) => ({ tenantId, number: r.p.number, staffId: r.staffId })) });
    await tx.staffUnit.createMany({ data: rows.map((r) => ({ tenantId, staffId: r.staffId, unitId: r.p.unitId, isPrimary: true, startsOn: day, recordedAt: now })) });
    // Each field's first value, as a new member of staff's are recorded (spec 0044 Q7).
    await tx.staffChange.createMany({
      data: rows.flatMap((r) => {
        const first: [string, string | null][] = [
          ['staff_number', r.p.number],
          ['title', r.p.title],
          ['surname', r.p.surname],
          ['first_name', r.p.firstName],
          ['category', r.categoryId],
          ['cadre', r.cadreId],
          ['rank', r.rankId],
          ['employment_type', employmentType?.id ?? null],
          ['status', status.id],
        ];
        return first.flatMap(([field, after]) => (after === null ? [] : [{ tenantId, staffId: r.staffId, field, after, effectiveOn: day, recordedAt: now }]));
      }),
    });
    return rows.map((r) => ({ staffId: r.staffId, userId: r.userId }));
  }

  private async seats(tx: TenantTx, tenantId: string, plan: TrainingStaffPlan, staff: readonly { readonly staffId: string }[], now: Date): Promise<void> {
    const day = lagosDay(now);
    const who = (person: number): string => {
      const s = staff[person];
      if (!s) throw new Error('the plan names somebody it has no place for');
      return s.staffId;
    };
    const appointments = plan.appointments.map((a, i) => ({ id: copyId(tenantId, `appointment:${String(i)}`), tenantId, officeId: a.officeId, staffId: who(a.person), unitId: a.unitId, programmeId: a.programmeId, startsOn: day, reason: REASON }));
    await tx.appointment.createMany({ data: appointments });
    await tx.appointmentChange.createMany({ data: appointments.map((a) => ({ tenantId, appointmentId: a.id, kind: 'MADE' as const, reason: REASON })) });
    // The one place an appointment's grants are worked out (spec 0044 Q13).
    for (const a of appointments) await syncAppointmentGrants(tx, tenantId, a.id, startOf(lagosToday(now)), null, 'appointment_made', now);
    await tx.governanceMembership.createMany({ data: plan.memberships.map((m) => ({ tenantId, bodyId: m.bodyId, staffId: who(m.person), unitId: m.unitId, position: m.position, startsOn: day, reason: REASON, recordedAt: now })) });
  }
}

const staffId = (tenantId: string, person: number): string => copyId(tenantId, `staff:${String(person)}`);
