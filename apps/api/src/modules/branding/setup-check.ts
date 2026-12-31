import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { SetupChecks, type SetupContext, type SetupSource } from '../setup/setup-checks.js';
import { BrandingService } from './branding.service.js';

/** Spec 0050 Q22: the colour, the logo and a published letterhead. */
@Injectable()
export class BrandingSetup implements SetupSource, OnModuleInit {
  readonly product = 'core';
  readonly items = ['colour', 'logo', 'letterhead'] as const;
  constructor(
    private readonly checks: SetupChecks,
    private readonly branding: BrandingService,
  ) {}
  onModuleInit(): void {
    this.checks.register(this);
  }

  async count(tx: TenantTx, { tenant }: SetupContext) {
    const now = await this.branding.current(tenant.tenantId);
    const one = (is: boolean) => ({ have: is ? 1 : 0, need: 1 });
    return { colour: one(now.primaryColor !== null), logo: one(now.logoSha256 !== null), letterhead: { have: await tx.letterheadVersion.count({ where: { status: 'PUBLISHED' } }), need: 1 } };
  }
}
