// Spec 0046 X2 to X4: the COMPILED API, worker and platform API, each failing at a step of its start, exit 1 and log it as
// one JSON line, with no value from the environment. Needs `pnpm --filter @univarse/api build` (as OB11 does).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const API_DIR = fileURLToPath(new URL('../../', import.meta.url));
const rootEnv = new URL('../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const SECRET = 'not-a-real-secret-0046';
/** A production process's settings, reaching nothing: the key provider refuses before any connection is made. */
const PLAIN = {
  NODE_ENV: 'production',
  PLATFORM_DATABASE_URL: `postgresql://x:${SECRET}@127.0.0.1:1/p`,
  VALKEY_URL: 'redis://127.0.0.1:1',
  SESSION_PEPPER: Buffer.from(SECRET.repeat(2)).toString('base64'),
  KEY_PROVIDER: 'vault',
  VAULT_ADDR: 'http://127.0.0.1:1',
  VAULT_TOKEN: SECRET,
};

/** Only what the test gives, and what any process needs from the machine. */
function run(entry: 'main.js' | 'worker.js' | 'platform.js', env: NodeJS.ProcessEnv) {
  const machine = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const p = spawn(process.execPath, ['--enable-source-maps', '--import', './dist/otel.js', `dist/${entry}`], { cwd: API_DIR, env: { ...machine, ...env } });
    let out = '';
    let err = '';
    p.stdout.on('data', (c: Buffer) => (out += c.toString()));
    p.stderr.on('data', (c: Buffer) => (err += c.toString()));
    const late = setTimeout(() => p.kill('SIGKILL'), 45_000);
    p.on('close', (code) => {
      clearTimeout(late);
      resolve({ code, out, err });
    });
  });
}

const lines = (out: string) => out.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as { level: string; service: string; event: string | null; err?: { message: string } });
const failures = (out: string) => lines(out).filter((l) => l.event === 'startup.failed');

beforeAll(() => {
  expect(existsSync(`${API_DIR}dist/startup.js`) || existsSync(`${API_DIR}dist/shared/startup.js`), 'build the API first: pnpm --filter @univarse/api build').toBe(true);
});

describe('[spec 0046] the compiled processes exit when they can’t start', () => {
  it.each([
    ['main.js', 'api', {}],
    ['worker.js', 'worker', { PLATFORM_RELAY_URL: `postgresql://x:${SECRET}@127.0.0.1:1/r` }],
  ] as const)('[X3] %s, refused while the application is built: exit 1, one line', async (entry, service, extra) => {
    const r = await run(entry, { ...PLAIN, ...extra });
    expect(r.code, r.out + r.err).toBe(1);
    expect(failures(r.out)).toMatchObject([{ level: 'fatal', service, err: { message: expect.stringContaining('VAULT_ADDR must be https://') as string } }]);
    expect(r.out + r.err).not.toContain(SECRET);
  }, 60_000);

  it.each([
    ['main.js', 'api', 'VALKEY_URL'],
    ['worker.js', 'worker', 'VALKEY_URL'],
    ['platform.js', 'platform-api', 'PLATFORM_DATABASE_URL: set, but the platform API holds no tenant or app credential'],
  ] as const)('[X4] %s, with an invalid configuration: exit 1, one line naming the setting, and no raw stack', async (entry, service, names) => {
    const { VALKEY_URL: _missing, ...env } = PLAIN;
    const r = await run(entry, env);
    expect(r.code, r.out + r.err).toBe(1);
    expect(lines(r.out)).toHaveLength(1);
    expect(failures(r.out)).toMatchObject([{ level: 'fatal', service, err: { message: expect.stringContaining(names) as string } }]);
    expect(r.err).toBe('');
    expect(r.out).not.toContain(SECRET);
  }, 60_000);

  it('[X2] the API, when its port is taken: exit 1, one line', async () => {
    const taken = createServer();
    await new Promise<void>((r) => taken.listen(0, '127.0.0.1', r));
    try {
      const r = await run('main.js', { ...process.env, NODE_ENV: 'development', LOG_LEVEL: 'warn', HOST: '127.0.0.1', PORT: String((taken.address() as AddressInfo).port) });
      expect(r.code, r.err).toBe(1);
      expect(failures(r.out)).toMatchObject([{ service: 'api', err: { message: expect.stringContaining('EADDRINUSE') as string } }]);
    } finally {
      await new Promise((r) => taken.close(r));
    }
  }, 60_000);
});
