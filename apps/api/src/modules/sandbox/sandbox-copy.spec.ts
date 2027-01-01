// Spec 0051 Q9: one file reads one institution to write another. This reads the code: every call that opens a tenant's
// database names whose it is, and a file that names two different ones is either the copy or listed here with its reason.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SETTINGS } from '@univarse/contracts';
import { describe, expect, it } from 'vitest';
import { copyId, idsIn, repoint, settingCopy } from './sandbox-copy.js';

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') && !/\.(spec|d)\.ts$/.test(e.name) ? [join(dir, e.name)] : []));

const CALL = /\b(?:shards|registry|this)\.(?:tx|forTenant)\(\s*([^,()]+(?:\([^()]*\))?)\s*,\s*([^,()]+)/g;
/** Whose database each call opens, as written (`sandbox.id`, `t.id`). */
const tenantsIn = (code: string): Set<string> => new Set([...code.matchAll(CALL)].map((m) => (m[2] ?? '').trim()));
/** `institution.id` with anything else in the same file is a copy; so is a sandbox's own id beside another's. */
const crosses = (code: string): boolean => {
  const named = tenantsIn(code);
  return named.size > 1 && [...named].some((n) => /institution|source|sandboxOf/i.test(n));
};

describe('[Q9] what crosses from one institution to another', () => {
  it('is the copy, and nothing else', () => {
    const found = files(SRC)
      .filter((f) => !relative(SRC, f).startsWith('testing'))
      .filter((f) => crosses(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f).replaceAll('\\', '/'));
    expect(found).toEqual(['modules/sandbox/sandbox-copy.ts']);
  });

  it('reads the institution only, never writes it: no transaction of its own does anything but read', () => {
    const code = readFileSync(join(SRC, 'modules/sandbox/sandbox-copy.ts'), 'utf8');
    const own = [...code.matchAll(/shards\.tx\(institution\.shardId, institution\.id, \(tx\) => (\w+)\(/g)].map((m) => m[1]);
    expect(own).toEqual(['readConfiguration', 'readRecords']);
    expect([...code.matchAll(/institution\.shardId/g)]).toHaveLength(own.length);
    const reading = code.slice(code.indexOf('// ─── Reading the institution'), code.indexOf('// ─── Writing the sandbox'));
    expect(reading.length).toBeGreaterThan(500);
    expect(reading).not.toMatch(/\.(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|insert\(/);
  });
});

describe('[Q8] a setting is copied', () => {
  const row = { key: 'imports.retentionDays', value: 14 };

  it('if the registry has it and its value is allowed', () => {
    expect(settingCopy(row)).toEqual([row]);
    expect(settingCopy({ ...row, value: 'fourteen' })).toEqual([]);
    expect(settingCopy({ ...row, key: 'retired.setting' })).toEqual([]);
    expect(settingCopy({ ...row, key: 'constructor' })).toEqual([]);
  });

  it('never if it’s sensitive', () => {
    expect(settingCopy(row, { ...SETTINGS, 'imports.retentionDays': { ...SETTINGS['imports.retentionDays'], sensitive: true } })).toEqual([]);
  });
});

describe('the ids of a copy', () => {
  const [a, b] = ['01890a5d-ac96-774b-bcce-b302099a8057', '01890a5d-ac96-774b-bcce-b302099a8058'];

  it('are the same every time, differ by sandbox and by row, and are valid UUIDs', () => {
    expect(copyId(a, b)).toBe(copyId(a, b.toUpperCase()));
    expect(new Set([copyId(a, b), copyId(b, a), copyId(a, a), copyId(b, b)]).size).toBe(4);
    expect(copyId(a, b)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('replace every id in a value, however deep, and nothing else', () => {
    const condition = { kind: 'ALL', of: [{ kind: 'PASSED', courseId: a }, { kind: 'ONE_OF', courseIds: [a, b] }, { kind: 'UNITS', units: 30 }], note: null };
    expect(repoint(condition, (id) => (id === a ? 'A' : 'B'))).toEqual({ kind: 'ALL', of: [{ kind: 'PASSED', courseId: 'A' }, { kind: 'ONE_OF', courseIds: ['A', 'B'] }, { kind: 'UNITS', units: 30 }], note: null });
    expect(idsIn(condition)).toEqual([a, a, b]);
  });
});
