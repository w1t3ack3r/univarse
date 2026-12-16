// Q-B1: an importer's template workbook: the sheet to fill in, how to fill it in, and the institution's lists, which the
// first sheet's drop-downs read. Shared by the importers of every product (spec 0047's catalogue, spec 0048's curricula).
import { XLSX_STYLE, type XlsxCell, type XlsxSheet } from './xlsx-write.js';

export interface TemplateColumn {
  readonly heading: string;
  readonly width: number;
  /** The institution's entries for it, and what the cell's hint says. */
  readonly choices?: readonly string[];
  readonly prompt?: string;
  /** The cell also takes several entries, typed. */
  readonly orType?: boolean;
}

/** The sheet to fill in, how to, and the institution's lists, which the first sheet's drop-downs read. */
export function templateWorkbook(name: string, maxRows: number, columns: readonly TemplateColumn[], help: readonly string[]): XlsxSheet[] {
  const LISTS = 'Lists';
  const heading = (v: string): XlsxCell => ({ v, s: XLSX_STYLE.heading });
  const lists = columns.flatMap((c, column) => (c.choices && c.choices.length > 0 ? [{ ...c, choices: c.choices, column }] : []));
  const longest = Math.max(0, ...lists.map((l) => l.choices.length));
  return [
    {
      name,
      widths: columns.map((c) => c.width),
      freezeFirstRow: true,
      rows: [columns.map((c) => heading(c.heading))],
      lists: lists.map((l, i) => ({ column: l.column, lastRow: maxRows + 1, source: { sheet: LISTS, column: i, from: 2, to: l.choices.length + 1 }, prompt: l.prompt ?? '', orType: l.orType ?? false })),
    },
    {
      name: 'How to fill this in',
      widths: [110],
      rows: [[{ v: `How to fill in the ${name} sheet`, s: XLSX_STYLE.title }], ...help.map((v) => [{ v, s: XLSX_STYLE.wrap }])],
    },
    {
      name: LISTS,
      widths: lists.map(() => 28),
      freezeFirstRow: true,
      rows: [lists.map((l) => heading(l.heading)), ...Array.from({ length: longest }, (_, i) => lists.map((l) => l.choices[i] ?? ''))],
    },
  ];
}
