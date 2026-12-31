import { Injectable, type OnModuleInit } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import type { SetupCount } from '@univarse/domain';
import { SetupChecks, type SetupContext, type SetupSource } from '../setup/setup-checks.js';
import { today } from './staff-support.js';

const HEAD = 'department_head';

/** Spec 0050 Q22, C11: there are staff, and every unit that can have a Head of Department has one in office today. */
@Injectable()
export class StaffSetup implements SetupSource, OnModuleInit {
  readonly product = 'core';
  readonly items = ['staff', 'heads'] as const;
  constructor(private readonly checks: SetupChecks) {}
  onModuleInit(): void {
    this.checks.register(this);
  }

  async count(tx: TenantTx, { now }: SetupContext): Promise<{ staff: SetupCount; heads?: SetupCount }> {
    const staff = { have: await tx.staffProfile.count({ where: { status: { statusClass: { not: 'SEPARATED' } } } }), need: 1 };
    const office = await tx.office.findFirst({ where: { key: HEAD, status: 'ACTIVE' }, select: { id: true, unitTypes: { select: { unitTypeId: true } } } });
    if (!office) return { staff }; // an institution that has retired the office has no heads to appoint
    const units = { state: 'ACTIVE' as const, typeId: { in: office.unitTypes.map((t) => t.unitTypeId) } };
    const day = calendarDay(today(now));
    // Acting or not: either way someone is doing the job. A unit's holder and the acting head covering them count once.
    const inOffice = { officeId: office.id, cancelledAt: null, endedAt: null, startsOn: { lte: day }, OR: [{ endsOn: null }, { endsOn: { gte: day } }] };
    return { staff, heads: { have: await tx.orgUnit.count({ where: { ...units, appointments: { some: inOffice } } }), need: await tx.orgUnit.count({ where: units }) } };
  }
}
