/**
 * Spec 0020 A2: what the keys command prints. Its readers (the destruction job, a backup's facts, a rehearsal's checks)
 * take the last line of stdout as the answer, and the last line of stderr as a failed run's reason. The compiled command
 * runs here with a warning that is certain to come after both, logged once its context has closed.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const API = fileURLToPath(new URL('../../', import.meta.url));
const LATE = 'a warning after everything else';

/** Loaded before the command: closing the context then logs a warning, always, through Nest's own logger. */
const lateWarning = `data:text/javascript,${encodeURIComponent(`
  import { createRequire } from 'node:module';
  const require = createRequire(process.cwd() + '/package.json');
  const { Logger } = require('@nestjs/common');
  const { NestApplicationContext } = require('@nestjs/core');
  const close = NestApplicationContext.prototype.close;
  NestApplicationContext.prototype.close = async function (...args) {
    await close.apply(this, args);
    new Logger('Late').warn(${JSON.stringify(LATE)});
  };
`)}`;

function keys(...args: string[]) {
  const r = spawnSync(process.execPath, ['--import', lateWarning, 'dist/cli/keys.js', ...args], { cwd: API, env: { ...process.env, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 60_000 });
  const lines = (s: string) => s.trim().split('\n').filter(Boolean);
  return { status: r.status, stdout: lines(r.stdout), stderr: lines(r.stderr) };
}

describe('the keys command’s output', () => {
  it('stdout is the answer alone; a warning logged after it goes to stderr', () => {
    const r = keys('destroy-check', 'no-such-institution');
    expect(r.stdout.map((l) => JSON.parse(l) as unknown)).toEqual([{ tenant: 'no-such-institution', eligible: false, why: 'no_tenant' }]);
    expect(r.stderr.join('\n')).toContain(LATE);
    expect(r.status).toBe(1);
  });

  it('a failed run ends stderr with its reason, after anything logged while closing', () => {
    const r = keys('no-such-command');
    expect(r.status).toBe(1);
    expect(r.stdout).toEqual([]);
    expect(r.stderr.join('\n')).toContain(LATE);
    expect(r.stderr.at(-1)).toMatch(/^usage: keys </);
  });
});
