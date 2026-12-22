// Spec 0049 Q15, Q16, Q19 (PR B): the rollover's operations. Each registers itself with its place; the orchestrator runs
// them in order, each in its own transaction with its own audit event, and never runs one again once it's done. Phase 2's:
//   10 prepare   the target session, a year on from the source, creating only what's missing;
//   20 check     the academic structure: a report, never a change;
//   90 activate  the target, after its own confirmation (Q18).
// Phase 4 adds student operations between check and activate (promotion, carry-forward…) without changing the orchestrator.
import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { SEMESTER_TYPE } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import type { Actor } from '../identity/actor.js';
import { CalendarService } from './calendar.service.js';
import { brokenIndex, dateOf, problem } from './calendar-support.js';
import { RolloverPlanner } from './rollover-planner.js';

const SESSION_DONE = { CREATE: 'CREATED', SCHEDULE: 'SCHEDULED', KEEP: 'KEPT' } as const;

export interface RolloverContext {
  readonly tenantId: string;
  readonly runId: string;
  readonly targetName: string;
  /** The run's target session once operation 1 has it (or it existed). */
  readonly targetId: string | null;
  /** Whose authority it runs with: the confirmer, then whoever confirmed the activation (their grants as they are now). */
  readonly actor: Actor;
  readonly now: Date;
}
export interface RolloverOperation {
  readonly key: string;
  readonly position: number;
  /** Q18: runs only after its own stepped-up confirmation, given when the run reaches it. */
  readonly ownConfirmation: boolean;
  /** Its writes, in the orchestrator's transaction; the result is recorded on the run (counts and names only). */
  run(tx: TenantTx, ctx: RolloverContext): Promise<Record<string, unknown>>;
}

@Injectable()
export class RolloverOperations {
  private readonly ops = new Map<string, RolloverOperation>();
  register(op: RolloverOperation): void {
    if ([...this.ops.values()].some((o) => o.position === op.position && o.key !== op.key)) throw new Error(`rollover position ${String(op.position)} taken`);
    this.ops.set(op.key, op);
  }
  get = (key: string): RolloverOperation | undefined => this.ops.get(key);
  /** In the order they run. */
  list = (): RolloverOperation[] => [...this.ops.values()].sort((a, b) => a.position - b.position);
}

/** Q16 operation 1: the target session, its periods, windows and overrides, a year on; only what's missing. */
@Injectable()
export class PrepareSession implements RolloverOperation, OnModuleInit {
  readonly key = 'prepare';
  readonly position = 10;
  readonly ownConfirmation = false;
  constructor(
    private readonly registry: RolloverOperations,
    private readonly planner: RolloverPlanner,
    private readonly audit: AuditWriter,
  ) {}
  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(tx: TenantTx, ctx: RolloverContext): Promise<Record<string, unknown>> {
    // Planned again now, from the calendar as it stands: what exists is kept, whatever changed since the dry run.
    const { prepare: p, target } = await this.planner.plan(tx, ctx.tenantId, ctx.targetName);
    const by = ctx.actor.userId;
    let sessionId = target?.id ?? null;
    if (p.session.action === 'CREATE') {
      try {
        sessionId = (await tx.academicSession.create({ data: { tenantId: ctx.tenantId, name: p.session.name, startDay: dateOf(p.session.startDay), endDay: dateOf(p.session.endDay), createdById: by }, select: { id: true } })).id;
      } catch (err) {
        if (brokenIndex(err) === 'academic_session_tenant_id_name_key') throw problem(409, 'calendar.session.name_taken', 'There’s already a session with that name.');
        throw err;
      }
      await this.record(tx, ctx, 'calendar.session.created', 'academic_session', sessionId, { name: p.session.name, startDay: p.session.startDay, endDay: p.session.endDay, rollover: ctx.runId });
    }
    if (sessionId === null) throw new Error('rollover: no target session');
    if (p.session.action !== 'KEEP') {
      await tx.academicSession.update({ where: { id: sessionId }, data: { status: 'SCHEDULED', scheduledAt: ctx.now, version: { increment: 1 } } });
      await this.record(tx, ctx, 'calendar.session.scheduled', 'academic_session', sessionId, { status: 'SCHEDULED', rollover: ctx.runId });
    }
    let periods = 0;
    if (p.periods.action === 'COPY') {
      for (const x of p.periods.items) {
        await tx.academicPeriod.create({ data: { tenantId: ctx.tenantId, sessionId, typeKey: x.kind === 'SEMESTER' ? SEMESTER_TYPE : x.kind, number: x.number, name: x.name, startDay: dateOf(x.startDay), endDay: dateOf(x.endDay) } });
        periods++;
      }
    }
    let windows = 0;
    let overrides = 0;
    if (p.windows.action === 'COPY') {
      const made = await tx.academicPeriod.findMany({ where: { sessionId }, select: { id: true, typeKey: true, number: true, name: true } });
      for (const w of p.windows.items) {
        const period = w.period
          ? made.find((m) => (w.period?.kind === 'SEMESTER' ? m.typeKey === SEMESTER_TYPE && m.number === w.period.number : m.typeKey === w.period?.kind && m.name.trim() === w.period.name.trim()))
          : null;
        const times = { opensAt: new Date(w.opensAt), closesAt: new Date(w.closesAt) };
        const windowId = (await tx.calendarWindow.create({ data: { tenantId: ctx.tenantId, sessionId, periodId: period?.id ?? null, typeKey: w.typeKey, ...times, createdById: by }, select: { id: true } })).id;
        await tx.calendarWindowChange.create({ data: { tenantId: ctx.tenantId, windowId, kind: 'CREATED', newOpensAt: times.opensAt, newClosesAt: times.closesAt, reason: `Copied by the rollover to ${p.session.name}`, byId: by } });
        windows++;
        for (const o of w.overrides) {
          const scope = o.unitId !== null ? { unitId: o.unitId } : { programmeId: o.programmeId };
          const at = { opensAt: new Date(o.opensAt), closesAt: new Date(o.closesAt) };
          const overrideId = (await tx.calendarWindowOverride.create({ data: { tenantId: ctx.tenantId, windowId, ...scope, ...at, reason: o.reason, createdById: by }, select: { id: true } })).id;
          await tx.calendarWindowChange.create({ data: { tenantId: ctx.tenantId, windowId, overrideId, kind: 'OVERRIDE_SET', ...scope, newOpensAt: at.opensAt, newClosesAt: at.closesAt, reason: o.reason, byId: by } });
          overrides++;
        }
      }
    }
    await tx.rolloverRun.update({ where: { id: ctx.runId }, data: { targetSessionId: sessionId } });
    return {
      session: SESSION_DONE[p.session.action],
      sessionName: p.session.name,
      periods,
      windows,
      overrides,
      skipped: [...p.periods.skipped, ...p.windows.skipped],
    };
  }

