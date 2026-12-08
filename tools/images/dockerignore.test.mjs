// docs/09 §2.1 rule 6: what never enters a build context. Run with `node --test tools/images/`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const ignored = new Set(
  readFileSync(new URL('../../.dockerignore', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#')),
);

test('secrets and local credentials stay out of every build context', () => {
  for (const path of [
    '.env',
    '.env.*',
    '**/*.pem',
    '**/*.key',
    '.vault-dev.json',
    '.pgbouncer',
    'infra/compose/seaweedfs/s3.json',
  ]) {
    assert.ok(ignored.has(path), `${path} is missing from .dockerignore`);
  }
  assert.ok(![...ignored].some((line) => line.startsWith('!')), 'nothing is let back in');
});

test("a release's own records and lock stay out, so a release reuses the compiled stages", () => {
  for (const path of ['releases', '**/next-env.d.ts'])
    assert.ok(ignored.has(path), `${path} is missing from .dockerignore`);
});
