// Spec 0049 Q15, Q18, Q19, T50 (PR B): the worker's side of the rollover. Every ROLLOVER_INTERVAL_MS, for each served
// institution, it takes the run that's due (confirmed, or running with its lease lapsed: a worker stopped mid-way) under a
// lease, and runs its operations in order from the first not done:
//   - each in its own transaction, which renews the lease, records the result and writes the operation's audit event;
//   - an operation that needs its own confirmation (activation) and hasn't had it: the run waits (AWAITING_ACTIVATION);
//   - an operation that fails: the run is PARTIAL, naming it and why; confirming it again resumes there;
//   - another session made active meanwhile: the run FAILED (its plan no longer holds).
// It runs as the person who confirmed it (then whoever confirmed the activation), with their grants as they are now: one
// who can no longer run it leaves the run PARTIAL. Postgres holds the state and the lease, so a stopped worker leaves nothing
// a later pass can't finish, and no operation ever runs twice. Logs carry ids and codes only.
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { PlatformClient, TenantModels, TenantTx } from '@univarse/db';
import { APP_CONFIG, type AppConfig } from '../../config/config.js';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ON_SERVABLE_SHARD, PLATFORM_DB, ShardRegistry } from '../../shared/db/db.module.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { backgroundPass } from '../../shared/observability/background.js';
import type { Actor } from '../identity/actor.js';
import { holds, INSTITUTION } from '../identity/policy.js';
import { loadGrants } from '../identity/session.service.js';
import { RolloverOperations, type RolloverOperation } from './rollover-operations.js';

const SERVED = ['ACTIVE', 'ONBOARDING', 'OFFBOARDING'] as const;
const LEASE_MS = 5 * 60_000;
const CODE = /^[a-z][a-z0-9_.]{2,80}$/;

interface Tenant {
  readonly id: string;
  readonly shardId: string;
}

/** Why a run stops: PARTIAL (resumable by confirming again) or FAILED (final). */
class Stop extends Error {
  constructor(
    readonly code: string,
    readonly final = false,
  ) {
    super(code);
    this.name = 'RolloverStop';
  }
}

@Injectable()
export class RolloverRunner {
  private readonly logger = new Logger('Rollover');
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;

  constructor(
    @Inject(PLATFORM_DB) private readonly platform: PlatformClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly operations: RolloverOperations,
  ) {}

  /** One pass over every served institution. One institution's failure holds no other. */
  async pass(now = new Date()): Promise<{ runs: number }> {
    let runs = 0;
    let failed = 0;
    const served = await this.platform.tenant.findMany({ where: { status: { in: [...SERVED] }, ...ON_SERVABLE_SHARD }, select: { id: true, shardId: true } });
    for (const t of served) {
      try {
        runs += await this.runDue(t, now);
      } catch (err) {
        failed++;
        this.logger.warn({ event: 'rollover.pass_tenant_failed', tenantId: t.id, error: err instanceof Error ? err.name : 'unknown' }, 'A rollover pass failed for an institution; the next pass tries again');
      }
    }
    if (failed) throw new Error(`${String(failed)} rollover pass(es) failed`);
    return { runs };
  }

