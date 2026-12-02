// Spec 0043 Q2, Q4, Q5, ADR-040: the readers. Every workbook here is built by the test (the pilot set stays local),
// shaped like the pilot's: title rows merged across, a faculty merged down its departments, blank and note rows, a
// hidden legacy sheet, formulas with and without a saved value, a date, a struck-through cell. And the attacks.
import { configure, TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';
import { decodeUtf8, parseCsv, readCsv } from './csv.js';
import { ReadError } from './sheet.js';
import { readXlsx, serialDate, ZIP_LIMITS } from './xlsx.js';

configure({ useWebWorkers: false });
const LIMITS = { maxRows: 5000 };
const enc = (s: string) => new TextEncoder().encode(s);

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`;
const RELS = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="ws" Target="worksheets/sheet2.xml"/></Relationships>`;
const WORKBOOK = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Academic Units" sheetId="1" r:id="rId1"/><sheet name="Old 2022" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>`;
const SHARED = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>PILOT UNIVERSITY</t></si><si><t>Faculty</t></si><si><t>Department</t></si><si><t>Code</t></si><si><t>Faculty of Science (SCI)</t></si><si><r><t>Computer </t></r><r><t>Science</t></r><rPh><t>ignored</t></rPh></si><si><t>Physics</t></si><si><t>*NOTE: computing moves in 2026/27</t></si><si><t>CSC</t></si><si><t>Old Unit</t></si></sst>`;
// Style 1: a date (built-in 14). Style 2: struck through (font 1).
const STYLES = `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/></font><font><strike/><sz val="11"/></font></fonts><cellXfs count="3"><xf numFmtId="0" fontId="0"/><xf numFmtId="14" fontId="0"/><xf numFmtId="0" fontId="1"/></cellXfs></styleSheet>`;
const SHEET1 = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c></row>
<row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" t="s"><v>2</v></c><c r="C3" t="s"><v>3</v></c><c r="D3"><f>TODAY()</f><v>46357</v></c></row>
<row r="4"><c r="A4" t="s"><v>4</v></c><c r="B4" t="s"><v>5</v></c><c r="C4" t="s"><v>8</v></c><c r="D4" s="1"><v>46357</v></c></row>
<row r="5"><c r="B5" t="s"><v>6</v></c><c r="C5" t="inlineStr"><is><t>PHY</t></is></c><c r="D5"><f>SUM(1,2)</f></c><c r="E5" t="b"><v>1</v></c></row>
<row r="6"><c r="A6" t="str"><v></v></c></row>
<row r="7"><c r="A7" t="s"><v>7</v></c></row>
<row r="8"><c r="B8" t="s" s="2"><v>9</v></c></row>
<row r="9"><c r="A9" t="s"><v>7</v></c></row>
</sheetData><mergeCells count="4"><mergeCell ref="A1:D1"/><mergeCell ref="A4:A5"/><mergeCell ref="A7:D7"/><mergeCell ref="A9:C10"/></mergeCells></worksheet>`;
const SHEET2 = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>9</v></c></row></sheetData></worksheet>`;

async function zip(files: Record<string, string | Uint8Array>, opts: { password?: string; level?: number } = {}): Promise<Uint8Array> {
  const w = new ZipWriter(new Uint8ArrayWriter(), { level: opts.level ?? 6, ...(opts.password ? { password: opts.password, encryptionStrength: 3 as const } : {}) });
  for (const [path, content] of Object.entries(files)) await w.add(path, typeof content === 'string' ? new TextReader(content) : new Uint8ArrayReader(content));
  return w.close();
}
const book = (over: Record<string, string | Uint8Array> = {}) =>
  zip({ '[Content_Types].xml': CONTENT_TYPES, 'xl/workbook.xml': WORKBOOK, 'xl/_rels/workbook.xml.rels': RELS, 'xl/sharedStrings.xml': SHARED, 'xl/styles.xml': STYLES, 'xl/worksheets/sheet1.xml': SHEET1, 'xl/worksheets/sheet2.xml': SHEET2, ...over });
const refused = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof ReadError ? e.code : `not a ReadError: ${String(e)}`;
  }
  return 'accepted';
};

describe('XLSX (Q4, Q5)', () => {
  it('reads cells as they show: shared and inline strings, rich text without its phonetic guide, a date, a boolean', async () => {
    const b = await readXlsx(await book(), LIMITS);
    expect(b.sheets.map((s) => [s.name, s.hidden])).toEqual([
      ['Academic Units', false],
      ['Old 2022', true],
    ]);
    const s = b.sheets[0];
    const row = (n: number) => s?.rows.find((r) => r.n === n)?.cells;
    expect(row(4)).toEqual(['Faculty of Science (SCI)', 'Computer Science', 'CSC', '2026-12-01']);
    expect(row(5)).toEqual(['Faculty of Science (SCI)', 'Physics', 'PHY', '', 'TRUE']);
  });

  it('fills a merge down its column, never across: a title and a note stay in their first cell', async () => {
    const s = (await readXlsx(await book(), LIMITS)).sheets[0];
    expect(s?.rows.find((r) => r.n === 1)?.cells).toEqual(['PILOT UNIVERSITY']);
    expect(s?.rows.find((r) => r.n === 7)?.cells).toEqual(['*NOTE: computing moves in 2026/27']);
    expect(s?.rows.find((r) => r.n === 5)?.cells[0]).toBe('Faculty of Science (SCI)');
    // A block merged across columns and down rows is a note too: the rows below it stay blank.
    expect(s?.rows.find((r) => r.n === 10)).toBeUndefined();
  });

  it('reads a formula by its saved value, never runs it, and counts one saved without a value', async () => {
    const s = (await readXlsx(await book(), LIMITS)).sheets[0];
    expect(s?.rows.find((r) => r.n === 3)?.cells[3]).toBe('46357');
    expect(s?.formulasWithoutValue).toBe(1);
  });

  it('leaves out blank rows, keeps row numbers as the person sees them, and marks struck-through cells', async () => {
    const s = (await readXlsx(await book(), LIMITS)).sheets[0];
    expect(s?.rows.map((r) => r.n)).toEqual([1, 3, 4, 5, 7, 8, 9]);
    expect([...(s?.struck.get(8) ?? [])]).toEqual([1]);
    expect(s?.struck.get(4)).toBeUndefined();
  });

  it('refuses a DOCTYPE (no entity can expand), a macro part, a macro-enabled type and a file that isn’t a workbook', async () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>&b;</t></si></sst>`;
    expect(await refused(readXlsx(await book({ 'xl/sharedStrings.xml': bomb }), LIMITS))).toBe('import.file.doctype');
    expect(await refused(readXlsx(await book({ 'xl/vbaProject.bin': new Uint8Array([1, 2, 3]) }), LIMITS))).toBe('import.file.macros');
    const macroTypes = CONTENT_TYPES.replace('sheet.main+xml', 'sheet.main+xml"/><Override PartName="/x" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml');
    expect(await refused(readXlsx(await book({ '[Content_Types].xml': macroTypes }), LIMITS))).toBe('import.file.macros');
    expect(await refused(readXlsx(await zip({ 'hello.txt': 'hi' }), LIMITS))).toBe('import.file.not_workbook');
    // Every workbook part, but declared as something else (a Word document).
    expect(await refused(readXlsx(await book({ '[Content_Types].xml': CONTENT_TYPES.replace('spreadsheetml.sheet.main+xml', 'wordprocessingml.document.main+xml') }), LIMITS))).toBe('import.file.not_workbook');
    // An old binary .xls (OLE2) named .xlsx.
    expect(await refused(readXlsx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]), LIMITS))).toBe('import.file.not_workbook');
    expect(await refused(readXlsx(await book({ 'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row>' }), LIMITS))).toBe('import.file.malformed');
  });

  it('refuses an archive past its limits before inflating it: too many entries, a compression bomb, an encrypted entry', async () => {
    const many: Record<string, string> = {};
    for (let i = 0; i <= ZIP_LIMITS.maxEntries; i++) many[`x/${String(i)}.txt`] = 'x';
    expect(await refused(readXlsx(await book(many), LIMITS))).toBe('import.file.zip_limits');
    expect(await refused(readXlsx(await book({ 'xl/media/zeros.bin': new Uint8Array(4 * 1024 * 1024) }), LIMITS))).toBe('import.file.zip_limits');
    expect(await refused(readXlsx(await book({}).then(() => zip({ '[Content_Types].xml': CONTENT_TYPES }, { password: 'not-a-real-secret' })), LIMITS))).toBe('import.file.encrypted');
  });

  it('refuses a sheet wider than a mapping can name, before padding a row to reach the far cell', async () => {
    const wide = SHEET2.replace('<c r="A1" t="s"><v>9</v></c>', '<c r="A1" t="s"><v>9</v></c><c r="XFD1" t="s"><v>9</v></c>');
    expect(await refused(readXlsx(await book({ 'xl/worksheets/sheet2.xml': wide }), LIMITS))).toBe('import.file.too_wide');
    expect(() => readCsv(enc(`${'x,'.repeat(256)}x
`), LIMITS)).toThrow('import.file.too_wide');
    expect(readCsv(enc(`${'x,'.repeat(255)}x
`), LIMITS).sheets[0]?.rows[0]?.cells).toHaveLength(256);
  });

  it('refuses more rows than the importer takes', async () => {
    expect(await refused(readXlsx(await book(), { maxRows: 3 }))).toBe('import.file.too_many_rows');
  });

  it('turns Excel’s serial days into dates, 1900’s missing leap day included', () => {
    expect(serialDate(1)).toBe('1900-01-01');
    expect(serialDate(59)).toBe('1900-02-28');
    expect(serialDate(61)).toBe('1900-03-01');
    expect(serialDate(46357)).toBe('2026-12-01');
    expect(serialDate(0)).toBeNull();
  });
});

