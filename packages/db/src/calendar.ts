// Spec 0049 Q8: the institution's period and window types, from its profile, as the other projections are written: each
// list only into an institution that has none of it, so a second run (or the migration's own projection) adds nothing,
// and the institution's own edits are never overwritten.
import type { TenantTx } from './tenant.js';

export interface ProjectableCalendar {
  readonly periodTypes: readonly { readonly key: string; readonly name: string }[];
  readonly windowTypes: readonly { readonly key: string; readonly name: string; readonly needsPeriod: string | null }[];
}

/** Writes the types the institution has none of; returns whether it wrote any. */
export async function projectCalendar(tx: TenantTx, tenantId: string, c: ProjectableCalendar): Promise<boolean> {
  let wrote = false;
  if (c.periodTypes.length > 0 && (await tx.calendarPeriodType.count()) === 0) {
    await tx.calendarPeriodType.createMany({ data: c.periodTypes.map((t, sortOrder) => ({ tenantId, key: t.key, name: t.name, sortOrder })) });
    wrote = true;
  }
  if (c.windowTypes.length > 0 && (await tx.calendarWindowType.count()) === 0) {
    // A window type that needs a period the institution has no type for is left out: its foreign key would refuse it.
    const periods = new Set((await tx.calendarPeriodType.findMany({ select: { key: true } })).map((t) => t.key));
    const usable = c.windowTypes.filter((t) => t.needsPeriod === null || periods.has(t.needsPeriod));
    await tx.calendarWindowType.createMany({ data: usable.map((t, sortOrder) => ({ tenantId, key: t.key, name: t.name, needsPeriod: t.needsPeriod, sortOrder })) });
    wrote = true;
  }
  return wrote;
}
