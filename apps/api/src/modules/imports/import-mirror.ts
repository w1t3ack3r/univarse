// Spec 0043 Q16, spec 0051 Q22: the platform's view of an institution's import: its importer, state, dates, counts,
// batches and the fixed code it failed with, copied from the institution's own row by the worker. Never a row, a value
// or the file's name (the select below is all of it).
import { Inject, Injectable } from '@nestjs/common';
import { importFailure } from '@univarse/contracts';
import type { PlatformClient } from '@univarse/db';
import { PLATFORM_DB } from '../../shared/db/db.module.js';

export const IMPORT_MIRRORED = {
  id: true,
  importer: true,
  state: true,
  createdAt: true,
  endedAt: true,
  rows: true,
  toCreate: true,
  existing: true,
  skipped: true,
  errors: true,
  createdCount: true,
  batches: true,
  batchesDone: true,
  failure: true,
  version: true,
  updatedAt: true,
} as const;

export interface MirroredImport {
  id: string;
  importer: string;
  state: string;
  createdAt: Date;
  endedAt: Date | null;
  rows: number | null;
  toCreate: number | null;
  existing: number | null;
  skipped: number | null;
  errors: number | null;
  createdCount: number | null;
  batches: number | null;
  batchesDone: number;
  failure: string | null;
  version: number;
  updatedAt: Date;
}

@Injectable()
export class ImportMirror {
  constructor(@Inject(PLATFORM_DB) private readonly platform: PlatformClient) {}

  async write(tenantId: string, r: MirroredImport, now = new Date()): Promise<void> {
    // Every real change has its own version. Picking an import up, and trying it again, touch only its `updatedAt`: taken
    // as a move, they'd keep an import that fails or crashes the worker each time from ever showing as stuck.
    const held = await this.platform.platformTenantImport.findUnique({ where: { id: r.id }, select: { version: true, changedAt: true } });
    const moved = held?.version === r.version ? held.changedAt : r.updatedAt;
    const copied = {
      state: r.state,
      endedAt: r.endedAt,
      rows: r.rows,
      toCreate: r.toCreate,
      existing: r.existing,
      skipped: r.skipped,
      errors: r.errors,
      createdCount: r.createdCount,
      batches: r.batches,
      batchesDone: r.batchesDone,
      // A code off the list (an old one, or a text that should never have been there) is never passed on.
      failure: r.state === 'FAILED' ? importFailure(r.failure) : null,
      // The retention clean-up touches an ended import's row long after: that isn't the import moving.
      changedAt: r.endedAt ?? moved,
      version: r.version,
      updatedAt: now,
    };
    await this.platform.platformTenantImport.upsert({
      where: { id: r.id },
      create: { id: r.id, tenantId, importer: r.importer, createdAt: r.createdAt, ...copied },
      update: copied,
    });
  }
}
