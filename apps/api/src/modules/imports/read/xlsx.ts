// Spec 0043 Q2, Q4, Q5, ADR-040: XLSX by our own reader, on zip.js (ADR-037) and sax. It reads only what an import
// needs: the sheets and which are hidden, shared strings, cells as the text they show, vertical merges, strike-through,
// and a formula's saved value (never the formula). The archive's limits are checked from its central directory before
// anything is inflated; a DOCTYPE, an encrypted entry or a macro part refuses the file.
import { configure, Uint8ArrayReader, Writer, ZipReader, type Entry } from '@zip.js/zip.js';
import sax from 'sax';
import type { SourceRow } from '@univarse/domain';
import { cellRef, isBlankRow, MAX_COLUMNS, ReadError, type ReadBook, type ReadLimits, type ReadSheet } from './sheet.js';

// zip.js's web workers are a browser feature; in Node it runs inline.
configure({ useWebWorkers: false });

/** ADR-040's limits, from the central directory, before anything is inflated. */
export const ZIP_LIMITS = Object.freeze({ maxEntries: 1000, maxUncompressedBytes: 200 * 1024 * 1024, maxRatio: 100 });

const WORKBOOK_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml',
]);

/** Excel's built-in date formats (ECMA-376 §18.8.30), by id. */
const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

/** Parses XML, refusing a DOCTYPE (no entity can be declared, so none can expand) and anything not well formed. */
function parseXml(xml: string, on: { open?: (tag: sax.Tag) => void; close?: (name: string) => void; text?: (t: string) => void }): void {
  const p = sax.parser(true, { trim: false, normalize: false, xmlns: false, position: false });
  p.ondoctype = () => {
    throw new ReadError('import.file.doctype');
  };
  p.onerror = () => {
    throw new ReadError('import.file.malformed');
  };
  if (on.open) p.onopentag = (t) => on.open?.(t as sax.Tag);
  if (on.close) p.onclosetag = (n) => on.close?.(n);
  if (on.text) {
    p.ontext = (t) => on.text?.(t);
    p.oncdata = (t) => on.text?.(t);
  }
  p.write(xml).close();
}

/** A tag's local name ("x:row" and "row" alike). */
const local = (name: string) => name.slice(name.indexOf(':') + 1);
const attr = (t: sax.Tag, name: string): string | undefined => {
  const v = t.attributes[name];
  return typeof v === 'string' ? v : undefined;
};

/**
 * Inflated text, capped: an entry may grow no larger than its central directory says, and every entry together no
 * larger than the archive's limit, so a header that understates a size can't inflate past it.
 */
class CappedTextWriter extends Writer<string> {
  private readonly chunks: Uint8Array[] = [];
  private written = 0;
  constructor(
    private readonly cap: number,
    private readonly spent: { bytes: number },
  ) {
    super();
  }
  override writeUint8Array(array: Uint8Array): Promise<void> {
    this.written += array.length;
    this.spent.bytes += array.length;
    if (this.written > this.cap || this.spent.bytes > ZIP_LIMITS.maxUncompressedBytes) return Promise.reject(new ReadError('import.file.zip_limits'));
    this.chunks.push(array.slice());
    return Promise.resolve();
  }
  override getData(): Promise<string> {
    const all = new Uint8Array(this.written);
    let at = 0;
    for (const c of this.chunks) {
      all.set(c, at);
      at += c.length;
    }
    try {
      return Promise.resolve(new TextDecoder('utf-8', { fatal: true }).decode(all));
    } catch {
      return Promise.reject(new ReadError('import.file.malformed'));
    }
  }
}

/** Checks the archive before inflating anything, then returns its entries by path. */
async function openArchive(bytes: Uint8Array): Promise<{ entries: Map<string, Entry>; text: (path: string) => Promise<string | null> }> {
  let all: Entry[];
  try {
    all = await new ZipReader(new Uint8ArrayReader(bytes)).getEntries();
  } catch {
    throw new ReadError('import.file.not_workbook');
  }
  if (all.length > ZIP_LIMITS.maxEntries) throw new ReadError('import.file.zip_limits');
  let total = 0;
  for (const e of all) {
    if (e.encrypted) throw new ReadError('import.file.encrypted');
    total += e.uncompressedSize;
    if (e.compressedSize > 0 && e.uncompressedSize / e.compressedSize > ZIP_LIMITS.maxRatio) throw new ReadError('import.file.zip_limits');
  }
  if (total > ZIP_LIMITS.maxUncompressedBytes) throw new ReadError('import.file.zip_limits');
  const entries = new Map(all.filter((e) => !e.directory).map((e) => [e.filename.replace(/^\/+/, ''), e]));
  const spent = { bytes: 0 };
  const text = async (path: string): Promise<string | null> => {
    const e = entries.get(path);
    if (!e) return null;
    try {
      return await e.getData(new CappedTextWriter(e.uncompressedSize, spent), { checkSignature: true });
    } catch (err) {
      throw err instanceof ReadError ? err : new ReadError('import.file.malformed');
    }
  };
  return { entries, text };
}

