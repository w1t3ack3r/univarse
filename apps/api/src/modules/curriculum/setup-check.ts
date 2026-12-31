import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { ProgrammeDirectory } from '../catalogue/programme-directory.js';
import { SetupChecks, type SetupSource } from '../setup/setup-checks.js';

/** Spec 0050 Q22: every active programme has a published curriculum. Asked only while Academics is on. */
@Injectable()
export class CurriculumSetup implements SetupSource, OnModuleInit {
  readonly product = 'academics';
  readonly items = ['curricula'] as const;
  constructor(
    private readonly checks: SetupChecks,
    private readonly programmes: ProgrammeDirectory,
  ) {}
  onModuleInit(): void {
    this.checks.register(this);
  }

  async count(tx: TenantTx) {
    const ids = (await this.programmes.active(tx)).map((p) => p.id);
    const published = await tx.curriculumVersion.findMany({ where: { status: 'PUBLISHED', programmeId: { in: ids } }, distinct: ['programmeId'], select: { programmeId: true } });
    return { curricula: { have: published.length, need: ids.length } };
  }
}
