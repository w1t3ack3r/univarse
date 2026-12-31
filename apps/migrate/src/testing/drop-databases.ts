import pg from 'pg';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Drops the databases a test made, each whatever happened to the others, then throws for any still there. Not
 * `WITH (FORCE)`: that ends every session in the database, and the migrator (no superuser) may not end one it doesn't own,
 * such as an autovacuum worker (42501). A plain DROP has autovacuum stop by itself, and refuses (55006) only if another
 * session is still connected after 5 seconds: retried, a second apart. The API's `ScratchDatabase.drop` does the same.
 */
export async function dropDatabases(migratorUrl: string, names: readonly string[], attempts = 10): Promise<void> {
  const failed: unknown[] = [];
  const c = new pg.Client({ connectionString: migratorUrl });
  await c.connect();
  try {
    for (const name of names) {
      if (!/^univarse_t_[a-z0-9]+$/.test(name)) throw new Error(`not a test's database: ${name}`);
      for (let attempt = 1; ; attempt += 1) {
        try {
          await c.query(`DROP DATABASE IF EXISTS ${name}`);
          break;
        } catch (e) {
          if ((e as { code?: string }).code !== '55006' || attempt >= attempts) {
            failed.push(e);
            break;
          }
          await wait(1_000);
        }
      }
    }
  } finally {
    await c.end();
  }
  if (failed.length) throw new AggregateError(failed, `${String(failed.length)} test database(s) not dropped: ${failed.map((e) => (e as Error).message).join('; ')}`);
}