/** "xl/worksheets/sheet1.xml" from a relationship target, relative to xl/. */
const resolveTarget = (target: string) => (target.startsWith('/') ? target.slice(1) : `xl/${target}`).replace(/\/\.\//g, '/');

/** Excel's serial day (1900 system) as YYYY-MM-DD. */
export function serialDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  // Excel counts 1900-02-29, which never was: from day 61 on, one day less.
  const days = Math.floor(serial) - (serial >= 61 ? 1 : 0);
  return new Date(Date.UTC(1899, 11, 31) + days * 86_400_000).toISOString().slice(0, 10);
}

export async function readXlsx(bytes: Uint8Array, limits: ReadLimits): Promise<ReadBook> {
  const { entries, text } = await openArchive(bytes);
  // Macros: a VBA part anywhere, or a macro-enabled workbook type, refuses the file (Q2).
  if ([...entries.keys()].some((p) => /vbaProject\.bin$/i.test(p))) throw new ReadError('import.file.macros');
  const types = await text('[Content_Types].xml');
  if (types === null) throw new ReadError('import.file.not_workbook');
  const found = { workbook: false, macros: false };
  parseXml(types, {
    open: (t) => {
      const ct = attr(t, 'ContentType') ?? '';
      if (WORKBOOK_TYPES.has(ct)) found.workbook = true;
      if (/macroEnabled/i.test(ct)) found.macros = true;
    },
  });
  if (found.macros) throw new ReadError('import.file.macros');
  if (!found.workbook) throw new ReadError('import.file.not_workbook');

  // The sheets, in the workbook's order, and where each lives.
  const wb = await text('xl/workbook.xml');
  const rels = await text('xl/_rels/workbook.xml.rels');
  if (wb === null || rels === null) throw new ReadError('import.file.not_workbook');
  const targets = new Map<string, string>();
  parseXml(rels, {
    open: (t) => {
      if (local(t.name) === 'Relationship') {
        const id = attr(t, 'Id');
        const target = attr(t, 'Target');
        if (id && target && attr(t, 'TargetMode') !== 'External') targets.set(id, resolveTarget(target));
      }
    },
  });
  const sheetList: { name: string; hidden: boolean; path: string }[] = [];
  parseXml(wb, {
    open: (t) => {
      if (local(t.name) !== 'sheet') return;
      const rid = attr(t, 'r:id') ?? Object.entries(t.attributes).find(([k]) => k.endsWith(':id'))?.[1];
      const path = typeof rid === 'string' ? targets.get(rid) : undefined;
      if (path) sheetList.push({ name: attr(t, 'name') ?? '', hidden: (attr(t, 'state') ?? 'visible') !== 'visible', path });
    },
  });

  // Shared strings: each <si>'s text runs, without the phonetic guides.
  const shared: string[] = [];
  const sst = await text('xl/sharedStrings.xml');
  if (sst !== null) {
    let cur: string | null = null;
    let inT = false;
    let inPhonetic = 0;
    parseXml(sst, {
      open: (t) => {
        const n = local(t.name);
        if (n === 'si') cur = '';
        else if (n === 'rPh') inPhonetic += 1;
        else if (n === 't' && inPhonetic === 0) inT = true;
      },
      close: (name) => {
        const n = local(name);
        if (n === 'si') {
          shared.push(cur ?? '');
          cur = null;
        } else if (n === 'rPh') inPhonetic -= 1;
        else if (n === 't') inT = false;
      },
      text: (s) => {
        if (inT && cur !== null) cur += s;
      },
    });
  }

  // Styles: which cell formats are dates, and which are struck through.
  const dateStyle = new Set<number>();
  const struckStyle = new Set<number>();
  const styles = await text('xl/styles.xml');
  if (styles !== null) {
    const customDate = new Set<number>();
    const struckFont = new Set<number>();
    let font = -1;
    let inFonts = false;
    let inXfs = false;
    let xf = -1;
    parseXml(styles, {
      open: (t) => {
        const n = local(t.name);
        if (n === 'numFmt') {
          const id = Number(attr(t, 'numFmtId'));
          // A date format: d, m or y outside quoted text and brackets (colours, conditions).
          const code = (attr(t, 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]/g, '');
          if (/[dmy]/i.test(code)) customDate.add(id);
        } else if (n === 'fonts') inFonts = true;
        else if (n === 'font' && inFonts) font += 1;
        else if (n === 'strike' && inFonts && attr(t, 'val') !== '0' && attr(t, 'val') !== 'false') struckFont.add(font);
        else if (n === 'cellXfs') inXfs = true;
        else if (n === 'xf' && inXfs) {
          xf += 1;
          const fmt = Number(attr(t, 'numFmtId') ?? 0);
          if (BUILTIN_DATE_FORMATS.has(fmt) || customDate.has(fmt)) dateStyle.add(xf);
          if (struckFont.has(Number(attr(t, 'fontId') ?? 0))) struckStyle.add(xf);
        }
      },
      close: (name) => {
        const n = local(name);
        if (n === 'fonts') inFonts = false;
        else if (n === 'cellXfs') inXfs = false;
      },
    });
  }

  const sheets: ReadSheet[] = [];
  for (const s of sheetList) {
    const xml = await text(s.path);
    if (xml === null) throw new ReadError('import.file.not_workbook');
    sheets.push(readSheet(s.name, s.hidden, xml, shared, dateStyle, struckStyle, limits));
  }
  return { sheets };
}

