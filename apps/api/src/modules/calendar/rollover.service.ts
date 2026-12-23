// Spec 0049 Q15–Q20 (PR B, Core): the rollover's use cases. A dry run changes nothing and is kept with its digest (Q17);
// confirming it (step-up, an idempotency key, the digest it was shown) hands it to the worker, which runs the operations to
// the pause before activation (Q18, Q19); confirming the activation (step-up, the digest of what activating does now) lets
// the worker finish. One open run per institution, which the database holds too (T50). Every step is audited.
import { Injectable } from '@nestjs/common';
import type { TenantModels, TenantTx } from '@univarse/db';
import { ROLLOVER_OPEN, type RolloverStatus, type StructureReport } from '@univarse/domain';
import type { ActivationPlanView, ConfirmRolloverBody, PreparePlanView, RolloverRow, RolloverView, StartRolloverBody, StructureReportView } from '@univarse/contracts';
import type { z } from 'zod';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import type { Actor } from '../identity/actor.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { brokenIndex, notFound, problem, UUID } from './calendar-support.js';
import { RolloverOperations } from './rollover-operations.js';
import { RolloverPlanner } from './rollover-planner.js';

type Tx = TenantTx;
const RUN = {
  id: true,
  status: true,
  sourceSessionId: true,
  targetName: true,
  targetSessionId: true,
  plan: true,
  planDigest: true,
  creationKey: true,
  startedById: true,
  confirmKey: true,
  confirmedById: true,
  confirmedAt: true,
  activationById: true,
  activationAt: true,
  endedAt: true,
  failure: true,
  failedOperation: true,
  createdAt: true,
  version: true,
  source: { select: { id: true, name: true } },
  target: { select: { id: true, name: true, status: true } },
  operations: { orderBy: { position: 'asc' }, select: { key: true, position: true, status: true, result: true, failure: true, doneAt: true } },
} as const;

const inProgress = () => problem(409, 'calendar.rollover.in_progress', 'A rollover is already under way. Finish or cancel it first.');
const wrongState = () => problem(409, 'calendar.rollover.wrong_state', 'The rollover isn’t at a step that allows this.');
const planChanged = () => problem(409, 'calendar.rollover.plan_changed', 'The calendar has changed since this was shown. Look at it again, then confirm.');
const OPEN_INDEX = 'rollover_run_one_open_key';
/** The report as the contract types it (the domain's lists are read-only). */
const structureView = (s: StructureReport): z.infer<typeof StructureReportView> => ({
  semesters: s.semesters,
  curricula: s.curricula ? { programmes: s.curricula.programmes, without: [...s.curricula.without], inReview: s.curricula.inReview } : null,
  windowTypesWithoutPeriod: [...s.windowTypesWithoutPeriod],
});

