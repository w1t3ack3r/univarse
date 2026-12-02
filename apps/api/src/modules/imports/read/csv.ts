// Spec 0043 Q2, ADR-040: CSV by our own RFC 4180 reader. UTF-8 only (with or without a BOM), comma-separated,
// quoted fields with doubled quotes and embedded line breaks, any line ending (CRLF, LF, CR).
import type { SourceRow } from '@univarse/domain';
import { isBlankRow, MAX_COLUMNS, ReadError, type ReadBook, type ReadLimits } from './sheet.js';

/** Decodes strictly: a byte that isn't UTF-8 refuses the file ("Save it as CSV UTF-8"); a NUL means it isn't text. */
export function decodeUtf8(bytes: Uint8Array): string {
  if (bytes.includes(0)) throw new ReadError('import.file.not_text');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new ReadError('import.file.not_utf8');
  }
  return text;
}

/** RFC 4180 records. A quote opens a quoted field only at its start; a stray quote elsewhere is kept as text. */
export function parseCsv(text: string, onRow: (cells: string[]) => void): void {
  let field = '';
  let row: string[] = [];
  let quoted = false;
  let atStart = true;
  const endField = () => {
    row.push(field);
    field = '';
    atStart = true;
  };
  const endRow = () => {
    endField();
    onRow(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && atStart) {
      quoted = true;
      atStart = false;
    } else if (ch === ',') endField();
    else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      endRow();
    } else if (ch === '\n') endRow();
    else {
      field += ch;
      atStart = false;
    }
  }
  // The last record, unless the text ended with its line break.
  if (field !== '' || row.length > 0) endRow();
}

/** A CSV file as one sheet, named "CSV", its blank rows left out. */
export function readCsv(bytes: Uint8Array, limits: ReadLimits): ReadBook {
  const text = decodeUtf8(bytes);
  const rows: SourceRow[] = [];
  let n = 0;
  parseCsv(text, (cells) => {
    n += 1;
    if (cells.length > MAX_COLUMNS) throw new ReadError('import.file.too_wide');
    if (isBlankRow(cells)) return;
    if (rows.length >= limits.maxRows) throw new ReadError('import.file.too_many_rows');
    rows.push({ n, cells });
  });
  return { sheets: [{ name: 'CSV', hidden: false, rows, formulasWithoutValue: 0, struck: new Map() }] };
}
