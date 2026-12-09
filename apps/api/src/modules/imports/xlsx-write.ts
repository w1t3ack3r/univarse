// Spec 0043 Q-B1: the UniVarse template, written as a small XLSX of our own (on zip.js, ADR-037), so an institution's
// IT Admin fills in a sheet made for UniVarse instead of reshaping a messy one. Only what the template needs: inline
// strings (never formulas, so a value can't run when it's opened), a few styles, column widths, a frozen heading row,
// and list validation from a range on another sheet. Values are escaped, and characters XML can't hold are dropped.
import { configure, TextReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';

configure({ useWebWorkers: false });

export const XLSX_STYLE = { plain: 0, heading: 1, title: 2, wrap: 3, hint: 4 } as const;
export type XlsxStyle = (typeof XLSX_STYLE)[keyof typeof XLSX_STYLE];

export interface XlsxCell {
  readonly v: string;
  readonly s?: XlsxStyle;
}

export interface XlsxSheet {
  /** 1 to 31 characters, none of []:*?/\ (Excel's rule). */
  readonly name: string;
  /** Column widths, in characters. */
  readonly widths?: readonly number[];
  readonly rows: readonly (readonly (string | XlsxCell)[])[];
  /** Keep the first row in view when scrolling. */
  readonly freezeFirstRow?: boolean;
  /**
   * A drop-down on a column, from a range of another sheet: `column` is 0-based; rows 2..lastRow. `orType`: the cell also
   * takes what isn't on the list (several entries, another title); otherwise Excel refuses it.
   */
  readonly lists?: readonly { readonly column: number; readonly lastRow: number; readonly source: { readonly sheet: string; readonly column: number; readonly from: number; readonly to: number }; readonly prompt?: string; readonly orType?: boolean }[];
}

const SHEET_NAME = /^[^[\]:*?/\\]{1,31}$/;
// XML 1.0's characters: tab, LF, CR and U+0020 upward, without lone surrogates or U+FFFE/U+FFFF.
const NOT_XML = /[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu;

export function xmlText(s: string): string {
  return s.replace(NOT_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A 0-based column's letters: 0 → A, 25 → Z, 26 → AA. */
export function columnName(i: number): string {
  let n = i + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const quotedSheet = (name: string) => `'${name.replace(/'/g, "''")}'`;

function sheetXml(sheet: XlsxSheet): string {
  const views = sheet.freezeFirstRow
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>'
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
  const cols = sheet.widths?.length
    ? `<cols>${sheet.widths.map((w, i) => `<col min="${String(i + 1)}" max="${String(i + 1)}" width="${String(w)}" customWidth="1"/>`).join('')}</cols>`
    : '';
  const rows = sheet.rows
    .map((row, r) => {
      const cells = row
        .map((c, col) => {
          const cell = typeof c === 'string' ? { v: c } : c;
          if (cell.v === '' && !cell.s) return '';
          const style = cell.s ? ` s="${String(cell.s)}"` : '';
          return `<c r="${columnName(col)}${String(r + 1)}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlText(cell.v)}</t></is></c>`;
        })
        .join('');
      return `<row r="${String(r + 1)}">${cells}</row>`;
    })
    .join('');
  const lists = sheet.lists?.length
    ? `<dataValidations count="${String(sheet.lists.length)}">${sheet.lists
        .map((l) => {
          const col = columnName(l.column);
          const src = `${quotedSheet(l.source.sheet)}!$${columnName(l.source.column)}$${String(l.source.from)}:$${columnName(l.source.column)}$${String(l.source.to)}`;
          const prompt = l.prompt ? ` showInputMessage="1" prompt="${xmlText(l.prompt)}"` : '';
          const refuse = l.orType ? '' : ' showErrorMessage="1" errorTitle="Not on the list" error="Choose one of the institution’s entries from the list."';
          return `<dataValidation type="list" allowBlank="1"${refuse}${prompt} sqref="${col}2:${col}${String(l.lastRow)}"><formula1>${xmlText(src)}</formula1></dataValidation>`;
        })
        .join('')}</dataValidations>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${views}<sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${rows}</sheetData>${lists}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
}

// Styles: 0 plain; 1 a heading cell (bold white on the brand's deep green); 2 a title; 3 wrapped text; 4 a muted hint.
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="4"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="14"/><color rgb="FF485550"/><name val="Calibri"/><family val="2"/></font><font><i/><sz val="11"/><color rgb="FF5D6964"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF485550"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** The workbook's bytes. The first sheet opens first. */
export async function writeXlsx(sheets: readonly XlsxSheet[]): Promise<Buffer> {
  if (sheets.length === 0) throw new Error('a workbook needs a sheet');
  const names = new Set<string>();
  for (const s of sheets) {
    if (!SHEET_NAME.test(s.name) || names.has(s.name.toLowerCase())) throw new Error('a sheet name Excel would refuse');
    names.add(s.name.toLowerCase());
  }
  const n = sheets.map((_, i) => String(i + 1));
  const files: Record<string, string> = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${n.map((i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${xmlText(s.name)}" sheetId="${String(i + 1)}" r:id="rId${String(i + 1)}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${n.map((i) => `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i}.xml"/>`).join('')}<Relationship Id="rId${String(sheets.length + 1)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  sheets.forEach((s, i) => (files[`xl/worksheets/sheet${String(i + 1)}.xml`] = sheetXml(s)));
  const w = new ZipWriter(new Uint8ArrayWriter(), { level: 6 });
  for (const [path, content] of Object.entries(files)) await w.add(path, new TextReader(content));
  return Buffer.from(await w.close());
}
