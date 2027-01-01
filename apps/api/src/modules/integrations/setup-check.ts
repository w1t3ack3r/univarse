import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { SetupChecks, type SetupSource } from '../setup/setup-checks.js';

/** Spec 0050 Q22: replies to the institution's messages go to an address someone there has confirmed. */
@Injectable()
export class MessagingSetup implements SetupSource, OnModuleInit {
  readonly product = 'core';
  readonly items = ['reply_to'] as const;
  constructor(private readonly checks: SetupChecks) {}
  onModuleInit(): void {
    this.checks.register(this);
  }

  async count(tx: TenantTx) {
    return { reply_to: { have: await tx.messagingIdentity.count({ where: { replyTo: { not: null } } }), need: 1 } };
  }
}
