// Spec 0043 Q2, Q4, Q5: what a reader gives the engine, whatever the file type: sheets, and each sheet's non-blank
// rows with their numbers as the person sees them, every cell as the text it shows. A reader refuses a file with a
// stable code, never with the file's content in the message (Q15).
import type { SourceRow } from '@univarse/domain';

export interface ReadSheet {
  readonly name: string;
  /** Q5: hidden sheets are listed, marked, and never chosen unless the person picks one. */
  readonly hidden: boolean;
  /** Non-blank rows only, in order; `n` is the row's own number (1-based). */
  readonly rows: readonly SourceRow[];
  /** Q4: formula cells Excel saved no value for, read as empty. */
  readonly formulasWithoutValue: number;
  /** Cells drawn struck through, by row number then column (importers that read "retired" use it; S4's courses). */
  readonly struck: ReadonlyMap<number, ReadonlySet<number>>;
}

export interface ReadBook {
  readonly sheets: readonly ReadSheet[];
}

/** The reasons a file is refused. Each is a code the screen explains; none carries a value from the file. */
export const READ_ERRORS = [
  'import.file.not_utf8',
  'import.file.not_text',
  'import.file.too_many_rows',
  'import.file.too_many_sheets',
  'import.file.too_wide',
  'import.file.zip_limits',
  'import.file.encrypted',
  'import.file.doctype',
  'import.file.macros',
  'import.file.not_workbook',
  'import.file.malformed',
] as const;
export type ReadErrorCode = (typeof READ_ERRORS)[number];

export class ReadError extends Error {
  constructor(readonly code: ReadErrorCode) {
    super(code);
    this.name = 'ReadError';
  }
}

/** A mapping names columns 0 to 255 (the contract's `Column`); a wider sheet is refused, never cut silently. */
export const MAX_COLUMNS = 256;

export interface ReadLimits {
  /** Rows per sheet, blank ones not counted (Q2: the importer's limit). */
  readonly maxRows: number;
}

/** "B12" → column 1 (0-based), row 12. */
export function cellRef(ref: string): { col: number; row: number } | null {
  const m = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref);
  if (!m?.[1] || !m[2]) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col: col - 1, row: Number(m[2]) };
}

/** A row with every cell blank isn't kept (Q5). */
export const isBlankRow = (cells: readonly string[]): boolean => cells.every((c) => c.trim() === '');
