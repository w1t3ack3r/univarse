// Spec 0047 Q27: what a unit still has, asked of the modules that own it. The catalogue depends on the org module, so the
// org module can't read the catalogue's tables: each module that gives things to units joins this registry when it
// starts, and archiving a unit asks them all.
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';

/** One kind of thing a unit has: how many, and its name for one and for several. */
export interface UnitUse {
  readonly count: number;
  readonly one: string;
  readonly many: string;
}

export interface UnitUseSource {
  readonly module: string;
  /** In the caller's transaction, which holds the unit's row: what it still has there. */
  uses(tx: TenantTx, unitId: string): Promise<readonly UnitUse[]>;
}

@Injectable()
export class UnitUses {
  private readonly sources = new Map<string, UnitUseSource>();

  register(source: UnitUseSource): void {
    if (this.sources.has(source.module)) throw new Error(`unit uses of ${source.module} registered twice`);
    this.sources.set(source.module, source);
  }

  /** What the unit still has, in words with their counts ("2 programmes"); empty when nothing. */
  async of(tx: TenantTx, unitId: string): Promise<string[]> {
    const out: string[] = [];
    for (const s of this.sources.values()) {
      for (const u of await s.uses(tx, unitId)) if (u.count > 0) out.push(`${String(u.count)} ${u.count === 1 ? u.one : u.many}`);
    }
    return out;
  }
}
