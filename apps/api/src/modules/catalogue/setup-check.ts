import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { SetupChecks, type SetupSource } from '../setup/setup-checks.js';

/** Spec 0050 Q22: there's a programme admitting students. */
@Injectable()
export class CatalogueSetup implements SetupSource, OnModuleInit {
  readonly product = 'core';
  readonly items = ['programmes'] as const;
  constructor(private readonly checks: SetupChecks) {}
  onModuleInit(): void {
    this.checks.register(this);
  }

  async count(tx: TenantTx) {
    return { programmes: { have: await tx.programme.count({ where: { status: 'ACTIVE' } }), need: 1 } };
  }
}