@Injectable()
export class RolloverService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly planner: RolloverPlanner,
    private readonly operations: RolloverOperations,
  ) {}

  async list(tenant: TenantContext): Promise<{ data: z.infer<typeof RolloverRow>[] }> {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const runs = await tx.rolloverRun.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20, select: RUN });
      const people = await this.people(tx, runs.map((r) => r.startedById));
      return { data: runs.map((r) => this.row(r, people)) };
    });
  }

  async get(tenant: TenantContext, actor: Actor, id: string): Promise<z.infer<typeof RolloverView>> {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => this.view(tx, tenant, actor, await this.find(tx, id)));
  }

  /** Q17: a dry run. It writes only the run itself (with its operations, pending) and its audit event. */
  async start(tenant: TenantContext, actor: Actor, body: z.infer<typeof StartRolloverBody>, creationKey: string, meta: SessionMeta) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const made = await tx.rolloverRun.findUnique({ where: { tenantId_creationKey: { tenantId: tenant.tenantId, creationKey } }, select: { id: true, startedById: true } });
      if (made) {
        if (made.startedById !== actor.userId) throw problem(409, 'calendar.key_reused', 'Idempotency key reused');
        return { view: await this.view(tx, tenant, actor, await this.find(tx, made.id)), replayed: true };
      }
      // T50: no planning while a run is open: its plan would be out of date as soon as that run moves.
      if (await tx.rolloverRun.count({ where: { status: { in: [...ROLLOVER_OPEN] } } })) throw inProgress();
      const p = await this.planner.plan(tx, tenant.tenantId, body.targetName);
      const run = await tx.rolloverRun.create({
        data: {
          tenantId: tenant.tenantId,
          sourceSessionId: p.source?.id ?? null,
          targetName: p.stored.activation.activates,
          plan: p.stored as unknown as TenantModels.Prisma.InputJsonValue,
          planDigest: p.digest,
          creationKey,
          startedById: actor.userId,
        },
        select: { id: true },
      });
      await tx.rolloverOperation.createMany({ data: this.operations.list().map((o) => ({ tenantId: tenant.tenantId, runId: run.id, position: o.position, key: o.key })) });
      await this.record(tx, tenant.tenantId, actor, 'calendar.rollover.planned', run.id, null, { source: p.source?.name ?? null, target: p.stored.activation.activates, digest: p.digest }, meta);
      return { view: await this.view(tx, tenant, actor, await this.find(tx, run.id)), replayed: false };
    });
  }

  /**
   * Q17, Q19: a dry run confirmed, or a partial run resumed, with the digest the person was shown. A dry run's plan is made
   * again now and must match it. Step-up (the route's); the same key replays.
   */
  async confirm(tenant: TenantContext, actor: Actor, id: string, body: z.infer<typeof ConfirmRolloverBody>, confirmKey: string, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const used = await tx.rolloverRun.findUnique({ where: { tenantId_confirmKey: { tenantId: tenant.tenantId, confirmKey } }, select: { id: true, confirmedById: true } });
      if (used) {
        if (used.id !== id || used.confirmedById !== actor.userId) throw problem(409, 'calendar.key_reused', 'Idempotency key reused');
        return { view: await this.view(tx, tenant, actor, await this.find(tx, used.id)), replayed: true };
      }
      const run = await this.held(tx, id);
      if (run.status !== 'DRY_RUN' && run.status !== 'PARTIAL') throw wrongState();
      if (body.planDigest !== run.planDigest) throw planChanged();
      if (run.status === 'DRY_RUN' && (await this.freshDigest(tx, tenant.tenantId, run.targetName)) !== run.planDigest) throw planChanged();
      try {
        await tx.rolloverRun.update({
          where: { id: run.id },
          data: {
            status: 'CONFIRMED',
            confirmKey,
            confirmedById: actor.userId,
            confirmedAt: now,
            runnerId: actor.userId,
            // Resumed: the activation, if it was confirmed before, is confirmed again when the run reaches it (Q18).
            activationById: null,
            activationAt: null,
            activationDigest: null,
            failure: null,
            failedOperation: null,
            leaseToken: null,
            leaseUntil: null,
            attempts: 0,
            version: { increment: 1 },
          },
        });
      } catch (err) {
        if (brokenIndex(err) === OPEN_INDEX) throw inProgress();
        throw err;
      }
      await tx.rolloverOperation.updateMany({ where: { runId: run.id, status: 'FAILED' }, data: { status: 'PENDING', failure: null } });
      await this.record(tx, tenant.tenantId, actor, run.status === 'PARTIAL' ? 'calendar.rollover.resumed' : 'calendar.rollover.confirmed', run.id, { status: run.status }, { status: 'CONFIRMED', digest: run.planDigest }, meta);
      return { view: await this.view(tx, tenant, actor, await this.find(tx, run.id)), replayed: false };
    });
  }

  /** Q18: the activation confirmed, with the digest of what activating does now. Step-up (the route's); If-Match. */
  async activate(tenant: TenantContext, actor: Actor, id: string, body: z.infer<typeof ConfirmRolloverBody>, expected: number, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const run = await this.held(tx, id, expected);
      if (run.status !== 'AWAITING_ACTIVATION' || run.targetSessionId === null) throw wrongState();
      const fresh = await this.planner.activationNow(tx, tenant.tenantId, run.targetSessionId);
      if (fresh.digest !== body.planDigest) throw planChanged();
      if (fresh.plan.problem) throw problem(422, fresh.plan.problem, fresh.plan.problem === 'calendar.session.no_semester' ? 'Add at least one semester before making the session active.' : 'The session isn’t in a state that allows this.');
      await tx.rolloverRun.update({
        where: { id: run.id },
        data: { status: 'RUNNING', activationById: actor.userId, activationAt: now, activationDigest: fresh.digest, runnerId: actor.userId, leaseToken: null, leaseUntil: null, attempts: 0, version: { increment: 1 } },
      });
      await this.record(tx, tenant.tenantId, actor, 'calendar.rollover.activation_confirmed', run.id, { status: run.status }, { status: 'RUNNING', completes: fresh.plan.completes, activates: fresh.plan.activates, digest: fresh.digest }, meta);
      return this.view(tx, tenant, actor, await this.find(tx, run.id));
    });
  }

  /** A run that isn't running is cancelled. What it has done stays: a session it prepared is the Registry's to change. */
  async cancel(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const run = await this.held(tx, id, expected);
      if (!(['DRY_RUN', 'CONFIRMED', 'AWAITING_ACTIVATION', 'PARTIAL'] as RolloverStatus[]).includes(run.status)) throw wrongState();
      await tx.rolloverRun.update({ where: { id: run.id }, data: { status: 'CANCELLED', endedAt: now, failure: null, leaseToken: null, leaseUntil: null, version: { increment: 1 } } });
      await this.record(tx, tenant.tenantId, actor, 'calendar.rollover.cancelled', run.id, { status: run.status }, { status: 'CANCELLED' }, meta);
      return this.view(tx, tenant, actor, await this.find(tx, run.id));
    });
  }

  /** A dry run's plan made again now; one the domain now refuses (its target started, say) has changed too. */
  private async freshDigest(tx: Tx, tenantId: string, targetName: string): Promise<string | null> {
    try {
      return (await this.planner.plan(tx, tenantId, targetName)).digest;
    } catch (err) {
      if (err instanceof ProblemError && err.status !== 500) return null;
      throw err;
    }
  }

  // ─── Reading

  private async find(tx: Tx, id: string) {
    const run = UUID.test(id) ? await tx.rolloverRun.findUnique({ where: { id }, select: RUN }) : null;
    if (!run) throw notFound();
    return run;
  }

  /** The run, its row held for this transaction; `expected` its If-Match version (null: none asked). */
  private async held(tx: Tx, id: string, expected: number | null = null) {
    if (!UUID.test(id)) throw notFound();
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM rollover_run WHERE id = ${id}::uuid FOR UPDATE`;
    if (rows.length === 0) throw notFound();
    const run = await this.find(tx, id);
    if (expected !== null && run.version !== expected) throw stale();
    return run;
  }

  private async people(tx: Tx, ids: readonly (string | null)[]): Promise<Map<string, { id: string; displayName: string }>> {
    const wanted = [...new Set(ids.filter((x): x is string => x !== null))];
    if (wanted.length === 0) return new Map();
    return new Map((await tx.userAccount.findMany({ where: { id: { in: wanted } }, select: { id: true, displayName: true } })).map((u) => [u.id, u]));
  }

  private row(r: Awaited<ReturnType<RolloverService['find']>>, people: ReadonlyMap<string, { id: string; displayName: string }>): z.infer<typeof RolloverRow> {
    return {
      id: r.id,
      status: r.status,
      sourceName: r.source?.name ?? null,
      targetName: r.targetName,
      startedBy: people.get(r.startedById) ?? { id: r.startedById, displayName: '—' },
      startedAt: r.createdAt.toISOString(),
      endedAt: r.endedAt?.toISOString() ?? null,
      version: r.version,
    };
  }

  private async view(tx: Tx, tenant: TenantContext, _actor: Actor, r: Awaited<ReturnType<RolloverService['find']>>): Promise<z.infer<typeof RolloverView>> {
    const people = await this.people(tx, [r.startedById, r.confirmedById, r.activationById]);
    const plan = r.plan as { prepare: z.infer<typeof PreparePlanView>; structure: z.infer<typeof StructureReportView>; activation: z.infer<typeof ActivationPlanView> };
    // Q18: while it awaits activation, what activating does now, read fresh.
    const activation = r.status === 'AWAITING_ACTIVATION' && r.targetSessionId !== null ? await this.planner.activationNow(tx, tenant.tenantId, r.targetSessionId) : null;
    const person = (id: string | null) => (id === null ? null : (people.get(id) ?? { id, displayName: '—' }));
    return {
      ...this.row(r, people),
      source: r.source ? { id: r.source.id, name: r.source.name } : null,
      target: r.target ? { id: r.target.id, name: r.target.name, status: r.target.status } : null,
      plan,
      planDigest: r.planDigest,
      operations: r.operations.map((o) => ({ key: o.key, position: o.position, status: o.status, result: (o.result as z.infer<typeof RolloverView>['operations'][number]['result']) ?? null, failure: o.failure, doneAt: o.doneAt?.toISOString() ?? null })),
      activation: activation ? { plan: activation.plan, structure: structureView(activation.structure), digest: activation.digest } : null,
      confirmedBy: person(r.confirmedById),
      confirmedAt: r.confirmedAt?.toISOString() ?? null,
      activationBy: person(r.activationById),
      activationAt: r.activationAt?.toISOString() ?? null,
      failure: r.failure,
      failedOperation: r.failedOperation,
    };
  }

  private async record(tx: Tx, tenantId: string, actor: Actor, action: string, entityId: string, before: object | null, after: object, meta: SessionMeta): Promise<void> {
    await this.audit.write(tx, tenantId, { actorType: 'USER', actorId: actor.userId, action, entityType: 'rollover_run', entityId, ...(before ? { before } : {}), after, ...SessionService.auditMeta(meta) });
  }
}
