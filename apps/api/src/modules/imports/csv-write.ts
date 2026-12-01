// Spec 0043 Q15: CSV written for people to open in a spreadsheet (the template, the error report). A cell that starts
// with =, +, -, @, a tab or a carriage return is written with a leading apostrophe, so it can't run as a formula
// when it's opened (OWASP's CSV injection guidance); every cell is quoted. UTF-8 with a BOM, so Excel reads it as such.

const FORMULA_START = /^[=+\-@\t\r]/;

export function neutralise(cell: string): string {
  return FORMULA_START.test(cell) ? `'${cell}` : cell;
}

const quote = (cell: string) => `"${neutralise(cell).replace(/"/g, '""')}"`;

export function toCsv(rows: readonly (readonly string[])[]): Buffer {
  const text = rows.map((r) => r.map(quote).join(',')).join('\r\n');
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${text}\r\n`, 'utf8')]);
}
