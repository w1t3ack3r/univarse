import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { dropDatabases } from './drop-databases.js';

const rootEnv = new URL('../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const MIGRATOR = process.env.TENANT_POOL_01_MIGRATOR_URL ?? '';
const at = (database: string) => MIGRATOR.replace(/\/univarse_pool_01(?=$|\?)/, `/${database}`);
const made: string[] = [];

async function connected(url: string) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  return c;
}
async function query<T extends pg.QueryResultRow>(text: string, values: unknown[] = []) {
  const c = await connected(MIGRATOR);
  try {
    return (await c.query<T>(text, values)).rows;
  } finally {
    await c.end();
  }
}
async function make() {
  const name = `univarse_t_${randomBytes(6).toString('hex')}`;
  await query(`CREATE DATABASE ${name} TEMPLATE template0`);
  made.push(name);
  return name;
}
const left = async (names: string[]) => (await query<{ datname: string }>('SELECT datname FROM pg_database WHERE datname = ANY($1::text[])', [names])).map((r) => r.datname);

afterAll(() => dropDatabases(MIGRATOR, made));

describe('dropping the databases a test made', () => {
  it('ends nobody’s session: a database in use is reported, and the others still go', async () => {
    const [busy, free] = [await make(), await make()];
    const session = await connected(at(busy));
    try {
      await expect(dropDatabases(MIGRATOR, [busy, free], 1)).rejects.toThrow(busy);
      expect(await left([busy, free])).toEqual([busy]);
      expect((await session.query<{ n: number }>('SELECT 1 AS n')).rows).toEqual([{ n: 1 }]);
    } finally {
      await session.end();
    }
  });

  it('tries again once PostgreSQL has given up waiting for a session to end', async () => {
    const name = await make();
    const session = await connected(at(name));
    const dropping = dropDatabases(MIGRATOR, [name]);
    dropping.catch(() => undefined); // awaited below
    // One DROP waits 5 seconds by itself, then refuses.
    await new Promise((r) => setTimeout(r, 6_500));
    expect(await left([name])).toEqual([name]);
    await session.end();
    await dropping;
    expect(await left([name])).toEqual([]);
  });

  it('drops nothing that isn’t a test’s', async () => {
    await expect(dropDatabases(MIGRATOR, ['univarse_pool_01'])).rejects.toThrow('not a test');
  });
});
