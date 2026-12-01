// Spec 0043 Q16: the platform's view of an institution's import: its importer, state, dates and counts, copied from
// the institution's own row by the worker. Never a row, a value or the file's name (the select below is all of it).
import { Inject, Injectable } from '@nestjs/common';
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
}

@Injectable()
export class ImportMirror {
  constructor(@Inject(PLATFORM_DB) private readonly platform: PlatformClient) {}

  async write(tenantId: string, r: MirroredImport, now = new Date()): Promise<void> {
    const counts = { rows: r.rows, toCreate: r.toCreate, existing: r.existing, skipped: r.skipped, errors: r.errors, createdCount: r.createdCount };
    await this.platform.platformTenantImport.upsert({
      where: { id: r.id },
      create: { id: r.id, tenantId, importer: r.importer, state: r.state, createdAt: r.createdAt, endedAt: r.endedAt, ...counts, updatedAt: now },
      update: { state: r.state, endedAt: r.endedAt, ...counts, updatedAt: now },
    });
  }
}
