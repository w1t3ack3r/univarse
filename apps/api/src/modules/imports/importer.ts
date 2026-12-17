// Spec 0043 Q17: an importer is defined by the module that owns its records (its fields, synonyms, checks, and the
// use case it commits through); the engine runs it and never reads or writes another product's tables. Importers
// register themselves with the registry when their module starts.
import { Injectable } from '@nestjs/common';
import type { IMPORT_LAYOUT_KINDS, Permission, ProductKey } from '@univarse/contracts';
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

export type ImportPreview = 'unit' | 'staff' | 'programme' | 'course' | 'curriculum';
export type RowOutcome = 'CREATE' | 'EXISTS' | 'SKIPPED' | 'ERROR';

/** One row's outcome, as the preview shows it. `preview` is the record as it would be written. */
export interface CheckedRow {
  readonly n: number;
  readonly outcome: RowOutcome;
  readonly errors: readonly ImportNote[];
  readonly warnings: readonly ImportNote[];
  readonly preview: unknown;
  /** Spec 0044 Q23: what the person must confirm for this row (a name split), or null. */
  readonly proposal?: unknown;
}

/** Spec 0048 Q24: a level and period whose electives have no bounds yet, with what's in it, for the person to bound. */
export interface HeldElectiveGroup {
  readonly level: number;
  readonly period: { readonly semester: number } | { readonly special: string };
  readonly courses: number;
  readonly units: number;
}

/** What holds a commit back until the person acts, as counts: one an importer leaves out is 0. */
export interface Held {
  /** Spec 0044 Q23: values not mapped, and name splits not confirmed. */
  readonly values?: number;
  readonly names?: number;
  /** Spec 0047 Q28: struck-through rows nobody has said the meaning of. */
  readonly struck?: number;
  /** Spec 0048 Q24: courses whose units differ from the catalogue's, codes with an unexplained asterisk, electives without bounds. */
  readonly units?: number;
  readonly asterisk?: number;
  readonly electives?: number;
  /** Spec 0048 Q24: which they are (`electives` counts them), so the screen can ask for each one's bounds. */
  readonly electiveGroups?: readonly HeldElectiveGroup[];
}

/** The counts as an import's view shows them (with the electives' groups when some wait), or null when nothing holds the commit. */
export function heldCounts(held: Held | null | undefined): (Required<Omit<Held, 'electiveGroups'>> & Pick<Held, 'electiveGroups'>) | null {
  const h = {
    values: held?.values ?? 0,
    names: held?.names ?? 0,
    struck: held?.struck ?? 0,
    units: held?.units ?? 0,
    asterisk: held?.asterisk ?? 0,
    electives: held?.electives ?? 0,
  };
  if (!Object.values(h).some((n) => n > 0)) return null;
  const groups = h.electives > 0 ? (held?.electiveGroups ?? []) : [];
  return groups.length > 0 ? { ...h, electiveGroups: groups } : h;
}

/** Why a commit can't go on, as a code; null when nothing holds it. */
export const heldProblem = (held: Held | null | undefined): string | null =>
  held?.values
    ? 'import.values_unmapped'
    : held?.names
      ? 'import.names_unconfirmed'
      : held?.struck
        ? 'import.struck_unanswered'
        : held?.units
          ? 'import.units_unanswered'
          : held?.asterisk
            ? 'import.asterisk_unanswered'
            : held?.electives
              ? 'import.electives_unbounded'
              : null;

export interface Checked<P> {
  readonly rows: readonly CheckedRow[];
  readonly counts: { readonly rows: number; readonly toCreate: number; readonly existing: number; readonly skipped: number; readonly errors: number };
  /** What the commit writes, decided by the check (Q10: the engine writes nothing the check didn't decide). */
  readonly plan: P;
  /** Absent: nothing holds the commit. */
  readonly held?: Held;
  /** Spec 0044 Q23: each distinct value of the mapped catalogue fields, for the bridge. */
  readonly values?: readonly unknown[];
}

export interface ImportContext {
  readonly tx: TenantTx;
  readonly tenantId: string;
  readonly actor: Actor;
  readonly now: Date;
  /** The institution's short name (for a notice a use case sends; an import's new accounts receive none). */
  readonly shortName?: string;
  /** The day the commit takes effect; a preview uses today. */
  readonly takesEffect?: string;
  /** Spec 0044 Q23: what the person confirmed, by row. */
  readonly confirmed?: ReadonlyMap<number, unknown>;
  /**
   * Spec 0048 Q24: the file beyond the rows checked. The mapped sheet and its header row, and any sheet's rows, every one
   * (a curriculum's first headings sit above its header row, and its prerequisites may be on another sheet).
   */
  readonly source?: { readonly sheet: number; readonly headerRow: number; rows(sheet: number): Promise<readonly SourceRow[]> };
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
  /** The template's own mapping, when the template says everything the import needs; absent, the person still maps it. */
  readonly layout?: L;
  /** The data sheet's headings, in order, when they aren't every field's label (a template leaves a field out). */
  readonly headings?: readonly string[];
  workbook(ctx: Omit<ImportContext, 'now'>): Promise<XlsxSheet[]>;
}

export interface Importer<L = unknown, P = unknown> {
  readonly key: string;
  readonly title: string;
  /** Q13: using the importer needs the permission its records need. */
  readonly permission: Permission;
  /** ADR-020: the product its records belong to, when not Core; while it's off, the importer doesn't exist. */
  readonly product?: ProductKey;
  /** Q2: rows per sheet. */
  readonly maxRows: number;
  /** Q11: all at once (one transaction) or in resumable batches. */
  readonly mode: 'atomic' | 'batched';
  readonly layouts: readonly (typeof IMPORT_LAYOUT_KINDS)[number][];
  readonly fields: readonly ImporterField[];
  /** The layout's shape (the contract's). */
  readonly layout: z.ZodType<L>;
  readonly template?: ImporterTemplate<L>;
  /** What a row's preview is: a unit (the org tree) unless it says otherwise. */
  readonly preview?: ImportPreview;
  /** Q7–Q9, Q13: each row's outcome against the data as it is in `ctx.tx`, and the plan to write. */
  check(ctx: ImportContext, rows: readonly SourceRow[], layout: L): Promise<Checked<P>>;
  /** Q10: writes the plan through the records' own use case, in `ctx.tx`. Returns what each row created. */
  commit(
    ctx: ImportContext,
    plan: P,
    opts: CommitOptions,
  ): Promise<ReadonlyMap<number, readonly string[]>>;
  /**
   * Spec 0044 Q24 (a batched importer): the plan's groups, in order, each written whole in one batch (a person's rows),
   * and the plan narrowed to some of them.
   */
  groups?(plan: P): readonly { readonly key: string; readonly rows: readonly number[] }[];
  narrow?(plan: P, keys: ReadonlySet<string>): P;
  /** Spec 0044 Q26: what a plan creates, by kind (staff, accounts, appointments), for the import's audit. */
  tally?(plan: P): Readonly<Record<string, number>>;
  /** Spec 0044 Q25: the row notes that mean the committer's grants no longer cover the row (they stop the import). */
  readonly authorityNotes?: ReadonlySet<string>;
  /** Spec 0044 Q23: the warning a confirmed row no longer shows. */
  readonly confirmNote?: string;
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