  private async record(tx: TenantTx, ctx: RolloverContext, action: string, entityType: string, entityId: string, after: object): Promise<void> {
    await this.audit.write(tx, ctx.tenantId, { actorType: 'USER', actorId: ctx.actor.userId, action, entityType, entityId, after });
  }
}

/** Q16 operation 2: the academic structure, on the target as it now stands. A report: it never changes anything. */
@Injectable()
export class CheckStructure implements RolloverOperation, OnModuleInit {
  readonly key = 'check';
  readonly position = 20;
  readonly ownConfirmation = false;
  constructor(
    private readonly registry: RolloverOperations,
    private readonly planner: RolloverPlanner,
  ) {}
  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(tx: TenantTx, ctx: RolloverContext): Promise<Record<string, unknown>> {
    if (ctx.targetId === null) throw new Error('rollover: no target session');
    const target = await tx.academicSession.findUniqueOrThrow({ where: { id: ctx.targetId }, select: { name: true } });
    const periods = (await this.planner.snapshot(tx, ctx.targetId)).periods;
    return { ...(await this.planner.structure(tx, ctx.tenantId, target.name, periods, await this.planner.types(tx))) };
  }
}

/** Q16 operation 3, Q6: the target becomes the active session with its first semester; the source completes. One transaction. */
@Injectable()
export class ActivateSession implements RolloverOperation, OnModuleInit {
  readonly key = 'activate';
  readonly position = 90;
  readonly ownConfirmation = true;
  constructor(
    private readonly registry: RolloverOperations,
    private readonly calendar: CalendarService,
  ) {}
  onModuleInit(): void {
    this.registry.register(this);
  }

  async run(tx: TenantTx, ctx: RolloverContext): Promise<Record<string, unknown>> {
    if (ctx.targetId === null) throw new Error('rollover: no target session');
    // Held against another change meanwhile, as the calendar's own activation holds it.
    const held = await tx.$queryRaw<{ id: string; name: string; status: string }[]>`SELECT id::text, name, status::text FROM academic_session WHERE id = ${ctx.targetId}::uuid FOR UPDATE`;
    const t = held[0];
    if (t?.status !== 'SCHEDULED') throw problem(422, 'calendar.session.wrong_state', 'The session isn’t in a state that allows this.');
    const before = await tx.academicSession.findFirst({ where: { status: 'ACTIVE' }, select: { name: true } });
    try {
      await this.calendar.activate(tx, ctx.tenantId, ctx.actor, { id: t.id, name: t.name }, ctx.now, undefined);
    } catch (err) {
      if (brokenIndex(err) === 'academic_session_one_active_key' || brokenIndex(err) === 'academic_period_one_active_key') throw problem(422, 'calendar.session.wrong_state', 'Another session was made active meanwhile.');
      throw err;
    }
    const semester = await tx.academicPeriod.findFirst({ where: { sessionId: t.id, status: 'ACTIVE' }, select: { name: true } });
    return { completed: before?.name ?? null, activated: t.name, semester: semester?.name ?? null };
  }
}
