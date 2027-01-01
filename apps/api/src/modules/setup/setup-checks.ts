// Spec 0050 Q22: the setup checklist asks each module about its own part, and reads no table itself. A module registers
// when it starts, as the importers and the rollover's operations do.
import { Injectable } from '@nestjs/common';
import type { ProductKey } from '@univarse/contracts';
import type { TenantTx } from '@univarse/db';
import type { SetupCount, SetupItem } from '@univarse/domain';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';

export interface SetupContext {
  readonly tenant: TenantContext;
  readonly now: Date;
}
export interface SetupSource {
  /** Asked only while this product is on for the institution (ADR-020). */
  readonly product: ProductKey;
  readonly items: readonly SetupItem[];
  /** Reads only. An item left out doesn't apply to this institution, and isn't listed. */
  count(tx: TenantTx, ctx: SetupContext): Promise<Partial<Record<SetupItem, SetupCount>>>;
}

@Injectable()
export class SetupChecks {
  private readonly sources: SetupSource[] = [];
  register(source: SetupSource): void {
    const taken = source.items.find((i) => this.sources.some((s) => s.items.includes(i)));
    if (taken) throw new Error(`setup item registered twice: ${taken}`);
    this.sources.push(source);
  }
  list = (): readonly SetupSource[] => this.sources;
}
