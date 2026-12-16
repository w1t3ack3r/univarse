// Spec 0048: what a module reads from the institution's profile snapshot (spec 0041) before a later slice projects that part
// into its own table. The institution's special period types are S6's to project; curricula name them by key until then.
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';

export interface NamedEntry {
  readonly key: string;
  readonly name: string;
}

const isNamed = (x: unknown): x is NamedEntry =>
  typeof x === 'object' && x !== null && typeof (x as { key?: unknown }).key === 'string' && typeof (x as { name?: unknown }).name === 'string';

@Injectable()
export class InstitutionProfileReader {
  /** Spec 0048 Q8: the special period types (SIWES, Teaching Practice, summer…), the semester left out. None without a profile. */
  async specialPeriodTypes(tx: TenantTx): Promise<NamedEntry[]> {
    const row = await tx.institutionProfile.findFirst({ orderBy: { assignedAt: 'desc' }, select: { profile: true } });
    const list = (row?.profile as { periodTypes?: unknown } | null | undefined)?.periodTypes;
    if (!Array.isArray(list)) return [];
    return list.filter(isNamed).filter((t) => t.key !== 'semester').map((t) => ({ key: t.key, name: t.name }));
  }
}
