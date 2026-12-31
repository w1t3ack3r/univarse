import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { SetupChecks, type SetupSource } from '../setup/setup-checks.js';

/** Spec 0050 Q22: the structure has a unit of its own. The root, which every institution starts with, doesn't count. */
@Injectable()
export class OrgSetup implements SetupSource, OnModuleInit {
  readonly product = 'core';
  readonly items = ['structure'] as const;
  constructor(private readonly checks: SetupChecks) {}
  onModuleInit(): void {
    this.checks.register(this);
  }

  async count(tx: TenantTx) {
    return { structure: { have: await tx.orgUnit.count({ where: { state: 'ACTIVE', parentId: { not: null } } }), need: 1 } };
  }
}
