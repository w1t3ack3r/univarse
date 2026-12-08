// A scratch tenant database for a migration's test: made by the migrator (which may create databases in development), and
// migrated step by step, so an institution can be written as one release left it before the next release's migration runs.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const TENANT_PRISMA = fileURLToPath(new URL('../../../../packages/db/prisma/tenant', import.meta.url));
const PRISMA_CLI = createRequire(join(TENANT_PRISMA, '..', '..', 'package.json')).resolve('prisma/build/index.js');

async function run<T extends pg.QueryResultRow>(url: string, tenantId: string | null, text: string, values: unknown[]): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    if (tenantId === null) return (await c.query<T>(text, values)).rows;
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const rows = (await c.query<T>(text, values)).rows;
    await c.query('COMMIT');
    return rows;
  } finally {
    await c.end();
  }
}

export class ScratchDatabase {
  private readonly name = `univarse_t_${randomBytes(6).toString('hex')}`;
  private readonly dir = mkdtempSync(join(tmpdir(), 'uv-migration-'));
  private readonly config = join(this.dir, 'tenant.config.mjs');
  private readonly url: string;
  private created = false;

  constructor(private readonly migratorUrl: string) {
    this.url = migratorUrl.replace(/\/univarse_pool_01(?=$|\?)/, `/${this.name}`);
    if (this.url === migratorUrl) throw new Error('TENANT_POOL_01_MIGRATOR_URL must name univarse_pool_01');
  }

  /** The database, with the migrations `which` picks (and Prisma's lock file) deployed. */
  async create(which: (name: string) => boolean): Promise<void> {
    writeFileSync(
      this.config,
      `export default { schema: ${JSON.stringify(join(TENANT_PRISMA, 'schema.prisma'))}, migrations: { path: ${JSON.stringify(join(this.dir, 'migrations'))} }, datasource: { url: process.env.TENANT_MIGRATE_URL } };\n`,
    );
    await run(this.migratorUrl, null, `CREATE DATABASE ${this.name} TEMPLATE template0`, []);
    this.created = true;
    this.deploy((name) => name.endsWith('.toml') || which(name));
  }

  /** Adds the migrations `which` picks to those already there, and deploys them, as a release does. */
  deploy(which: (name: string) => boolean): void {
    for (const name of readdirSync(join(TENANT_PRISMA, 'migrations')).filter(which)) cpSync(join(TENANT_PRISMA, 'migrations', name), join(this.dir, 'migrations', name), { recursive: true });
    const r = spawnSync(process.execPath, [PRISMA_CLI, 'migrate', 'deploy', '--config', this.config], {
      env: { ...process.env, TENANT_MIGRATE_URL: this.url, CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' },
      encoding: 'utf8',
    });
    if (r.status !== 0) throw new Error(`migrate deploy failed: ${r.stdout}\n${r.stderr}`);
  }

  sql<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
    return run<T>(this.url, null, text, values);
  }

  /** Statements under one institution's context, as the migrator (RLS is forced on the owner too). */
  asTenant<T extends pg.QueryResultRow = pg.QueryResultRow>(tenantId: string, text: string, values: unknown[] = []): Promise<T[]> {
    return run<T>(this.url, tenantId, text, values);
  }

  /**
   * Drops the database. Not `WITH (FORCE)`: that ends every other session in it, and the migrator (no superuser) may not
   * end one it doesn't own, such as an autovacuum worker started by the migration's writes (42501 in CI). A plain DROP has
   * autovacuum stop by itself, and refuses (55006) only while another session is still connected: retried.
   */
  async drop(): Promise<void> {
    rmSync(this.dir, { recursive: true, force: true });
    for (let attempt = 1; this.created; attempt += 1) {
      try {
        await run(this.migratorUrl, null, `DROP DATABASE IF EXISTS ${this.name}`, []);
        return;
      } catch (e) {
        if ((e as { code?: string }).code !== '55006' || attempt === 10) throw e;
        await new Promise((r) => setTimeout(r, 1_000));
      }
    }
  }
}
