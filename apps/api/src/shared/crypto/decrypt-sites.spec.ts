// Spec 0050 Q11, B7: every place in the API that decrypts anything, by name. A payment provider's key is read by the key
// sweep (re-encrypting) and the restore check, and by nothing else: a new reader fails here until it's reviewed and named.
import type * as TS from 'typescript';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { EXCLUDED_TABLES, EXPORTED_TABLES } from '../../modules/exports/export-catalogue.js';
import { API_DIR, apiProgram, productionFiles } from '../../testing/program.js';

const ts = createRequire(import.meta.url)('typescript') as typeof TS;
const SRC = join(API_DIR, 'src');
const FIX = join(SRC, '__decrypt_fixtures__');

const enclosing = (n: TS.Node): string => {
  for (let cur: TS.Node = n; !ts.isSourceFile(cur); cur = cur.parent) if ((ts.isMethodDeclaration(cur) || ts.isFunctionDeclaration(cur)) && cur.name) return cur.name.getText();
  return '<top level>';
};

/** Every mention of FieldCrypto's `decrypt` (called, aliased, by element or destructured), and of integration_secret's value. */
function sites(program: TS.Program, files: readonly TS.SourceFile[]) {
  const checker = program.getTypeChecker();
  const isCrypto = (n: TS.Node) => checker.getTypeAtLocation(n).getSymbol()?.getName() === 'FieldCrypto';
  const decrypts: string[] = [];
  const values: string[] = [];
  for (const sf of files) {
    const at = (n: TS.Node) => `${relative(SRC, sf.fileName).replace(/\\/g, '/')} ${enclosing(n)}`;
    const visit = (n: TS.Node): void => {
      if (ts.isPropertyAccessExpression(n) && n.name.text === 'decrypt' && isCrypto(n.expression)) decrypts.push(at(n));
      if (ts.isElementAccessExpression(n) && isCrypto(n.expression)) decrypts.push(`${at(n)} (by element)`);
      if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name) && n.initializer && isCrypto(n.initializer)) decrypts.push(`${at(n)} (destructured)`);
      if ((ts.isIdentifier(n) && n.text === 'valueEnc') || ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && n.text.includes('value_enc'))) values.push(at(n));
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { decrypts: decrypts.sort(), values: [...new Set(values)].sort() };
}

let program: TS.Program;
beforeAll(() => {
  const head = `import { FieldCrypto } from '@univarse/crypto';\n`;
  program = apiProgram({
    [join(FIX, 'reader.ts')]: `${head}export async function reader(c: FieldCrypto) { return c.decrypt('t', 'v', 'a'); }`,
    [join(FIX, 'alias.ts')]: `${head}export function alias(c: FieldCrypto) { return c.decrypt.bind(c); }`,
    [join(FIX, 'element.ts')]: `${head}export function element(c: FieldCrypto) { return c['decrypt']('t', 'v', 'a'); }`,
    [join(FIX, 'destructured.ts')]: `${head}export function destructured(c: FieldCrypto) { const { decrypt } = c; return decrypt; }`,
  });
}, 120_000);

describe('[0050 B7] what decrypts', { timeout: 60_000 }, () => {
  it('nothing new decrypts, and only the key sweep and the restore check are given a provider’s key', () => {
    const r = sites(program, productionFiles(program));
    expect(r.decrypts).toEqual([
      'cli/backup-checks.ts verifyDecrypt',
      'modules/exports/export-builder.ts build',
      'modules/exports/export-builder.ts table',
      'modules/identity/contact.service.ts addressOf',
      'modules/identity/contact.service.ts status',
      'modules/identity/contact.service.ts undo',
      'modules/identity/mfa.service.ts checkSecondFactor',
      'modules/identity/mfa.service.ts confirmEnrolment',
      'shared/outbox/outbox-worker.ts deliver',
    ]);
    // Written by the service (never selected), and read only through the sweep's and the restore check's column list.
    expect(r.values).toEqual(['modules/integrations/integrations.service.ts put', 'shared/crypto/encrypted-columns.ts <top level>', 'shared/crypto/encrypted-columns.ts lockStale', 'shared/crypto/encrypted-columns.ts sample']);
    // The export decrypts what its catalogue names: never this table, which it leaves out whole.
    expect([EXCLUDED_TABLES.integration_secret, EXPORTED_TABLES.some((t) => t.table === 'integration_secret')]).toEqual(['secret', false]);
  });

  it('a reader written any of these ways is seen', () => {
    const fixtures = program.getSourceFiles().filter((sf) => sf.fileName.replace(/\\/g, '/').includes('/__decrypt_fixtures__/'));
    expect(sites(program, fixtures).decrypts).toEqual([
      '__decrypt_fixtures__/alias.ts alias',
      '__decrypt_fixtures__/destructured.ts destructured (destructured)',
      '__decrypt_fixtures__/element.ts element (by element)',
      '__decrypt_fixtures__/reader.ts reader',
    ]);
  });
});
