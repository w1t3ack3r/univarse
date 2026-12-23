/**
 * ADR-042: the tenant client's boundary, against the real pool shard as the APP role (univarse_app, NOBYPASSRLS). Raw SQL
 * and `$transaction` are refused on a tenant client; `withTenantTx` runs raw SQL with the tenant set transaction-locally;
 * nothing crosses between two tenants; and without the tenant, RLS shows nothing.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenantShardClient, forTenant, TenantClientMisuse, withTenantTx, type TenantShardClient } from '../src/tenant.js';
import { loadRootEnv, requireEnv } from '../scripts/env.js';

loadRootEnv();
const url = requireEnv('TENANT_POOL_01_DATABASE_URL');

const A = randomUUID();
const B = randomUUID();
const NAME = `ADR042/${randomUUID().slice(0, 8)}`;
let shard: TenantShardClient;

const count = (rows: { n: number }[]) => rows[0]?.n ?? -1;

beforeAll(async () => {
  shard = createTenantShardClient(url);
  await forTenant(shard, A).userAccount.create({ data: { tenantId: A, username: NAME, displayName: 'Tenant A' } });
  await forTenant(shard, B).userAccount.create({ data: { tenantId: B, username: NAME, displayName: 'Tenant B' } });
});

afterAll(async () => {
  await forTenant(shard, A).userAccount.deleteMany({ where: { username: NAME } });
  await forTenant(shard, B).userAccount.deleteMany({ where: { username: NAME } });
  await shard.$disconnect();
});

describe('the tenant client boundary (ADR-042)', () => {
  it('runs as the app role, which RLS binds', async () => {
    const [me] = await shard.$queryRaw<{ role: string; bypass: boolean }[]>`SELECT current_user AS role, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass`;
    expect(me).toEqual({ role: 'univarse_app', bypass: false });
  });

  it('a tenant client refuses raw SQL and $transaction, and its models are scoped', async () => {
    const a = forTenant(shard, A);
    const loose = a as unknown as { $queryRaw: (q: TemplateStringsArray) => Promise<unknown>; $transaction: (f: () => Promise<number>) => Promise<number> };
    await expect(loose.$queryRaw`SELECT count(*) FROM user_account`).rejects.toThrow(TenantClientMisuse);
    await expect(Promise.resolve().then(() => loose.$transaction(() => Promise.resolve(1)))).rejects.toThrow(TenantClientMisuse);
    expect((await a.userAccount.findMany({ where: { username: NAME } })).map((u) => u.displayName)).toEqual(['Tenant A']);
  });

  it('withTenantTx runs raw SQL with the tenant set, transaction-locally, before the callback', async () => {
    const seen = await withTenantTx(shard, A, async (tx) => ({
      tenant: (await tx.$queryRaw<{ t: string }[]>`SELECT current_setting('app.tenant_id', true) AS t`)[0]?.t,
      mine: count(await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM user_account WHERE username = ${NAME}`),
      names: (await tx.$queryRaw<{ display_name: string }[]>`SELECT display_name FROM user_account WHERE username = ${NAME}`).map((r) => r.display_name),
    }));
    expect(seen).toMatchObject({ tenant: A, mine: 1, names: ['Tenant A'] });
  });

  it('the tenant does not outlive its transaction: the pooled connection is clean afterwards', async () => {
    for (let i = 0; i < 5; i++) {
      await withTenantTx(shard, i % 2 === 0 ? A : B, (tx) => tx.$queryRaw`SELECT 1`);
      const [after] = await shard.$queryRaw<{ t: string | null }[]>`SELECT current_setting('app.tenant_id', true) AS t`;
      expect(after?.t ?? '').toBe('');
    }
  });

  it('nothing crosses between two tenants: B’s rows are invisible to A’s raw SQL, and A cannot write as B', async () => {
    const crossed = await withTenantTx(shard, A, async (tx) => count(await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM user_account WHERE tenant_id = ${B}::uuid`));
    expect(crossed).toBe(0);
    await expect(
      withTenantTx(shard, A, (tx) => tx.$executeRaw`INSERT INTO user_account (id, tenant_id, username, display_name) VALUES (${randomUUID()}::uuid, ${B}::uuid, ${`${NAME}-x`}, 'Forged')`),
    ).rejects.toThrow(/row-level security/i);
    const changedB = await withTenantTx(shard, A, (tx) => tx.$executeRaw`UPDATE user_account SET display_name = 'Hijacked' WHERE tenant_id = ${B}::uuid`);
    expect(changedB).toBe(0);
    expect((await forTenant(shard, B).userAccount.findMany({ where: { username: NAME } })).map((u) => u.displayName)).toEqual(['Tenant B']);
  });

  it('without the tenant, RLS shows nothing and changes nothing (the silent failure ADR-042 closes off)', async () => {
    expect(count(await shard.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM user_account WHERE username = ${NAME}`)).toBe(0);
    expect(await shard.$executeRaw`UPDATE user_account SET display_name = 'Nobody' WHERE username = ${NAME}`).toBe(0);
    expect((await forTenant(shard, A).userAccount.findMany({ where: { username: NAME } })).map((u) => u.displayName)).toEqual(['Tenant A']);
  });
});
