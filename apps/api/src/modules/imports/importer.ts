// Spec 0043 Q17: an importer is defined by the module that owns its records (its fields, synonyms, checks, and the
// use case it commits through); the engine runs it and never reads or writes another product's tables. Importers
// register themselves with the registry when their module starts.
import { Injectable } from '@nestjs/common';
import type { Permission } from '@univarse/contracts';
import type { TenantTx } from '@univarse/db';
import type { SourceRow } from '@univarse/domain';
import type { z } from 'zod';
import type { Actor } from '../identity/actor.js';
import type { SessionMeta } from '../identity/session.service.js';
import type { XlsxSheet } from './xlsx-write.js';

export interface ImportNote {
  readonly code: string;
  readonly detail?: string;
}

export type RowOutcome = 'CREATE' | 'EXISTS' | 'SKIPPED' | 'ERROR';

/** One row's outcome, as the preview shows it. `preview` is the record as it would be written. */
export interface CheckedRow {
  readonly n: number;
  readonly outcome: RowOutcome;
  readonly errors: readonly ImportNote[];
  readonly warnings: readonly ImportNote[];
  readonly preview: unknown;
}

export interface Checked<P> {
  readonly rows: readonly CheckedRow[];
  readonly counts: { readonly rows: number; readonly toCreate: number; readonly existing: number; readonly skipped: number; readonly errors: number };
  /** What the commit writes, decided by the check (Q10: the engine writes nothing the check didn't decide). */
  readonly plan: P;
}

export interface ImportContext {
  readonly tx: TenantTx;
  readonly tenantId: string;
  readonly actor: Actor;
  readonly now: Date;
}

export interface CommitOptions {
  readonly importId: string;
  readonly takesEffect: string;
  /** The request's details; a commit on the worker has none (its audit records no address). */
  readonly meta: SessionMeta | undefined;
}

/** A mapping that doesn't fit the institution (a type it doesn't have, say): the import says why, as a 422. */
export class MappingProblem extends Error {
  constructor(readonly detail: string) {
    super('import.mapping_invalid');
    this.name = 'MappingProblem';
  }
}

export interface ImporterField {
  readonly key: string;
  readonly label: string;
  readonly required: boolean;
  readonly synonyms: readonly string[];
}

/**
 * Q-B1, Q-B2: the importer's own template. Its first sheet is the data sheet, headed in row 1 by the fields' labels in
 * order; a file whose sheet is headed exactly so is the template filled in, and is checked with `layout`, no mapping.
 */
export interface ImporterTemplate<L> {
  readonly layout: L;
  workbook(ctx: Omit<ImportContext, 'now'>): Promise<XlsxSheet[]>;
}

export interface Importer<L = unknown, P = unknown> {
  readonly key: string;
  readonly title: string;
  /** Q13: using the importer needs the permission its records need. */
  readonly permission: Permission;
  /** Q2: rows per sheet. */
  readonly maxRows: number;
  /** Q11: all at once (one transaction) or in resumable batches. */
  readonly mode: 'atomic' | 'batched';
  readonly layouts: readonly ('list' | 'levels')[];
  readonly fields: readonly ImporterField[];
  /** The layout's shape (the contract's). */
  readonly layout: z.ZodType<L>;
  readonly template?: ImporterTemplate<L>;
  /** Q7–Q9, Q13: each row's outcome against the data as it is in `ctx.tx`, and the plan to write. */
  check(ctx: ImportContext, rows: readonly SourceRow[], layout: L): Promise<Checked<P>>;
  /** Q10: writes the plan through the records' own use case, in `ctx.tx`. Returns what each row created. */
  commit(ctx: ImportContext, plan: P, opts: CommitOptions): Promise<ReadonlyMap<number, readonly string[]>>;
}

@Injectable()
export class ImporterRegistry {
  private readonly importers = new Map<string, Importer>();

  register(importer: Importer): void {
    if (this.importers.has(importer.key)) throw new Error(`importer ${importer.key} registered twice`);
    this.importers.set(importer.key, importer);
  }

  get(key: string): Importer | undefined {
    return this.importers.get(key);
  }

  all(): Importer[] {
    return [...this.importers.values()].sort((a, b) => a.key.localeCompare(b.key));
  }
}
