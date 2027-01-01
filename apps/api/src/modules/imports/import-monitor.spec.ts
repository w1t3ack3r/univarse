// Spec 0051 Q21, Q22: the words and codes the console shows for imports are the ones the importers' own code uses.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IMPORT_FAILURE_TEXT, IMPORT_FAILURES, IMPORTER_LABELS, importFailure } from '@univarse/contracts';
import { describe, expect, it } from 'vitest';
import { READ_ERRORS } from './read/sheet.js';

const MODULES = fileURLToPath(new URL('../', import.meta.url));
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return sources(p);
    return p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
  });

describe('what the import monitor says', () => {
  it('names every importer the API has, and no other', () => {
    const keys = sources(MODULES)
      .filter((p) => p.endsWith('.importer.ts'))
      .flatMap((p) => [...readFileSync(p, 'utf8').matchAll(/^ {2}readonly key = '([a-z_.]+)';/gm)].map((m) => m[1]));
    expect(keys.length).toBeGreaterThanOrEqual(5); // the scan itself still finds them
    expect(Object.keys(IMPORTER_LABELS).sort()).toEqual([...keys].sort());
  });

  it('knows every code an import can fail with, and no other', () => {
    const runner = readFileSync(join(MODULES, 'imports', 'import-runner.ts'), 'utf8');
    const written = [...runner.matchAll(/failure: '(import\.[a-z_.]+)'/g), ...runner.matchAll(/new CommitterRefused\(\s*'(import\.[a-z_.]+)'/g)].map((m) => m[1] ?? '');
    expect(new Set(written).size).toBe(4); // the scan itself still finds them
    expect([...IMPORT_FAILURES].sort()).toEqual([...new Set([...written, ...READ_ERRORS])].sort());
    expect(Object.keys(IMPORT_FAILURE_TEXT).sort()).toEqual([...IMPORT_FAILURES].sort());
  });

  it('passes on one of its codes, and nothing else that reached the field', () => {
    for (const c of IMPORT_FAILURES) expect(importFailure(c)).toBe(c);
    for (const c of [null, '', 'import.csv', 'units.csv', 'duplicate key value violates "x"', 'toString']) expect(importFailure(c)).toBe('import.failed');
  });
});
