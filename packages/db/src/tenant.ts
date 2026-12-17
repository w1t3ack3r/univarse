// Tenant-scoped database access (docs/02 §7.2, docs/07 §3.2).
// This is the ONLY sanctioned way to touch tenant data. Every operation runs in a
// transaction whose first statement sets `app.tenant_id`, which RLS policies read.
import { TRANSACTION_OPTIONS, utcAdapter } from './pool.js';
import { PrismaClient } from './generated/tenant/client.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertTenantId(tenantId: string): void {
  if (!UUID_RE.test(tenantId)) throw new Error('Invalid tenant id');
}

/** Raw client for one shard. Never use it for data access directly — wrap it with forTenant/withTenantTx. */
export function createTenantShardClient(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: utcAdapter(connectionString), transactionOptions: TRANSACTION_OPTIONS });
}

export type TenantShardClient = PrismaClient;

/**
 * What a tenant client refuses (ADR-042). Its model operations each set the tenant in their own transaction, but these
 * don't: raw SQL runs without `app.tenant_id`, so forced RLS shows it no rows and it silently reads or changes nothing;
 * and in `$transaction` the tenant isn't set either, while each model operation inside still runs in a transaction of its
 * own, so the "transaction" isn't atomic. Raw SQL and multi-statement work go through `withTenantTx`.
 */
export const TENANT_CLIENT_REFUSES = ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe', '$transaction'] as const;

/** Thrown when code calls, past the type, what a tenant client refuses. */
export class TenantClientMisuse extends Error {
  constructor(member: string) {
    super(`forTenant(...).${member} would run without the tenant: use withTenantTx for raw SQL and transactions`);
    this.name = 'TenantClientMisuse';
  }
}

function scoped(shard: TenantShardClient, tenantId: string) {
  const refuse = (member: string) => (): never => {
    throw new TenantClientMisuse(member);
  };
  return shard.$extends({
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          const [, result] = await shard.$transaction([
            shard.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`,
            query(args),
          ]);
          return result;
        },
      },
      // Reached past the type (a cast), they throw rather than run without the tenant.
      $queryRaw: refuse('$queryRaw'),
      $queryRawUnsafe: refuse('$queryRawUnsafe'),
      $executeRaw: refuse('$executeRaw'),
      $executeRawUnsafe: refuse('$executeRawUnsafe'),
    },
    client: { $transaction: refuse('$transaction') },
  });
}

/** A tenant's client: its models, each operation tenant-scoped; never raw SQL or `$transaction` (ADR-042). */
export type TenantClient = Omit<ReturnType<typeof scoped>, (typeof TENANT_CLIENT_REFUSES)[number]>;

/**
 * Returns a client where every single model operation is executed as
 * `BEGIN; SELECT set_config('app.tenant_id', $1, true); <op>; COMMIT`.
 *
 * Model operations only (ADR-042): raw SQL and `$transaction` are absent from its type, and calling them anyway (a cast)
 * throws `TenantClientMisuse`. Raw SQL and multi-statement work go through `withTenantTx`, whose transaction has the
 * tenant set, transaction-locally, before the callback runs. RLS stays the enforcement; this only stops code that would
 * silently do nothing.
 */
export function forTenant(shard: TenantShardClient, tenantId: string): TenantClient {
  assertTenantId(tenantId);
  return scoped(shard, tenantId);
}

export type TenantTx = Parameters<Parameters<TenantShardClient['$transaction']>[0]>[0];

/**
 * The longest a tenant transaction may run unless a caller asks for less. Spec 0020 D15 relies on it: every writer of
 * an encrypted column encrypts inside its writing transaction, so none can commit later than this after reading the
 * active key version.
 */
export const TENANT_TX_TIMEOUT_MS = 10_000;

export interface TenantTxOptions {
  readonly timeoutMs?: number;
  /** Spec 0038 Q-B6: a read that must see one moment (the export's snapshot). Default: the database's (READ COMMITTED). */
  readonly isolationLevel?: 'RepeatableRead';
}

/** Interactive transaction bound to a tenant — use for multi-statement use cases. */
export async function withTenantTx<T>(
  shard: TenantShardClient,
  tenantId: string,
  fn: (tx: TenantTx) => Promise<T>,
  options?: TenantTxOptions,
): Promise<T> {
  assertTenantId(tenantId);
  return shard.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx);
    },
    { timeout: options?.timeoutMs ?? TENANT_TX_TIMEOUT_MS, ...(options?.isolationLevel ? { isolationLevel: options.isolationLevel } : {}) },
  );
}
