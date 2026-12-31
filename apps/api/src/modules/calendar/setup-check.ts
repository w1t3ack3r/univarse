import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { SetupChecks, type SetupSource } from '../setup/setup-checks.js';

/** Spec 0050 Q22: a session is active, and it has a window (registration, results…) set in it. */
@Injectable()
export class CalendarSetup implements SetupSource, OnModuleInit {
  readonly product = 'core';
  readonly items = ['session', 'windows'] as const;
  constructor(private readonly checks: SetupChecks) {}
  onModuleInit(): void {
    this.checks.register(this);
  }

  async count(tx: TenantTx) {
    return {
      session: { have: await tx.academicSession.count({ where: { status: 'ACTIVE' } }), need: 1 },
      windows: { have: await tx.calendarWindow.count({ where: { session: { status: 'ACTIVE' } } }), need: 1 },
    };
  }
}
