// ADR-042: a tenant client refuses raw SQL and `$transaction`, at compile time (the type) and at run time (a cast).
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTenantShardClient, forTenant, TENANT_CLIENT_REFUSES, TenantClientMisuse, type TenantClient } from './tenant.js';

// Never called: `pnpm typecheck` checks these lines. Each `@ts-expect-error` fails the check if its member ever becomes
// reachable on a tenant client again.
export function compileTimeChecks(db: TenantClient): unknown[] {
  return [
    // @ts-expect-error raw SQL runs without the tenant
    db.$queryRaw`SELECT 1`,
    // @ts-expect-error raw SQL runs without the tenant
    db.$queryRawUnsafe('SELECT 1'),
    // @ts-expect-error raw SQL runs without the tenant
    db.$executeRaw`SELECT 1`,
    // @ts-expect-error raw SQL runs without the tenant
    db.$executeRawUnsafe('SELECT 1'),
    // @ts-expect-error the transaction has no tenant, and isn't atomic for the models inside it
    db.$transaction([]),
    // Model operations stay as they were.
    db.userAccount.findMany({ take: 1 }),
  ];
}

describe('a tenant client', () => {
  // Prisma connects only when a query runs: nothing here reaches a database.
  const db = forTenant(createTenantShardClient('postgresql://nobody@127.0.0.1:1/none'), randomUUID());

  // Called past the type, as a cast would: each throws before any SQL could run (nothing here reaches a database).
  const loose = db as unknown as Record<(typeof TENANT_CLIENT_REFUSES)[number], (...a: unknown[]) => unknown>;
  const calls: Record<(typeof TENANT_CLIENT_REFUSES)[number], () => unknown> = {
    $queryRaw: () => loose.$queryRaw`SELECT 1`,
    $queryRawUnsafe: () => loose.$queryRawUnsafe('SELECT 1'),
    $executeRaw: () => loose.$executeRaw`SELECT 1`,
    $executeRawUnsafe: () => loose.$executeRawUnsafe('SELECT 1'),
    $transaction: () => loose.$transaction(() => Promise.resolve(1)),
  };
  it.each(TENANT_CLIENT_REFUSES)('refuses %s, even called through a cast, and says what to use instead', async (member) => {
    const run = () => Promise.resolve().then(() => calls[member]());
    await expect(run()).rejects.toThrow(TenantClientMisuse);
    await expect(run()).rejects.toThrow(/use withTenantTx for raw SQL and transactions/);
  });

  it('still offers its models and the client’s own methods', () => {
    expect(typeof db.userAccount.findMany).toBe('function');
    expect(typeof db.$disconnect).toBe('function');
  });

  it('refuses a malformed tenant id before any client is made', () => {
    expect(() => forTenant(createTenantShardClient('postgresql://nobody@127.0.0.1:1/none'), 'not-a-uuid')).toThrow('Invalid tenant id');
  });
});