function readSheet(name: string, hidden: boolean, xml: string, shared: readonly string[], dateStyle: ReadonlySet<number>, struckStyle: ReadonlySet<number>, limits: ReadLimits): ReadSheet {
  const grid = new Map<number, string[]>();
  const struck = new Map<number, Set<number>>();
  const merges: { c1: number; r1: number; c2: number; r2: number }[] = [];
  let formulasWithoutValue = 0;
  let cell: { col: number; row: number; type: string; style: number; hasFormula: boolean } | null = null;
  let value = '';
  let inV = false;
  let inT = false;
  let rowNo = 0;
  let col = -1;
  const put = (row: number, c: number, v: string) => {
    // A cell past the last column a mapping can name refuses the file before anything is padded to reach it.
    if (c >= MAX_COLUMNS) throw new ReadError('import.file.too_wide');
    const cells = grid.get(row) ?? [];
    while (cells.length < c) cells.push('');
    cells[c] = v;
    grid.set(row, cells);
  };
  parseXml(xml, {
    open: (t) => {
      const n = local(t.name);
      if (n === 'row') {
        rowNo = Number(attr(t, 'r') ?? rowNo + 1);
        col = -1;
        if (grid.size >= limits.maxRows * 4 + 100) throw new ReadError('import.file.too_many_rows');
      } else if (n === 'c') {
        const ref = cellRef(attr(t, 'r') ?? '');
        col = ref ? ref.col : col + 1;
        cell = { col, row: ref ? ref.row : rowNo, type: attr(t, 't') ?? 'n', style: Number(attr(t, 's') ?? 0), hasFormula: false };
        value = '';
      } else if (n === 'f' && cell) cell.hasFormula = true;
      else if (n === 'v') inV = true;
      else if (n === 't' && cell?.type === 'inlineStr') inT = true;
      else if (n === 'mergeCell') {
        const [a, b] = (attr(t, 'ref') ?? '').split(':');
        const p = cellRef(a ?? '');
        const q = cellRef(b ?? a ?? '');
        if (p && q) merges.push({ c1: p.col, r1: p.row, c2: q.col, r2: q.row });
      }
    },
    text: (s) => {
      if (inV || inT) value += s;
    },
    close: (nm) => {
      const n = local(nm);
      if (n === 'v') inV = false;
      else if (n === 't') inT = false;
      else if (n === 'c' && cell) {
        const c = cell;
        cell = null;
        let shown = value;
        if (c.type === 's') shown = shared[Number(value)] ?? '';
        else if (c.type === 'b') shown = value === '1' ? 'TRUE' : value === '' ? '' : 'FALSE';
        else if (c.type === 'e') shown = '';
        else if (c.type === 'n' && value !== '' && dateStyle.has(c.style)) shown = serialDate(Number(value)) ?? value;
        if (c.hasFormula && value === '') formulasWithoutValue += 1;
        if (shown !== '') put(c.row, c.col, shown);
        if (struckStyle.has(c.style) && shown !== '') {
          const s = struck.get(c.row) ?? new Set<number>();
          s.add(c.col);
          struck.set(c.row, s);
        }
      }
    },
  });
  // Q5 (Q-A1): a merge down a column fills each cell below with its value; a merge across columns is a title or a note,
  // and its value stays in its first cell.
  for (const m of merges) {
    if (m.c1 !== m.c2) continue;
    const v = grid.get(m.r1)?.[m.c1];
    if (v === undefined || v === '') continue;
    for (let r = m.r1 + 1; r <= m.r2; r++) put(r, m.c1, v);
  }
  const rows: SourceRow[] = [...grid.entries()]
    .sort(([a], [b]) => a - b)
    .filter(([, cells]) => !isBlankRow(cells))
    .map(([n, cells]) => ({ n, cells: [...cells] }));
  if (rows.length > limits.maxRows) throw new ReadError('import.file.too_many_rows');
  return { name, hidden, rows, formulasWithoutValue, struck };
}
