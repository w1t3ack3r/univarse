// Spec 0043 Q-B1, Q-B2: the template we write is read back by our own reader exactly, and a sheet is the template
// filled in only when its first row is the template's headings.
import { Uint8ArrayReader, ZipReader, TextWriter } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';
import { templateSheet } from './imports.service.js';
import { readXlsx } from './read/xlsx.js';
import { columnName, writeXlsx, XLSX_STYLE, xmlText } from './xlsx-write.js';

const LIMITS = { maxRows: 5000 };
const HEADINGS = ['Name', 'Code', 'Sits under', 'Type', 'Description'];

async function part(bytes: Buffer, path: string): Promise<string> {
  const z = new ZipReader(new Uint8ArrayReader(new Uint8Array(bytes)));
  const e = (await z.getEntries()).find((x) => x.filename === path);
  const text = e && !e.directory ? await e.getData(new TextWriter()) : '';
  await z.close();
  return text;
}

describe('the template workbook (Q-B1)', () => {
  it('reads back as written: sheets in order, headings, and values that would be formulas or markup stay text', async () => {
    const bytes = await writeXlsx([
      {
        name: 'Units',
        widths: [40, 12],
        freezeFirstRow: true,
        rows: [HEADINGS.map((v) => ({ v, s: XLSX_STYLE.heading })), ['=HYPERLINK("x")', 'A&B <c>', '', 'Département', 'Ọ̀ṣun 🎓']],
        lists: [{ column: 3, lastRow: 5001, source: { sheet: 'Unit types', column: 0, from: 2, to: 3 }, prompt: 'Choose' }],
      },
      { name: 'Unit types', rows: [['Type'], ['Faculty'], ['Department']] },
    ]);
    const book = await readXlsx(new Uint8Array(bytes), LIMITS);
    expect(book.sheets.map((s) => [s.name, s.hidden])).toEqual([
      ['Units', false],
      ['Unit types', false],
    ]);
    expect(book.sheets[0]?.rows.map((r) => r.cells)).toEqual([HEADINGS, ['=HYPERLINK("x")', 'A&B <c>', '', 'Département', 'Ọ̀ṣun 🎓']]);
    expect(book.sheets[0]?.formulasWithoutValue).toBe(0);
    const sheet1 = await part(bytes, 'xl/worksheets/sheet1.xml');
    expect(sheet1).not.toContain('<f>');
    expect(sheet1).toContain('state="frozen"');
    expect(sheet1).toContain(`<formula1>'Unit types'!$A$2:$A$3</formula1>`);
    expect(sheet1).toContain('sqref="D2:D5001"');
  });

  it('drops characters XML can’t hold, and refuses a sheet name Excel would', async () => {
    expect(xmlText('a\u0000b\u0007c￾d"')).toBe('abcd&quot;');
    expect(xmlText('🎓')).toBe('🎓');
    await expect(writeXlsx([{ name: 'Bad/name', rows: [] }])).rejects.toThrow();
    await expect(writeXlsx([{ name: 'x'.repeat(32), rows: [] }])).rejects.toThrow();
    await expect(writeXlsx([{ name: 'Same', rows: [] }, { name: 'same', rows: [] }])).rejects.toThrow();
    await expect(writeXlsx([])).rejects.toThrow();
  });

  it('names columns past Z', () => {
    expect([0, 3, 25, 26, 27, 51, 52, 701, 702].map(columnName)).toEqual(['A', 'D', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA']);
  });
});

describe('recognising the template filled in (Q-B2)', () => {
  const sheet = (cells: string[], over: { hidden?: boolean; n?: number } = {}) => ({ hidden: over.hidden ?? false, rows: [{ n: over.n ?? 1, cells }, { n: 2, cells: ['Faculty of Science'] }] });

  it('is the first visible sheet headed exactly so in row 1, case and spacing aside', () => {
    expect(templateSheet([sheet(HEADINGS)], HEADINGS)).toBe(0);
    expect(templateSheet([sheet(['x']), sheet([' name ', 'CODE', 'Sits  under', 'type', 'description', ''])], HEADINGS)).toBe(1);
  });

  it('isn’t when the headings differ, are reordered, are short, sit lower, or the sheet is hidden', () => {
    expect(templateSheet([sheet(['Name', 'Code', 'Parent', 'Type', 'Description'])], HEADINGS)).toBeNull();
    expect(templateSheet([sheet(['Code', 'Name', 'Sits under', 'Type', 'Description'])], HEADINGS)).toBeNull();
    expect(templateSheet([sheet(['Name', 'Code', 'Sits under', 'Type'])], HEADINGS)).toBeNull();
    expect(templateSheet([sheet([...HEADINGS, 'Extra'])], HEADINGS)).toBeNull();
    expect(templateSheet([sheet(HEADINGS, { n: 2 })], HEADINGS)).toBeNull();
    expect(templateSheet([sheet(HEADINGS, { hidden: true })], HEADINGS)).toBeNull();
    expect(templateSheet([], HEADINGS)).toBeNull();
  });
});
