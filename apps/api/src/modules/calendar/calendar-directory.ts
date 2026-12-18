// Spec 0049 Q5: what the calendar tells the modules that depend on it. Reads only, in the caller's transaction.
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';

@Injectable()
export class CalendarDirectory {
  /** The active session's name (`2025/2026`), or null when the institution has none: "current" means this one (Q5). */
  async activeSessionName(tx: TenantTx): Promise<string | null> {
    return (await tx.academicSession.findFirst({ where: { status: 'ACTIVE' }, select: { name: true } }))?.name ?? null;
  }
}
