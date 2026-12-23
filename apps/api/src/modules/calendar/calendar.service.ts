// Spec 0049 (P2-S6 PR A, Core): the academic calendar's use cases. Each rule is the domain's (packages/domain/src/calendar),
// decided here before a write and held again by the database. Every write is audited in its own transaction; a change to a
// window or an override once it has opened needs step-up and a reason, and is kept in its history (Q10, Q11, T44).
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import type { AppliedWindow, CalendarOverview, CreatePeriodBody, CreateSessionBody, CreateWindowBody, OverrideView, PeriodView, RemoveOverrideBody, SavePeriodTypeBody, SaveWindowTypeBody, SessionView, SetOverrideBody, UpdatePeriodBody, UpdateSessionBody, UpdateWindowBody, WindowBrief, WindowView } from '@univarse/contracts';
import {
  changeIsConsequential,
  firstSemester,
  nextSemester,
  periodProblem,
  SEMESTER_TYPE,
  sessionDaysProblem,
  sessionMayMove,
  sessionOverlapProblem,
  whichWindowApplies,
  windowPeriodProblem,
  windowState,
  windowTimesProblem,
  type OverrideTimes,
  type PeriodDays,
  type SessionStatus,
} from '@univarse/domain';
import type { z } from 'zod';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { ProgrammeDirectory } from '../catalogue/programme-directory.js';
import type { Actor } from '../identity/actor.js';
import { holds, INSTITUTION } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { brokenIndex, closingOf, dateOf, dayOf, MANAGE, notFound, openingOf, problem, refuse, requireStepUp, UUID } from './calendar-support.js';

type Body<T extends z.ZodType> = z.infer<T>;
type Tx = TenantTx;

const SESSION = { id: true, name: true, startDay: true, endDay: true, status: true, scheduledAt: true, activatedAt: true, completedAt: true, archivedAt: true, createdById: true, version: true } as const;
const PERIOD = { id: true, sessionId: true, typeKey: true, number: true, name: true, startDay: true, endDay: true, status: true, startedAt: true, version: true, type: { select: { name: true } } } as const;
const WINDOW = {
  id: true,
  sessionId: true,
  periodId: true,
  typeKey: true,
  opensAt: true,
  closesAt: true,
  createdById: true,
  version: true,
  type: { select: { name: true, needsPeriod: true } },
  _count: { select: { overrides: true } },
} as const;
const OVERRIDE = {
  id: true,
  windowId: true,
  unitId: true,
  programmeId: true,
  opensAt: true,
  closesAt: true,
  reason: true,
  version: true,
  unit: { select: { id: true, name: true, code: true } },
  programme: { select: { id: true, name: true } },
} as const;

type SessionRowDb = { id: string; name: string; startDay: Date; endDay: Date; status: SessionStatus; scheduledAt: Date | null; activatedAt: Date | null; completedAt: Date | null; archivedAt: Date | null; createdById: string; version: number };
type PeriodRowDb = { id: string; sessionId: string; typeKey: string; number: number | null; name: string; startDay: Date; endDay: Date; status: 'SCHEDULED' | 'ACTIVE' | 'COMPLETED'; startedAt: Date | null; version: number; type: { name: string } };
type WindowRowDb = { id: string; sessionId: string; periodId: string | null; typeKey: string; opensAt: Date; closesAt: Date; createdById: string; version: number; type: { name: string; needsPeriod: string | null }; _count: { overrides: number } };
type OverrideRowDb = { id: string; windowId: string; unitId: string | null; programmeId: string | null; opensAt: Date; closesAt: Date; reason: string; version: number; unit: { id: string; name: string; code: string | null } | null; programme: { id: string; name: string } | null };

const FINISHED: readonly SessionStatus[] = ['COMPLETED', 'ARCHIVED'];