describe('CSV (Q2)', () => {
  const rowsOf = (s: string) => {
    const out: string[][] = [];
    parseCsv(s, (r) => out.push(r));
    return out;
  };

  it('reads RFC 4180: quotes, doubled quotes, commas and line breaks inside quotes, any line ending', () => {
    expect(rowsOf('a,b\r\n"c, d","say ""hi"""\n"line\nbreak",e\rlast,row')).toEqual([
      ['a', 'b'],
      ['c, d', 'say "hi"'],
      ['line\nbreak', 'e'],
      ['last', 'row'],
    ]);
    expect(rowsOf('a,b\n')).toEqual([['a', 'b']]);
    expect(rowsOf('a,,\n')).toEqual([['a', '', '']]);
    // A quote inside an unquoted field is text.
    expect(rowsOf('5" floppy,x')).toEqual([['5" floppy', 'x']]);
  });

  it('takes UTF-8 with or without a BOM, and refuses anything else, or a NUL', () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc('Faculty,Code\r\n')]);
    expect(decodeUtf8(bom)).toBe('Faculty,Code\r\n');
    expect(() => decodeUtf8(new Uint8Array([0x46, 0xe9, 0x2c]))).toThrow(ReadError);
    expect(() => decodeUtf8(new Uint8Array([0x46, 0xe9, 0x2c]))).toThrow('import.file.not_utf8');
    expect(() => decodeUtf8(new Uint8Array([0x46, 0x00, 0x2c]))).toThrow('import.file.not_text');
  });

  it('is one sheet, its blank rows left out, row numbers as in the file, within the row limit', () => {
    const b = readCsv(enc('Faculty,Department\n\n,\nScience,Physics\n'), LIMITS);
    expect(b.sheets[0]?.rows).toEqual([
      { n: 1, cells: ['Faculty', 'Department'] },
      { n: 4, cells: ['Science', 'Physics'] },
    ]);
    expect(() => readCsv(enc('a\nb\nc\n'), { maxRows: 2 })).toThrow('import.file.too_many_rows');
  });
});
