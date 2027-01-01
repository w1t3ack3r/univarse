// Spec 0039 Q7: choosing a pool, and reading what the database refused when a tenant's row went in. Shared by an
// institution's request and a training sandbox's (spec 0051 Q5).
import type { PlatformClient } from '@univarse/db';
import { choosePool } from '@univarse/domain';
import { ProblemError } from '../../shared/errors/problem.js';

export const provisioningUnavailable = (why = 'Provisioning is not set up') => new ProblemError(503, 'provisioning.unavailable', why);
export const noPoolRoom = () => new ProblemError(409, 'provisioning.no_pool_room', 'Every pool is full: add one before provisioning');

const errorText = (err: unknown) => {
  const e = err as { meta?: { message?: string }; message?: string };
  return `${e.meta?.message ?? ''} ${e.message ?? ''}`;
};

/** Spec 0039 Q7: the placement trigger's refusal (its fixed prefix, never a value), or null. */
export function placementOn(err: unknown): 'full' | 'not_open' | null {
  const text = errorText(err);
  if (text.includes('tenant_shard_full')) return 'full';
  if (text.includes('tenant_shard_not_open')) return 'not_open';
  return null;
}

/**
 * Which unique constraint a failed insert hit, by name. The inserts are raw (step 0's named columns), so Postgres's
 * 23505 arrives inside Prisma's raw-query error; its constraint's name is in the message, never a value.
 */
export function uniqueOn(err: unknown): 'slug' | 'idempotency' | 'open_sandbox' | null {
  const e = err as { code?: string; meta?: { code?: string } };
  const text = errorText(err);
  if (e.code !== 'P2010' && e.code !== 'P2002' && e.meta?.code !== '23505') return null;
  if (text.includes('tenant_slug_key')) return 'slug';
  if (text.includes('provisioning_job_requested_by_idempotency_key_key')) return 'idempotency';
  if (text.includes('tenant_open_sandbox_key')) return 'open_sandbox';
  return null;
}

/** Spec 0039 Q7: the active pool with the fewest institutions not purged, under its capacity. A sandbox takes a place too. */
export async function pickPool(db: PlatformClient): Promise<string> {
  const pools = await db.shard.findMany({ where: { kind: 'POOL', status: 'ACTIVE' }, select: { id: true, capacity: true } });
  if (pools.length === 0) throw provisioningUnavailable('No active shard');
  const counts = await db.tenant.groupBy({ by: ['shardId'], where: { shardId: { in: pools.map((p) => p.id) }, status: { not: 'PURGED' } }, _count: { _all: true } });
  const held = new Map(counts.map((c) => [c.shardId, c._count._all]));
  const id = choosePool(pools.map((p) => ({ id: p.id, capacity: p.capacity, held: held.get(p.id) ?? 0 })));
  if (!id) throw noPoolRoom();
  return id;
}