@Injectable()
export class CalendarService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly programmes: ProgrammeDirectory,
  ) {}

  private manages = (actor: Actor) => holds(actor, MANAGE, INSTITUTION);

  // ─── The overview and the types

  async overview(tenant: TenantContext, now = new Date()): Promise<z.infer<typeof CalendarOverview>> {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const session = await tx.academicSession.findFirst({ where: { status: 'ACTIVE' }, select: SESSION });
      if (!session) return { now: now.toISOString(), session: null, semester: null, periods: [], openNow: [], next: [] };
      const periods = (await tx.academicPeriod.findMany({ where: { sessionId: session.id }, orderBy: [{ startDay: 'asc' }, { number: 'asc' }], select: PERIOD })).map(periodView);
      const windows = (await tx.academicSession.findUniqueOrThrow({ where: { id: session.id }, select: { windows: { orderBy: { opensAt: 'asc' }, select: WINDOW } } })).windows.map((w) => brief(w, now));
      return {
        now: now.toISOString(),
        session: sessionRow(session),
        semester: periods.find((p) => p.status === 'ACTIVE') ?? null,
        periods,
        openNow: windows.filter((w) => w.state === 'OPEN'),
        next: windows.filter((w) => w.state === 'UPCOMING').slice(0, 5),
      };
    });
  }

  async types(tenant: TenantContext, actor: Actor) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => ({
      periodTypes: (await tx.calendarPeriodType.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { key: true, name: true, status: true, sortOrder: true, version: true } })).map((t) => ({ ...t, special: t.key !== SEMESTER_TYPE })),
      windowTypes: await tx.calendarWindowType.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { key: true, name: true, needsPeriod: true, status: true, sortOrder: true, version: true } }),
      canManage: this.manages(actor),
    }));
  }

  /** Q8: add a special period type (If-Match "v0"), or rename, reorder or archive one; the semester type is never archived. */
  async savePeriodType(tenant: TenantContext, actor: Actor, key: string, body: Body<typeof SavePeriodTypeBody>, expected: number, meta: SessionMeta) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const row = await tx.calendarPeriodType.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key } }, select: { id: true, name: true, status: true, sortOrder: true, version: true } });
      if (!row) {
        if (expected !== 0) throw stale();
        if (key === SEMESTER_TYPE && body.status !== 'ACTIVE') throw problem(422, 'calendar.type.semester_fixed', 'The semester type can’t be archived.');
        const sortOrder = body.sortOrder ?? (await tx.calendarPeriodType.count());
        const made = await tx.calendarPeriodType.create({ data: { tenantId: tenant.tenantId, key, name: body.name.trim(), status: body.status, sortOrder }, select: { id: true, key: true, name: true, status: true, sortOrder: true, version: true } });
        await this.record(tx, tenant.tenantId, actor, 'calendar.type.saved', 'calendar_period_type', made.id, null, { key, name: made.name, status: made.status }, meta);
        return { key: made.key, name: made.name, status: made.status, sortOrder: made.sortOrder, version: made.version, special: key !== SEMESTER_TYPE };
      }
      if (expected === 0) throw problem(409, 'calendar.type.exists', 'There’s already a type with that key.');
      if (expected !== row.version) throw stale();
      if (body.status === 'ARCHIVED' && row.status === 'ACTIVE') {
        if (key === SEMESTER_TYPE) throw problem(422, 'calendar.type.semester_fixed', 'The semester type can’t be archived.');
        const used = await tx.academicPeriod.count({ where: { typeKey: key, session: { status: { in: ['DRAFT', 'SCHEDULED', 'ACTIVE'] } } } });
        if (used > 0) throw problem(422, 'calendar.type.in_use', 'This type is in use, so it can’t be archived.');
      }
      const saved = await tx.calendarPeriodType.update({
        where: { tenantId_key: { tenantId: tenant.tenantId, key } },
        data: { name: body.name.trim(), status: body.status, ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}), version: { increment: 1 } },
        select: { key: true, name: true, status: true, sortOrder: true, version: true },
      });
      await this.record(tx, tenant.tenantId, actor, 'calendar.type.saved', 'calendar_period_type', row.id, { name: row.name, status: row.status }, { name: saved.name, status: saved.status }, meta);
      return { ...saved, special: key !== SEMESTER_TYPE };
    });
  }

  /** Q8: add a window type (its needed period fixed when it's added), or rename, reorder or archive one. */
  async saveWindowType(tenant: TenantContext, actor: Actor, key: string, body: Body<typeof SaveWindowTypeBody>, expected: number, meta: SessionMeta) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const row = await tx.calendarWindowType.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key } }, select: { id: true, name: true, status: true, needsPeriod: true, version: true } });
      const select = { key: true, name: true, needsPeriod: true, status: true, sortOrder: true, version: true } as const;
      if (!row) {
        if (expected !== 0) throw stale();
        const needs = body.needsPeriod ?? null;
        if (needs !== null && (needs === SEMESTER_TYPE || !(await tx.calendarPeriodType.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key: needs } }, select: { id: true } })))) {
          throw problem(422, 'calendar.type.needs_unknown', 'That isn’t one of the institution’s special period types.');
        }
        const sortOrder = body.sortOrder ?? (await tx.calendarWindowType.count());
        const made = await tx.calendarWindowType.create({ data: { tenantId: tenant.tenantId, key, name: body.name.trim(), status: body.status, needsPeriod: needs, sortOrder }, select: { ...select, id: true } });
        await this.record(tx, tenant.tenantId, actor, 'calendar.type.saved', 'calendar_window_type', made.id, null, { key, name: made.name, status: made.status, needsPeriod: needs }, meta);
        return { key: made.key, name: made.name, needsPeriod: made.needsPeriod, status: made.status, sortOrder: made.sortOrder, version: made.version };
      }
      if (expected === 0) throw problem(409, 'calendar.type.exists', 'There’s already a type with that key.');
      if (expected !== row.version) throw stale();
      if (body.needsPeriod !== undefined && body.needsPeriod !== row.needsPeriod) throw problem(422, 'calendar.type.needs_fixed', 'The period a window type needs can’t change after it’s added.');
      const saved = await tx.calendarWindowType.update({
        where: { tenantId_key: { tenantId: tenant.tenantId, key } },
        data: { name: body.name.trim(), status: body.status, ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}), version: { increment: 1 } },
        select,
      });
      await this.record(tx, tenant.tenantId, actor, 'calendar.type.saved', 'calendar_window_type', row.id, { name: row.name, status: row.status }, { name: saved.name, status: saved.status }, meta);
      return saved;
    });
  }

  // ─── Sessions (Q3, Q6)

  async listSessions(tenant: TenantContext, actor: Actor) {
    const manages = this.manages(actor);
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => ({
      data: (await tx.academicSession.findMany({ where: manages ? {} : { status: { not: 'DRAFT' } }, orderBy: { startDay: 'desc' }, select: SESSION })).map(sessionRow),
      canManage: manages,
    }));
  }

  async session(tenant: TenantContext, actor: Actor, id: string, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => this.sessionView(tx, actor, await this.visibleSession(tx, actor, id), now));
  }

  async createSession(tenant: TenantContext, actor: Actor, body: Body<typeof CreateSessionBody>, creationKey: string, meta: SessionMeta) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const made = await tx.academicSession.findUnique({ where: { tenantId_creationKey: { tenantId: tenant.tenantId, creationKey } }, select: { id: true, createdById: true } });
      if (made) {
        if (made.createdById !== actor.userId) throw problem(409, 'calendar.key_reused', 'Idempotency key reused');
        return { view: await this.sessionView(tx, actor, await this.findSession(tx, made.id)), replayed: true };
      }
      await this.checkSessionDays(tx, { name: body.name, startDay: body.startDay, endDay: body.endDay }, null);
      let id: string;
      try {
        id = (await tx.academicSession.create({ data: { tenantId: tenant.tenantId, name: body.name, startDay: dateOf(body.startDay), endDay: dateOf(body.endDay), createdById: actor.userId, creationKey }, select: { id: true } })).id;
      } catch (err) {
        if (brokenIndex(err) === 'academic_session_tenant_id_name_key') throw problem(409, 'calendar.session.name_taken', 'There’s already a session with that name.');
        throw err;
      }
      await this.record(tx, tenant.tenantId, actor, 'calendar.session.created', 'academic_session', id, null, { name: body.name, startDay: body.startDay, endDay: body.endDay }, meta);
      return { view: await this.sessionView(tx, actor, await this.findSession(tx, id)), replayed: false };
    });
  }

  async updateSession(tenant: TenantContext, actor: Actor, id: string, body: Body<typeof UpdateSessionBody>, expected: number, meta: SessionMeta) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const s = await this.heldSession(tx, id, expected);
      if (FINISHED.includes(s.status)) throw problem(409, 'calendar.session.not_changeable', 'This session has ended, so it can’t change.');
      if (body.name !== undefined && body.name !== s.name && s.status !== 'DRAFT') throw problem(409, 'calendar.session.name_fixed', 'A session’s name can’t change once it’s scheduled.');
      const next = { name: body.name ?? s.name, startDay: body.startDay ?? dayOf(s.startDay), endDay: body.endDay ?? dayOf(s.endDay) };
      await this.checkSessionDays(tx, next, s.id);
      const outside =
        (await tx.academicPeriod.count({ where: { sessionId: s.id, OR: [{ startDay: { lt: dateOf(next.startDay) } }, { endDay: { gt: dateOf(next.endDay) } }] } })) +
        (await tx.calendarWindow.count({ where: { sessionId: s.id, OR: [{ opensAt: { lt: new Date(`${next.startDay}T00:00:00+01:00`) } }, { closesAt: { gt: new Date(`${next.endDay}T23:59:59+01:00`) } }] } }));
      if (outside > 0) throw problem(409, 'calendar.session.contents_outside', 'Its periods or windows would fall outside the new days. Move them first.');
      try {
        await tx.academicSession.update({ where: { id: s.id }, data: { name: next.name, startDay: dateOf(next.startDay), endDay: dateOf(next.endDay), version: { increment: 1 } } });
      } catch (err) {
        if (brokenIndex(err) === 'academic_session_tenant_id_name_key') throw problem(409, 'calendar.session.name_taken', 'There’s already a session with that name.');
        throw err;
      }
      await this.record(tx, tenant.tenantId, actor, 'calendar.session.changed', 'academic_session', s.id, { name: s.name, startDay: dayOf(s.startDay), endDay: dayOf(s.endDay) }, next, meta);
      return this.sessionView(tx, actor, await this.findSession(tx, s.id));
    });
  }

  async deleteSession(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta): Promise<void> {
    await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const s = await this.heldSession(tx, id, expected);
      if (s.status !== 'DRAFT') throw problem(409, 'calendar.session.not_draft', 'Only a draft session can be deleted.');
      const windows = await tx.calendarWindow.findMany({ where: { sessionId: s.id }, select: { id: true, opensAt: true } });
      // A window whose time has come is kept (T44, and the database's own guard), even in a draft: move or delete it first.
      if (windows.some((w) => changeIsConsequential(w.opensAt, new Date()))) throw problem(409, 'calendar.window.opened', 'A window that has opened is kept. Close it instead.');
      await tx.calendarWindowOverride.deleteMany({ where: { windowId: { in: windows.map((w) => w.id) } } });
      await tx.calendarWindow.deleteMany({ where: { sessionId: s.id } });
      await tx.academicPeriod.deleteMany({ where: { sessionId: s.id } });
      await tx.academicSession.delete({ where: { id: s.id } });
      await this.record(tx, tenant.tenantId, actor, 'calendar.session.deleted', 'academic_session', s.id, { name: s.name }, { deleted: true }, meta);
    });
  }

  /** Q3: a draft is scheduled; its name is fixed from now and everyone sees it. */
  async scheduleSession(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta) {
    return this.move(tenant, actor, id, expected, 'SCHEDULED', meta, async (tx, s) => {
      await tx.academicSession.update({ where: { id: s.id }, data: { status: 'SCHEDULED', scheduledAt: new Date(), version: { increment: 1 } } });
    });
  }

  /**
   * Q6: the scheduled session becomes the active one with its first semester; the session active before is completed (its
   * active semester first), in this one transaction. Step-up (the route's).
   */
  async activateSession(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta, now = new Date()) {
    return this.move(tenant, actor, id, expected, 'ACTIVE', meta, async (tx, s) => {
      await this.activate(tx, tenant.tenantId, actor, s, now, meta);
    });
  }

  /** Q6's activation, shared with the rollover's worker (spec 0049 PR B; `meta` undefined there). `s` is held. */
  async activate(tx: Tx, tenantId: string, actor: Actor, s: { id: string; name: string }, now: Date, meta: SessionMeta | undefined): Promise<void> {
    const periods = await tx.academicPeriod.findMany({ where: { sessionId: s.id }, select: { id: true, typeKey: true, number: true } });
    const first = firstSemester(periods.map((p) => ({ ...p, kind: p.typeKey === SEMESTER_TYPE ? 'SEMESTER' : p.typeKey })));
    if (!first) throw problem(422, 'calendar.session.no_semester', 'Add at least one semester before making the session active.');
    const before = await tx.academicSession.findFirst({ where: { status: 'ACTIVE' }, select: { id: true, name: true } });
    if (before) {
      await tx.academicPeriod.updateMany({ where: { sessionId: before.id, status: 'ACTIVE' }, data: { status: 'COMPLETED', version: { increment: 1 } } });
      await tx.academicSession.update({ where: { id: before.id }, data: { status: 'COMPLETED', completedAt: now, version: { increment: 1 } } });
      await this.record(tx, tenantId, actor, 'calendar.session.completed', 'academic_session', before.id, { status: 'ACTIVE' }, { status: 'COMPLETED', next: s.name }, meta);
    }
    await tx.academicSession.update({ where: { id: s.id }, data: { status: 'ACTIVE', activatedAt: now, activatedById: actor.userId, version: { increment: 1 } } });
    await tx.academicPeriod.update({ where: { id: first.id }, data: { status: 'ACTIVE', startedAt: now, version: { increment: 1 } } });
    await this.record(tx, tenantId, actor, 'calendar.session.activated', 'academic_session', s.id, { status: 'SCHEDULED' }, { status: 'ACTIVE', semester: first.id, previous: before?.name ?? null }, meta);
  }

  async archiveSession(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta) {
    return this.move(tenant, actor, id, expected, 'ARCHIVED', meta, async (tx, s) => {
      await tx.academicSession.update({ where: { id: s.id }, data: { status: 'ARCHIVED', archivedAt: new Date(), version: { increment: 1 } } });
    });
  }

  // ─── Periods (Q4, Q6)

  async createPeriod(tenant: TenantContext, actor: Actor, sessionId: string, body: Body<typeof CreatePeriodBody>, meta: SessionMeta) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const s = await this.heldSession(tx, sessionId, null);
      if (FINISHED.includes(s.status)) throw problem(409, 'calendar.session.not_changeable', 'This session has ended, so it can’t change.');
      const type = await tx.calendarPeriodType.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key: body.typeKey } }, select: { status: true } });
      if (!type || type.status !== 'ACTIVE') throw problem(422, 'calendar.period.type_unknown', 'That isn’t one of the institution’s period types.');
      const p: PeriodDays = { kind: kindOf(body.typeKey), number: body.number ?? null, name: body.name, startDay: body.startDay, endDay: body.endDay };
      const issue = periodProblem(p, sessionDays(s), await this.siblings(tx, s.id));
      if (issue) throw refuse(issue);
      const made = await tx.academicPeriod.create({
        data: { tenantId: tenant.tenantId, sessionId: s.id, typeKey: body.typeKey, number: body.number ?? null, name: body.name.trim(), startDay: dateOf(body.startDay), endDay: dateOf(body.endDay) },
        select: PERIOD,
      });
      await this.record(tx, tenant.tenantId, actor, 'calendar.period.created', 'academic_period', made.id, null, { session: s.name, typeKey: body.typeKey, number: body.number ?? null, name: made.name, startDay: body.startDay, endDay: body.endDay }, meta);
      return periodView(made);
    });
  }

  async updatePeriod(tenant: TenantContext, actor: Actor, id: string, body: Body<typeof UpdatePeriodBody>, expected: number, meta: SessionMeta) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const p = await this.heldPeriod(tx, id, expected);
      const s = await this.findSession(tx, p.sessionId);
      if (FINISHED.includes(s.status)) throw problem(409, 'calendar.session.not_changeable', 'This session has ended, so it can’t change.');
      const next: PeriodDays = { id: p.id, kind: kindOf(p.typeKey), number: p.number, name: body.name ?? p.name, startDay: body.startDay ?? dayOf(p.startDay), endDay: body.endDay ?? dayOf(p.endDay) };
      const issue = periodProblem(next, sessionDays(s), await this.siblings(tx, s.id));
      if (issue) throw refuse(issue);
      const saved = await tx.academicPeriod.update({ where: { id: p.id }, data: { name: next.name.trim(), startDay: dateOf(next.startDay), endDay: dateOf(next.endDay), version: { increment: 1 } }, select: PERIOD });
      await this.record(tx, tenant.tenantId, actor, 'calendar.period.changed', 'academic_period', p.id, { name: p.name, startDay: dayOf(p.startDay), endDay: dayOf(p.endDay) }, { name: saved.name, startDay: next.startDay, endDay: next.endDay }, meta);
      return periodView(saved);
    });
  }

  async deletePeriod(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta): Promise<void> {
    await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const p = await this.heldPeriod(tx, id, expected);
      if (p.status !== 'SCHEDULED') throw problem(409, 'calendar.period.started', 'A period that has started can’t be deleted.');
      if ((await tx.calendarWindow.count({ where: { periodId: p.id } })) > 0) throw problem(409, 'calendar.period.has_windows', 'Delete or move its windows first.');
      await tx.academicPeriod.delete({ where: { id: p.id } });
      await this.record(tx, tenant.tenantId, actor, 'calendar.period.deleted', 'academic_period', p.id, { name: p.name }, { deleted: true }, meta);
    });
  }

  /** Q6: start the active session's next semester; the one running is completed. Step-up (the route's). */
  async startPeriod(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const p = await this.heldPeriod(tx, id, expected);
      const s = await this.findSession(tx, p.sessionId);
      const periods = await tx.academicPeriod.findMany({ where: { sessionId: s.id }, select: { id: true, typeKey: true, number: true, status: true } });
      const running = periods.find((x) => x.status === 'ACTIVE');
      const next = running ? nextSemester(periods.map((x) => ({ ...x, kind: kindOf(x.typeKey) })), running) : null;
      if (s.status !== 'ACTIVE' || !running || !next || next.id !== p.id) throw problem(409, 'calendar.period.not_next', 'Only the active session’s next semester can be started.');
      await tx.academicPeriod.update({ where: { id: running.id }, data: { status: 'COMPLETED', version: { increment: 1 } } });
      const saved = await tx.academicPeriod.update({ where: { id: p.id }, data: { status: 'ACTIVE', startedAt: now, version: { increment: 1 } }, select: PERIOD });
      await this.record(tx, tenant.tenantId, actor, 'calendar.period.started', 'academic_period', p.id, { active: running.id }, { active: p.id, session: s.name }, meta);
      return periodView(saved);
    });
  }

  // ─── Windows (Q9, Q10) and overrides (Q11)

  async createWindow(tenant: TenantContext, actor: Actor, sessionId: string, body: Body<typeof CreateWindowBody>, creationKey: string, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const made = await tx.calendarWindow.findUnique({ where: { tenantId_creationKey: { tenantId: tenant.tenantId, creationKey } }, select: { id: true, createdById: true } });
      if (made) {
        if (made.createdById !== actor.userId) throw problem(409, 'calendar.key_reused', 'Idempotency key reused');
        return { view: await this.windowView(tx, actor, made.id, now), replayed: true };
      }
      const s = await this.heldSession(tx, sessionId, null);
      if (FINISHED.includes(s.status)) throw problem(409, 'calendar.session.not_changeable', 'This session has ended, so it can’t change.');
      const type = await tx.calendarWindowType.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key: body.typeKey } }, select: { status: true, needsPeriod: true } });
      if (!type || type.status !== 'ACTIVE') throw problem(422, 'calendar.window.type_unknown', 'That isn’t one of the institution’s window types.');
      const periodId = body.periodId ?? null;
      if (periodId !== null && !UUID.test(periodId)) throw notFound('calendar.period_not_found');
      const period = periodId === null ? null : await tx.academicPeriod.findFirst({ where: { id: periodId, sessionId: s.id }, select: { id: true, typeKey: true } });
      if (periodId !== null && !period) throw notFound('calendar.period_not_found');
      const needs = windowPeriodProblem(type, period ? { kind: period.typeKey } : null);
      if (needs) throw refuse(needs);
      const times = bothTimes(body);
      const issue = windowTimesProblem(times, sessionDays(s));
      if (issue) throw refuse(issue);
      let id: string;
      try {
        id = (await tx.calendarWindow.create({ data: { tenantId: tenant.tenantId, sessionId: s.id, periodId, typeKey: body.typeKey, ...times, createdById: actor.userId, creationKey }, select: { id: true } })).id;
      } catch (err) {
        const index = brokenIndex(err);
        if (index === 'calendar_window_session_type_key' || index === 'calendar_window_period_type_key') throw problem(409, 'calendar.window.duplicate', 'There’s already a window of this kind for that period.');
        throw err;
      }
      await this.change(tx, tenant.tenantId, actor, { windowId: id, kind: 'CREATED', newOpensAt: times.opensAt, newClosesAt: times.closesAt });
      await this.record(tx, tenant.tenantId, actor, 'calendar.window.created', 'calendar_window', id, null, { session: s.name, typeKey: body.typeKey, periodId, opensAt: times.opensAt.toISOString(), closesAt: times.closesAt.toISOString() }, meta);
      return { view: await this.windowView(tx, actor, id, now), replayed: false };
    });
  }

  async window(tenant: TenantContext, actor: Actor, id: string, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => this.windowView(tx, actor, (await this.visibleWindow(tx, actor, id)).id, now));
  }

  /** Q10: new times; once it has opened, with step-up and a reason, old and new kept. */
  async updateWindow(tenant: TenantContext, actor: Actor, id: string, body: Body<typeof UpdateWindowBody>, expected: number, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const w = await this.heldWindow(tx, id, expected);
      const s = await this.findSession(tx, w.sessionId);
      if (FINISHED.includes(s.status)) throw problem(409, 'calendar.session.not_changeable', 'This session has ended, so it can’t change.');
      const consequential = changeIsConsequential(w.opensAt, now);
      if (consequential) {
        requireStepUp(actor, now);
        if (!body.reason) throw problem(422, 'calendar.window.reason_needed', 'This window has opened, so say why it’s changing.');
      }
      const times = { opensAt: openingOf(body) ?? w.opensAt, closesAt: closingOf(body) ?? w.closesAt };
      const issue = windowTimesProblem(times, sessionDays(s));
      if (issue) throw refuse(issue);
      await tx.calendarWindow.update({ where: { id: w.id }, data: { ...times, version: { increment: 1 } } });
      await this.change(tx, tenant.tenantId, actor, { windowId: w.id, kind: 'CHANGED', oldOpensAt: w.opensAt, oldClosesAt: w.closesAt, newOpensAt: times.opensAt, newClosesAt: times.closesAt, reason: body.reason ?? null });
      await this.record(tx, tenant.tenantId, actor, 'calendar.window.changed', 'calendar_window', w.id, { opensAt: w.opensAt.toISOString(), closesAt: w.closesAt.toISOString() }, { opensAt: times.opensAt.toISOString(), closesAt: times.closesAt.toISOString(), reason: body.reason ?? null }, meta, consequential ? (body.reason ?? null) : null);
      return this.windowView(tx, actor, w.id, now);
    });
  }

  /** Q9, T44: only a window that hasn't opened, and none of whose overrides has, is deleted; its history stays. */
  async deleteWindow(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta, now = new Date()): Promise<void> {
    await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const w = await this.heldWindow(tx, id, expected);
      const overrides = await tx.calendarWindowOverride.findMany({ where: { windowId: w.id }, select: { opensAt: true } });
      if (changeIsConsequential(w.opensAt, now) || overrides.some((o) => changeIsConsequential(o.opensAt, now))) throw problem(409, 'calendar.window.opened', 'A window that has opened is kept. Close it instead.');
      await tx.calendarWindowOverride.deleteMany({ where: { windowId: w.id } });
      await tx.calendarWindow.delete({ where: { id: w.id } });
      await this.change(tx, tenant.tenantId, actor, { windowId: w.id, kind: 'DELETED', oldOpensAt: w.opensAt, oldClosesAt: w.closesAt });
      await this.record(tx, tenant.tenantId, actor, 'calendar.window.deleted', 'calendar_window', w.id, { typeKey: w.typeKey }, { deleted: true }, meta);
    });
  }

  /** Q10: an open window closed now, with a reason. Step-up (the route's). */
  async closeWindow(tenant: TenantContext, actor: Actor, id: string, reason: string, expected: number, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const w = await this.heldWindow(tx, id, expected);
      // Closed from this moment: a window is open up to and including its closing instant, so it closes the instant before.
      const closesAt = new Date(now.getTime() - 1);
      if (windowState(w, now) !== 'OPEN' || closesAt.getTime() <= w.opensAt.getTime()) throw problem(409, 'calendar.window.not_open', 'Only an open window can be closed early.');
      await tx.calendarWindow.update({ where: { id: w.id }, data: { closesAt, version: { increment: 1 } } });
      await this.change(tx, tenant.tenantId, actor, { windowId: w.id, kind: 'CLOSED', oldOpensAt: w.opensAt, oldClosesAt: w.closesAt, newOpensAt: w.opensAt, newClosesAt: closesAt, reason });
      await this.record(tx, tenant.tenantId, actor, 'calendar.window.closed', 'calendar_window', w.id, { closesAt: w.closesAt.toISOString() }, { closesAt: closesAt.toISOString() }, meta, reason);
      return this.windowView(tx, actor, w.id, now);
    });
  }

  /**
   * Q11: other times for a unit or a programme (one per window and scope: set again, it changes). Once the window, the
   * override or its new times have opened, step-up. The reason is always given; the window's version guards both.
   */
  async setOverride(tenant: TenantContext, actor: Actor, windowId: string, body: Body<typeof SetOverrideBody>, expected: number, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const w = await this.heldWindow(tx, windowId, expected);
      const s = await this.findSession(tx, w.sessionId);
      if (FINISHED.includes(s.status)) throw problem(409, 'calendar.session.not_changeable', 'This session has ended, so it can’t change.');
      const scope = body.unitId !== undefined ? { unitId: await this.unit(tx, body.unitId) } : { programmeId: (await this.programmes.place(tx, body.programmeId ?? '', 'calendar.programme_not_found')).id };
      const times = bothTimes(body);
      const issue = windowTimesProblem(times, sessionDays(s));
      if (issue) throw refuse(issue);
      const existing = await tx.calendarWindowOverride.findFirst({ where: { windowId: w.id, ...scope }, select: { id: true, opensAt: true, closesAt: true } });
      const earliest = Math.min(w.opensAt.getTime(), times.opensAt.getTime(), existing?.opensAt.getTime() ?? Infinity);
      const consequential = changeIsConsequential(new Date(earliest), now);
      if (consequential) requireStepUp(actor, now);
      const reason = body.reason.trim();
      const overrideId = existing
        ? (await tx.calendarWindowOverride.update({ where: { id: existing.id }, data: { ...times, reason, version: { increment: 1 } }, select: { id: true } })).id
        : (await tx.calendarWindowOverride.create({ data: { tenantId: tenant.tenantId, windowId: w.id, ...scope, ...times, reason, createdById: actor.userId }, select: { id: true } })).id;
      await tx.calendarWindow.update({ where: { id: w.id }, data: { version: { increment: 1 } } });
      await this.change(tx, tenant.tenantId, actor, { windowId: w.id, overrideId, kind: 'OVERRIDE_SET', ...scope, oldOpensAt: existing?.opensAt ?? null, oldClosesAt: existing?.closesAt ?? null, newOpensAt: times.opensAt, newClosesAt: times.closesAt, reason });
      await this.record(tx, tenant.tenantId, actor, 'calendar.override.set', 'calendar_window', w.id, existing ? { opensAt: existing.opensAt.toISOString(), closesAt: existing.closesAt.toISOString() } : null, { ...scope, opensAt: times.opensAt.toISOString(), closesAt: times.closesAt.toISOString() }, meta, reason);
      return this.windowView(tx, actor, w.id, now);
    });
  }

  /** Q11: removed; once it or its window has opened, with step-up and a reason. The window's If-Match guards it. */
  async removeOverride(tenant: TenantContext, actor: Actor, id: string, body: Body<typeof RemoveOverrideBody>, expected: number, meta: SessionMeta, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const o = UUID.test(id) ? await tx.calendarWindowOverride.findUnique({ where: { id }, select: { id: true, windowId: true, unitId: true, programmeId: true, opensAt: true, closesAt: true } }) : null;
      if (!o) throw notFound();
      const w = await this.heldWindow(tx, o.windowId, expected);
      const s = await this.findSession(tx, w.sessionId);
      if (FINISHED.includes(s.status)) throw problem(409, 'calendar.session.not_changeable', 'This session has ended, so it can’t change.');
      const consequential = changeIsConsequential(new Date(Math.min(w.opensAt.getTime(), o.opensAt.getTime())), now);
      if (consequential) {
        requireStepUp(actor, now);
        if (!body.reason) throw problem(422, 'calendar.window.reason_needed', 'This window has opened, so say why it’s changing.');
      }
      await tx.calendarWindowOverride.delete({ where: { id: o.id } });
      await tx.calendarWindow.update({ where: { id: w.id }, data: { version: { increment: 1 } } });
      await this.change(tx, tenant.tenantId, actor, { windowId: w.id, overrideId: o.id, kind: 'OVERRIDE_REMOVED', unitId: o.unitId, programmeId: o.programmeId, oldOpensAt: o.opensAt, oldClosesAt: o.closesAt, reason: body.reason ?? null });
      await this.record(tx, tenant.tenantId, actor, 'calendar.override.removed', 'calendar_window', w.id, { unitId: o.unitId, programmeId: o.programmeId, opensAt: o.opensAt.toISOString(), closesAt: o.closesAt.toISOString() }, { removed: true }, meta, body.reason ?? null);
      return this.windowView(tx, actor, w.id, now);
    });
  }

  // ─── Which window applies (Q12, Q13)

  async applies(tenant: TenantContext, actor: Actor, windowId: string, programmeId: () => string, now = new Date()): Promise<z.infer<typeof AppliedWindow>> {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const w = await this.visibleWindow(tx, actor, windowId);
      const place = await this.programmes.place(tx, programmeId(), 'calendar.programme_not_found');
      const overrides = await tx.calendarWindowOverride.findMany({ where: { windowId: w.id }, select: OVERRIDE });
      return applied(w, overrides, place, now);
    });
  }

  async programmeWindows(tenant: TenantContext, actor: Actor, programmeId: string, sessionId: string | undefined, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const place = await this.programmes.place(tx, programmeId, 'calendar.programme_not_found');
      const s = sessionId === undefined ? await tx.academicSession.findFirst({ where: { status: 'ACTIVE' }, select: SESSION }) : await this.visibleSession(tx, actor, sessionId, 'calendar.session_not_found');
      if (!s) return { session: null, data: [] };
      const windows = await tx.calendarWindow.findMany({ where: { sessionId: s.id }, orderBy: { opensAt: 'asc' }, select: WINDOW });
      const overrides = await tx.calendarWindowOverride.findMany({ where: { windowId: { in: windows.map((w) => w.id) } }, select: OVERRIDE });
      return { session: sessionRow(s), data: windows.map((w) => applied(w, overrides.filter((o) => o.windowId === w.id), place, now)) };
    });
  }

  // ─── Shared reads and checks

  private async checkSessionDays(tx: Tx, s: { name: string; startDay: string; endDay: string }, self: string | null): Promise<void> {
    const issue = sessionDaysProblem(s);
    if (issue) throw refuse(issue);
    // A name already used: its own answer, before the overlap (the same name has the same years, so it would overlap too).
    const named = await tx.academicSession.findFirst({ where: { name: s.name, ...(self ? { id: { not: self } } : {}) }, select: { id: true } });
    if (named) throw problem(409, 'calendar.session.name_taken', 'There’s already a session with that name.');
    const others = await tx.academicSession.findMany({ where: self ? { id: { not: self } } : {}, select: { name: true, startDay: true, endDay: true } });
    const overlap = sessionOverlapProblem(s, others.map((o) => ({ name: o.name, startDay: dayOf(o.startDay), endDay: dayOf(o.endDay) })));
    if (overlap) throw refuse(overlap);
  }

  private async move(tenant: TenantContext, actor: Actor, id: string, expected: number, to: SessionStatus, meta: SessionMeta, apply: (tx: Tx, s: SessionRowDb) => Promise<void>) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const s = await this.heldSession(tx, id, expected);
      if (!sessionMayMove(s.status, to)) throw problem(409, 'calendar.session.wrong_state', 'The session isn’t in a state that allows this.');
      try {
        await apply(tx, s);
      } catch (err) {
        if (brokenIndex(err) === 'academic_session_one_active_key' || brokenIndex(err) === 'academic_period_one_active_key') throw problem(409, 'calendar.session.wrong_state', 'Another session was made active meanwhile.');
        throw err;
      }
      if (to !== 'ACTIVE') await this.record(tx, tenant.tenantId, actor, `calendar.session.${to === 'SCHEDULED' ? 'scheduled' : 'archived'}`, 'academic_session', s.id, { status: s.status }, { status: to }, meta);
      return this.sessionView(tx, actor, await this.findSession(tx, s.id));
    });
  }

  private findSession = (tx: Tx, id: string): Promise<SessionRowDb> => tx.academicSession.findUniqueOrThrow({ where: { id }, select: SESSION });

  /** A session this person may see: a draft only for those who manage the calendar; anything else is 404. */
  private async visibleSession(tx: Tx, actor: Actor, id: string, missing = 'resource.not_found'): Promise<SessionRowDb> {
    const s = UUID.test(id) ? await tx.academicSession.findUnique({ where: { id }, select: SESSION }) : null;
    if (!s || (s.status === 'DRAFT' && !this.manages(actor))) throw notFound(missing);
    return s;
  }

  /** The session, its row held for this transaction; `expected` its If-Match version (null: none asked). */
  private async heldSession(tx: Tx, id: string, expected: number | null): Promise<SessionRowDb> {
    if (!UUID.test(id)) throw notFound();
    const held = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM academic_session WHERE id = ${id}::uuid FOR UPDATE`;
    if (held.length === 0) throw notFound();
    const s = await this.findSession(tx, id);
    if (expected !== null && s.version !== expected) throw stale();
    return s;
  }

  private async heldPeriod(tx: Tx, id: string, expected: number): Promise<PeriodRowDb> {
    if (!UUID.test(id)) throw notFound();
    const held = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM academic_period WHERE id = ${id}::uuid FOR UPDATE`;
    if (held.length === 0) throw notFound();
    const p = await tx.academicPeriod.findUniqueOrThrow({ where: { id }, select: PERIOD });
    if (p.version !== expected) throw stale();
    return p;
  }

  private async heldWindow(tx: Tx, id: string, expected: number): Promise<WindowRowDb> {
    if (!UUID.test(id)) throw notFound();
    const held = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM calendar_window WHERE id = ${id}::uuid FOR UPDATE`;
    if (held.length === 0) throw notFound();
    const w = await tx.calendarWindow.findUniqueOrThrow({ where: { id }, select: WINDOW });
    if (w.version !== expected) throw stale();
    return w;
  }

  /** A window in a session this person may see. */
  private async visibleWindow(tx: Tx, actor: Actor, id: string): Promise<WindowRowDb> {
    const w = UUID.test(id) ? await tx.calendarWindow.findUnique({ where: { id }, select: { ...WINDOW, session: { select: { status: true } } } }) : null;
    if (!w || (w.session.status === 'DRAFT' && !this.manages(actor))) throw notFound();
    return w;
  }

  private async siblings(tx: Tx, sessionId: string): Promise<PeriodDays[]> {
    return (await tx.academicPeriod.findMany({ where: { sessionId }, select: { id: true, typeKey: true, number: true, name: true, startDay: true, endDay: true } })).map((x) => ({
      id: x.id,
      kind: kindOf(x.typeKey),
      number: x.number,
      name: x.name,
      startDay: dayOf(x.startDay),
      endDay: dayOf(x.endDay),
    }));
  }

  private async unit(tx: Tx, id: string): Promise<string> {
    const u = UUID.test(id) ? await tx.orgUnit.findUnique({ where: { id }, select: { id: true, state: true } }) : null;
    if (!u || u.state === 'ARCHIVED') throw notFound('calendar.unit_not_found');
    return u.id;
  }

  private async sessionView(tx: Tx, actor: Actor, s: SessionRowDb, now = new Date()): Promise<z.infer<typeof SessionView>> {
    const periods = await tx.academicPeriod.findMany({ where: { sessionId: s.id }, orderBy: [{ startDay: 'asc' }, { number: 'asc' }], select: PERIOD });
    const windows = await tx.calendarWindow.findMany({ where: { sessionId: s.id }, orderBy: { opensAt: 'asc' }, select: WINDOW });
    return {
      ...sessionRow(s),
      scheduledAt: s.scheduledAt?.toISOString() ?? null,
      activatedAt: s.activatedAt?.toISOString() ?? null,
      completedAt: s.completedAt?.toISOString() ?? null,
      archivedAt: s.archivedAt?.toISOString() ?? null,
      periods: periods.map(periodView),
      windows: windows.map((w) => brief(w, now)),
      canManage: this.manages(actor),
    };
  }

  private async windowView(tx: Tx, actor: Actor, id: string, now: Date): Promise<z.infer<typeof WindowView>> {
    const w = await tx.calendarWindow.findUniqueOrThrow({ where: { id }, select: { ...WINDOW, session: { select: { id: true, name: true, status: true } }, period: { select: { id: true, name: true } } } });
    const manages = this.manages(actor);
    const overrides = await tx.calendarWindowOverride.findMany({ where: { windowId: id }, orderBy: { createdAt: 'asc' }, select: OVERRIDE });
    const changes = manages ? await tx.calendarWindowChange.findMany({ where: { windowId: id }, orderBy: { at: 'asc' } }) : null;
    const scopes = changes ? await this.scopeNames(tx, changes) : new Map<string, z.infer<typeof OverrideView>['scope']>();
    const people = new Map<string, { id: string; displayName: string }>(changes ? (await tx.userAccount.findMany({ where: { id: { in: [...new Set(changes.map((c) => c.byId))] } }, select: { id: true, displayName: true } })).map((u) => [u.id, u]) : []);
    return {
      ...brief(w, now),
      session: w.session,
      period: w.period,
      overrideList: overrides.map((o) => overrideView(o, now, manages)),
      changes:
        changes?.map((c) => ({
          kind: c.kind,
          scope: c.unitId ? (scopes.get(c.unitId) ?? null) : c.programmeId ? (scopes.get(c.programmeId) ?? null) : null,
          oldOpensAt: c.oldOpensAt?.toISOString() ?? null,
          oldClosesAt: c.oldClosesAt?.toISOString() ?? null,
          newOpensAt: c.newOpensAt?.toISOString() ?? null,
          newClosesAt: c.newClosesAt?.toISOString() ?? null,
          reason: c.reason,
          by: people.get(c.byId) ?? { id: c.byId, displayName: 'Someone' },
          at: c.at.toISOString(),
        })) ?? null,
      canManage: manages,
    };
  }

  private async scopeNames(tx: Tx, changes: readonly { unitId: string | null; programmeId: string | null }[]) {
    const unitIds = [...new Set(changes.flatMap((c) => (c.unitId ? [c.unitId] : [])))];
    const programmeIds = [...new Set(changes.flatMap((c) => (c.programmeId ? [c.programmeId] : [])))];
    const out = new Map<string, z.infer<typeof OverrideView>['scope']>();
    for (const u of await tx.orgUnit.findMany({ where: { id: { in: unitIds } }, select: { id: true, name: true, code: true } })) out.set(u.id, { kind: 'UNIT', unit: u });
    for (const p of await tx.programme.findMany({ where: { id: { in: programmeIds } }, select: { id: true, name: true } })) out.set(p.id, { kind: 'PROGRAMME', programme: p });
    return out;
  }

  private async change(
    tx: Tx,
    tenantId: string,
    actor: Actor,
    c: { windowId: string; overrideId?: string; kind: 'CREATED' | 'CHANGED' | 'CLOSED' | 'DELETED' | 'OVERRIDE_SET' | 'OVERRIDE_REMOVED'; unitId?: string | null; programmeId?: string | null; oldOpensAt?: Date | null; oldClosesAt?: Date | null; newOpensAt?: Date | null; newClosesAt?: Date | null; reason?: string | null },
  ): Promise<void> {
    await tx.calendarWindowChange.create({ data: { tenantId, byId: actor.userId, ...c } });
  }

  private async record(tx: Tx, tenantId: string, actor: Actor, action: string, entityType: string, entityId: string, before: object | null, after: object, meta: SessionMeta | undefined, reason: string | null = null): Promise<void> {
    await this.audit.write(tx, tenantId, { actorType: 'USER', actorId: actor.userId, action, entityType, entityId, ...(before ? { before } : {}), after, reason, ...SessionService.auditMeta(meta) });
  }
}

// ─── Views

/** Both times, which the contract requires on a create (Q7): an instant or a day each. */
function bothTimes(b: { opensAt?: string | undefined; opensOn?: string | undefined; closesAt?: string | undefined; closesOn?: string | undefined }): { opensAt: Date; closesAt: Date } {
  const opensAt = openingOf(b);
  const closesAt = closingOf(b);
  if (!opensAt || !closesAt) throw problem(400, 'request.invalid', 'Give when it opens and when it closes.');
  return { opensAt, closesAt };
}

const kindOf = (typeKey: string): string => (typeKey === SEMESTER_TYPE ? 'SEMESTER' : typeKey);
const sessionDays = (s: SessionRowDb) => ({ name: s.name, startDay: dayOf(s.startDay), endDay: dayOf(s.endDay) });
const sessionRow = (s: Pick<SessionRowDb, 'id' | 'name' | 'startDay' | 'endDay' | 'status' | 'version'>) => ({ id: s.id, name: s.name, startDay: dayOf(s.startDay), endDay: dayOf(s.endDay), status: s.status, version: s.version });

function periodView(p: PeriodRowDb): z.infer<typeof PeriodView> {
  return {
    id: p.id,
    sessionId: p.sessionId,
    typeKey: p.typeKey,
    typeName: p.type.name,
    special: p.typeKey !== SEMESTER_TYPE,
    number: p.number,
    name: p.name,
    startDay: dayOf(p.startDay),
    endDay: dayOf(p.endDay),
    status: p.status,
    startedAt: p.startedAt?.toISOString() ?? null,
    version: p.version,
  };
}

function brief(w: WindowRowDb, now: Date): z.infer<typeof WindowBrief> {
  return {
    id: w.id,
    sessionId: w.sessionId,
    periodId: w.periodId,
    typeKey: w.typeKey,
    typeName: w.type.name,
    opensAt: w.opensAt.toISOString(),
    closesAt: w.closesAt.toISOString(),
    state: windowState(w, now),
    overrides: w._count.overrides,
    version: w.version,
  };
}

function scopeOf(o: OverrideRowDb): z.infer<typeof OverrideView>['scope'] {
  return o.unit ? { kind: 'UNIT', unit: o.unit } : { kind: 'PROGRAMME', programme: o.programme ?? { id: o.programmeId ?? '', name: '' } };
}

function overrideView(o: OverrideRowDb, now: Date, manages: boolean): z.infer<typeof OverrideView> {
  return { id: o.id, scope: scopeOf(o), opensAt: o.opensAt.toISOString(), closesAt: o.closesAt.toISOString(), state: windowState(o, now), reason: manages ? o.reason : null, version: o.version };
}

const timesOf = (o: OverrideRowDb): OverrideTimes => ({
  id: o.id,
  opensAt: o.opensAt,
  closesAt: o.closesAt,
  scope: o.unitId ? { kind: 'UNIT', unitId: o.unitId } : { kind: 'PROGRAMME', programmeId: o.programmeId ?? '' },
});

function applied(w: WindowRowDb, overrides: readonly OverrideRowDb[], place: { id: string; name: string; unitPath: readonly string[] }, now: Date): z.infer<typeof AppliedWindow> {
  const r = whichWindowApplies(w, overrides.map(timesOf), { programmeId: place.id, unitPath: place.unitPath });
  const byId = new Map(overrides.map((o) => [o.id, o]));
  const d = r.decidedBy;
  return {
    window: { id: w.id, typeKey: w.typeKey, typeName: w.type.name, periodId: w.periodId },
    programme: { id: place.id, name: place.name },
    opensAt: r.opensAt.toISOString(),
    closesAt: r.closesAt.toISOString(),
    state: windowState(r, now),
    decidedBy:
      d.kind === 'WINDOW'
        ? { kind: 'WINDOW' }
        : d.kind === 'PROGRAMME'
          ? { kind: 'PROGRAMME', overrideId: d.overrideId }
          : { kind: 'UNIT', overrideId: d.overrideId, unit: byId.get(d.overrideId)?.unit ?? { id: d.unitId, name: '', code: null }, stepsAboveOwner: d.stepsAboveOwner },
    passedOver: r.passedOver.flatMap((x) => {
      const o = byId.get(x.overrideId);
      return o ? [{ overrideId: x.overrideId, scope: scopeOf(o), why: x.why }] : [];
    }),
  };
}
