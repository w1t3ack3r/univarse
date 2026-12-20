// Spec 0049 Q5, Q8: what the calendar tells the modules that depend on it. Reads only, in the caller's transaction.
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { SEMESTER_TYPE } from '@univarse/domain';

export interface SpecialPeriodType {
  readonly key: string;
  readonly name: string;
}

@Injectable()
export class CalendarDirectory {
  /** The active session's name (`2025/2026`), or null when the institution has none: "current" means this one (Q5). */
  async activeSessionName(tx: TenantTx): Promise<string | null> {
    return (await tx.academicSession.findFirst({ where: { status: 'ACTIVE' }, select: { name: true } }))?.name ?? null;
  }

  /**
   * Q8: the institution's special period types (SIWES, Teaching Practice, summer…), in its order, the semester left out. An
   * archived one is left out too, unless it's among `inUse`: what already names it keeps it, and nothing new is offered it.
   */
  async specialPeriodTypes(tx: TenantTx, inUse: readonly string[] = []): Promise<SpecialPeriodType[]> {
    return tx.calendarPeriodType.findMany({
      where: { key: { not: SEMESTER_TYPE }, OR: [{ status: 'ACTIVE' }, { key: { in: [...inUse] } }] },
      orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
      select: { key: true, name: true },
    });
  }
}