  /** The institution's run due now, if any (there's at most one open), run as far as it goes. */
  async runDue(t: Tenant, now = new Date()): Promise<number> {
    const due = await this.shards.tx(t.shardId, t.id, (tx) =>
      tx.rolloverRun.findFirst({ where: { OR: [{ status: 'CONFIRMED' }, { status: 'RUNNING', OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] }] }, select: { id: true } }),
    );
    if (!due) return 0;
    await this.run(t, due.id, now);
    return 1;
  }

  /** A run, from its first operation not done, under a lease. Tests call it directly. */
  async run(t: Tenant, id: string, now = new Date()): Promise<void> {
    const token = randomUUID();
    const claimed = await this.shards.tx(t.shardId, t.id, async (tx) => {
      const k = await tx.$executeRaw`
        UPDATE rollover_run SET status = 'RUNNING', lease_token = ${token}::uuid, lease_until = ${new Date(now.getTime() + LEASE_MS)}, attempts = attempts + 1, updated_at = ${now}, version = version + 1
        WHERE id = ${id}::uuid AND (status = 'CONFIRMED' OR (status = 'RUNNING' AND (lease_until IS NULL OR lease_until < ${now})))`;
      return k === 1;
    });
    if (!claimed) return;
    for (;;) {
      const next = await this.shards.tx(t.shardId, t.id, (tx) => this.nextOperation(tx, id));
      if (next === null) {
        await this.end(t, id, token, now);
        return;
      }
      const op = this.operations.get(next.key);
      try {
        if (!op) throw new Stop('calendar.rollover.operation_failed');
        if (op.ownConfirmation && !next.activationConfirmed) {
          await this.pause(t, id, token, now);
          return;
        }
        if (!(await this.step(t, id, token, op, now))) return;
      } catch (err) {
        await this.halt(t, id, token, next.key, err, now);
        return;
      }
    }
  }

  private async nextOperation(tx: TenantTx, id: string): Promise<{ key: string; activationConfirmed: boolean } | null> {
    const run = await tx.rolloverRun.findUniqueOrThrow({ where: { id }, select: { activationAt: true, operations: { where: { status: { not: 'DONE' } }, orderBy: { position: 'asc' }, take: 1, select: { key: true } } } });
    const op = run.operations[0];
    return op ? { key: op.key, activationConfirmed: run.activationAt !== null } : null;
  }

  /** One operation, in its own transaction. False when the lease was lost (cancelled, or another worker has it). */
  private async step(t: Tenant, id: string, token: string, op: RolloverOperation, now: Date): Promise<boolean> {
    return this.shards.tx(t.shardId, t.id, async (tx) => {
      const run = await this.leased(tx, id, token, now);
      if (!run) return false;
      // Q19: the plan was made from this source; another session made active meanwhile ends the run.
      const active = await tx.academicSession.findFirst({ where: { status: 'ACTIVE' }, select: { id: true } });
      if ((active?.id ?? null) !== run.sourceSessionId) throw new Stop('calendar.rollover.source_changed', true);
      const actor = await this.runner(tx, t.id, run.runnerId);
      const result = await op.run(tx, { tenantId: t.id, runId: id, targetName: run.targetName, targetId: run.targetSessionId, actor, now });
      await tx.rolloverOperation.update({ where: { tenantId_runId_key: { tenantId: t.id, runId: id, key: op.key } }, data: { status: 'DONE', result: result as TenantModels.Prisma.InputJsonValue, doneAt: now } });
      await this.audit.write(tx, t.id, { actorType: 'USER', actorId: actor.userId, action: 'calendar.rollover.operation_done', entityType: 'rollover_run', entityId: id, after: { operation: op.key, result } });
      return true;
    });
  }

  /** The run, if this pass still holds its lease, with the lease renewed and the row held. */
  private async leased(tx: TenantTx, id: string, token: string, now: Date) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM rollover_run WHERE id = ${id}::uuid AND status = 'RUNNING' AND lease_token = ${token}::uuid FOR UPDATE`;
    if (rows.length === 0) return null;
    return tx.rolloverRun.update({ where: { id }, data: { leaseUntil: new Date(now.getTime() + LEASE_MS) }, select: { sourceSessionId: true, targetName: true, targetSessionId: true, runnerId: true } });
  }

  /** The person the run runs as, with their grants as they are now; one who can no longer run it stops it (PARTIAL). */
  private async runner(tx: TenantTx, tenantId: string, userId: string | null): Promise<Actor> {
    if (userId === null) throw new Stop('calendar.rollover.runner_not_permitted');
    const user = await tx.userAccount.findUnique({ where: { id: userId }, select: { status: true, username: true, displayName: true } });
    const held = await tx.accountHold.count({ where: { userId, liftedAt: null } });
    if (user?.status !== 'ACTIVE' || held > 0) throw new Stop('calendar.rollover.runner_not_permitted');
    const { grants } = await loadGrants(tx, userId);
    const actor: Actor = { tenantId, userId, sessionId: '', username: user.username, displayName: user.displayName, mfaAt: null, restricted: false, stepUpAt: null, grants };
    if (!holds(actor, 'calendar.rollover.run', INSTITUTION)) throw new Stop('calendar.rollover.runner_not_permitted');
    return actor;
  }

  /** Q18: the run waits for the activation's own confirmation. */
  private async pause(t: Tenant, id: string, token: string, now: Date): Promise<void> {
    await this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.leased(tx, id, token, now))) return;
      await tx.rolloverRun.update({ where: { id }, data: { status: 'AWAITING_ACTIVATION', leaseToken: null, leaseUntil: null, version: { increment: 1 } } });
      await this.audit.write(tx, t.id, { actorType: 'SYSTEM', actorId: null, action: 'calendar.rollover.awaiting_activation', entityType: 'rollover_run', entityId: id, after: { status: 'AWAITING_ACTIVATION' } });
    });
  }

  private async end(t: Tenant, id: string, token: string, now: Date): Promise<void> {
    await this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.leased(tx, id, token, now))) return;
      await tx.rolloverRun.update({ where: { id }, data: { status: 'DONE', endedAt: now, leaseToken: null, leaseUntil: null, version: { increment: 1 } } });
      await this.audit.write(tx, t.id, { actorType: 'SYSTEM', actorId: null, action: 'calendar.rollover.done', entityType: 'rollover_run', entityId: id, after: { status: 'DONE' } });
    });
  }

  /** Q19: the operation wrote nothing (its transaction rolled back); the run stops, naming it and why. */
  private async halt(t: Tenant, id: string, token: string, key: string, err: unknown, now: Date): Promise<void> {
    const code = err instanceof Stop ? err.code : err instanceof ProblemError && CODE.test(err.code) ? err.code : 'calendar.rollover.operation_failed';
    const final = err instanceof Stop && err.final;
    if (!(err instanceof Stop) && !(err instanceof ProblemError)) this.logger.warn({ event: 'rollover.operation_failed', tenantId: t.id, runId: id, operation: key, error: err instanceof Error ? err.name : 'unknown' }, 'A rollover operation failed; the run is partial');
    await this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.leased(tx, id, token, now))) return;
      await tx.rolloverOperation.update({ where: { tenantId_runId_key: { tenantId: t.id, runId: id, key } }, data: { status: 'FAILED', failure: code } });
      await tx.rolloverRun.update({ where: { id }, data: { status: final ? 'FAILED' : 'PARTIAL', failure: code, failedOperation: key, ...(final ? { endedAt: now } : {}), leaseToken: null, leaseUntil: null, version: { increment: 1 } } });
      await this.audit.write(tx, t.id, { actorType: 'SYSTEM', actorId: null, action: final ? 'calendar.rollover.failed' : 'calendar.rollover.partial', entityType: 'rollover_run', entityId: id, after: { operation: key, failure: code } });
    });
  }

  /** Starts the pass's loop. Off when ROLLOVER_INTERVAL_MS is 0. */
  start(): void {
    const interval = this.config.ROLLOVER_INTERVAL_MS;
    if (interval <= 0) return;
    const tick = () => {
      this.running = backgroundPass(this.logger, 'rollover.pass_failed', async () => {
        await this.pass();
      }).finally(() => {
        if (this.timer !== null) this.timer = setTimeout(tick, interval);
      });
    };
    this.timer = setTimeout(tick, interval);
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }
}
