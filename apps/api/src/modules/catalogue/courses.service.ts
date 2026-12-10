// Spec 0047 Q15 to Q18: courses. Reading isn't limited by scope (Q24); every change is decided on the loaded course, by the
// unit that owns it. Each write runs in one transaction: the lists held, the course's row locked, its version checked, the
// rules checked (packages/domain), the rows written, then its change row with the whole state after it, and its audit.
import { Injectable } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import {
  contactHours,
  courseCodeProblem,
  courseCodeSearch,
  COURSE_LIMITS,
  courseOwnerProblem,
  creditUnitsProblem,
  normaliseCourseCode,
  usualSemesterProblem,
  type CatalogueProblem,
  type ContactHours,
  type CourseStatus,
} from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { decodeCursor, encodeCursor } from '../../shared/http/cursor.js';
import { stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { holds, orgUnit } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { badCursor, brokenIndex, dayOf, effectiveDay, holdUnits, lockListsShared, notFound, problem, refuse, UUID, type HeldUnit } from './catalogue-support.js';
import {
  COURSE_CHANGE_SELECT,
  courseChangeData,
  courseDifference,
  courseFacts,
  loadCourse,
  stateOfCourse,
  stateOfCourseChange,
  type CourseChangeKind,
  type CourseState,
  type LoadedCourse,
} from './course-state.js';
import { forAudit } from './state-support.js';

interface Dated {
  effectiveFrom?: string | undefined;
  reason?: string | undefined;
}
export interface CreateCourse extends Dated {
  code: string;
  title: string;
  description?: string | null | undefined;
  creditUnits: number;
  levelId?: string | null | undefined;
  usualSemester?: number | null | undefined;
  ownerId: string;
  tagIds?: string[] | undefined;
  contactHours?: ContactHours[] | undefined;
}
export type UpdateCourse = { [K in keyof CreateCourse]?: CreateCourse[K] | undefined };
export interface CourseFilter {
  q?: string | undefined;
  unitId?: string | undefined;
  levelId?: string | undefined;
  tagId?: string | undefined;
  semester?: '1' | '2' | '3' | undefined;
  status?: CourseStatus | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

const MANAGE = 'catalogue.course.manage';
const REF = { id: true, key: true, name: true } as const;
const check = (p: CatalogueProblem | null): void => {
  if (p) throw refuse(p);
};
const codeTaken = () => problem(409, 'catalogue.course.code_taken', 'Another course has that code. A retired course keeps its code.');

@Injectable()
export class CoursesService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
  ) {}

  // ─── Reads (Q24)

  async list(tenant: TenantContext, q: CourseFilter) {
    const limit = q.limit ?? 50;
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && after === null) throw badCursor();
    if ([q.unitId, q.levelId, q.tagId].some((x) => x !== undefined && !UUID.test(x))) return { data: [], page: { nextCursor: null, limit, hasMore: false } };
    const code = q.q === undefined ? null : courseCodeSearch(q.q);
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      // After the cursor's code, not Prisma's cursor: that skips a row too many once the cursor's course leaves the list.
      const last = after === null ? null : await tx.course.findUnique({ where: { id: after }, select: { code: true } });
      if (after !== null && last === null) throw badCursor();
      const rows = await tx.course.findMany({
        where: {
          ...(last ? { code: { gt: last.code } } : {}),
          ...(q.q ? { OR: [{ title: { contains: q.q, mode: 'insensitive' } }, ...(code === null ? [] : [{ code: { contains: code } }])] } : {}),
          ...(q.unitId ? { owner: { path: { contains: `/${q.unitId.toLowerCase()}/` } } } : {}),
          ...(q.levelId ? { levelId: q.levelId } : {}),
          ...(q.tagId ? { tags: { some: { tagId: q.tagId } } } : {}),
          ...(q.semester ? { usualSemester: Number(q.semester) } : {}),
          status: q.status ?? 'ACTIVE',
        },
        // A code is one course's, so it orders them completely.
        orderBy: { code: 'asc' },
        take: limit + 1,
        select: {
          id: true,
          code: true,
          title: true,
          creditUnits: true,
          usualSemester: true,
          status: true,
          level: { select: REF },
          owner: { select: { id: true, name: true, code: true } },
          tags: { orderBy: { tag: { name: 'asc' } }, select: { tag: { select: REF } } },
        },
      });
      const page = rows.slice(0, limit);
      return {
        data: page.map((c) => ({ ...c, tags: c.tags.map((t) => t.tag) })),
        page: { nextCursor: rows.length > limit ? encodeCursor(page.at(-1)?.id ?? '') : null, limit, hasMore: rows.length > limit },
      };
    });
  }

  async view(tenant: TenantContext, actor: Actor, id: string, asAt: string | null = null, now = new Date()) {
    const day = asAt === null ? null : effectiveDay(asAt, now, null);
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => this.toView(tx, actor, await this.find(tx, id), day));
  }

  /** Q24: everyone who reads courses reads their history; who and why, only those who may change this one. */
  async history(tenant: TenantContext, actor: Actor, id: string) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const c = await this.find(tx, id);
      const detailed = holds(actor, MANAGE, orgUnit(c.owner));
      const changes = await tx.courseChange.findMany({ where: { courseId: c.id }, orderBy: [{ effectiveFrom: 'desc' }, { seq: 'desc' }], select: COURSE_CHANGE_SELECT });
      const facts = await courseFacts(tx, changes.map(stateOfCourseChange));
      const actors = detailed ? changes.flatMap((x) => (x.actorId ? [x.actorId] : [])) : [];
      const people = new Map((await tx.userAccount.findMany({ where: { id: { in: actors } }, select: { id: true, displayName: true } })).map((u) => [u.id, u]));
      return {
        data: facts.flatMap((state, i) => {
          const x = changes[i];
          if (!x) return [];
          return [
            {
              id: x.id,
              kinds: x.kinds,
              effectiveFrom: dayOf(x.effectiveFrom),
              recordedAt: x.createdAt.toISOString(),
              state,
              actor: x.actorId ? (people.get(x.actorId) ?? null) : null,
              reason: detailed ? x.reason : null,
            },
          ];
        }),
        detailed,
      };
    });
  }

  // ─── Writes

  /** A replay of the same key by the same person answers with its course. */
  async create(tenant: TenantContext, actor: Actor, body: CreateCourse, creationKey: string, meta: SessionMeta, now = new Date()) {
    const made = () =>
      this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        const c = await tx.course.findUnique({
          where: { tenantId_creationKey: { tenantId: tenant.tenantId, creationKey } },
          select: { id: true, changes: { where: { kinds: { has: 'CREATED' } }, select: { actorId: true } } },
        });
        if (c && c.changes[0]?.actorId !== actor.userId) throw problem(409, 'catalogue.key_reused', 'Idempotency key reused');
        return c?.id ?? null;
      });
    let id = await made();
    let replayed = id !== null;
    if (id === null) {
      try {
        id = await this.shards.tx(tenant.shardId, tenant.tenantId, (tx) => this.createWithin(tx, tenant, actor, body, { creationKey, meta, now }));
      } catch (err) {
        // Another request with the same key won the race, seen as its key or as its code: answer with its course.
        id = await made();
        if (id === null) throw conflict(err);
        replayed = true;
      }
    }
    return { view: await this.view(tenant, actor, id, null, now), replayed };
  }

  /**
   * A new course inside a transaction the caller holds. The importer's commit (Q28) writes through this too: `importId` marks
   * the audit as the import's, and `status` is the one it begins with, which no request gives.
   */
  async createWithin(
    tx: TenantTx,
    tenant: { readonly tenantId: string },
    actor: Actor,
    body: CreateCourse,
    opts: { creationKey: string | null; meta: SessionMeta | undefined; now: Date; importId?: string; status?: CourseStatus },
  ): Promise<string> {
    const { tenantId } = tenant;
    await lockListsShared(tx, tenantId);
    const owner = await this.owner(tx, actor, body.ownerId);
    if ((await tx.course.count()) >= COURSE_LIMITS.maxCourses) {
      throw problem(422, 'catalogue.course.limit_reached', `An institution can have at most ${COURSE_LIMITS.maxCourses.toLocaleString('en')} courses.`);
    }
    const code = this.code(body.code);
    check(creditUnitsProblem(body.creditUnits));
    if (body.usualSemester != null) check(usualSemesterProblem(body.usualSemester));
    const levelId = await this.level(tx, body.levelId ?? null, null);
    const tags = await this.tags(tx, body.tagIds ?? [], []);
    const hours = this.hours(body.contactHours ?? []);
    const day = effectiveDay(body.effectiveFrom, opts.now, null);
    await this.refuseTaken(tx, code);
    const { id } = await tx.course.create({
      data: {
        tenantId,
        code,
        title: body.title,
        description: body.description || null,
        creditUnits: body.creditUnits,
        levelId,
        usualSemester: body.usualSemester ?? null,
        ownerId: owner.id,
        status: opts.status ?? 'ACTIVE',
        creationKey: opts.creationKey,
      },
      select: { id: true },
    });
    await this.writeTags(tx, tenantId, id, tags);
    await this.writeHours(tx, tenantId, id, hours);
    const state = stateOfCourse(await this.find(tx, id));
    await this.record(tx, tenantId, id, state, ['CREATED'], day, actor.userId, body.reason ?? null);
    await this.audit.write(tx, tenantId, {
      actorType: 'USER',
      actorId: actor.userId,
      action: 'catalogue.course.created',
      entityType: 'course',
      entityId: id,
      after: { ...forAudit(state), effectiveFrom: day, ...(opts.importId ? { importId: opts.importId } : {}) },
      reason: body.reason ?? null,
      ...SessionService.auditMeta(opts.meta),
    });
    return id;
  }

  /** Its facts and its owner, and the correction of a code nothing depends on yet. */
  async update(tenant: TenantContext, actor: Actor, id: string, expected: number, body: UpdateCourse, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.course.updated' }, meta, now, async (tx, c) => {
      if (c.status === 'RETIRED') throw problem(422, 'catalogue.course.retired', 'This course is retired. Bring it back before changing it.');
      // T41: its new owner's unit has authority over it from then, so the permission is needed on both.
      const ownerId = body.ownerId === undefined || body.ownerId.toLowerCase() === c.ownerId ? c.ownerId : (await this.owner(tx, actor, body.ownerId)).id;
      const code = body.code === undefined ? c.code : this.code(body.code);
      if (code !== c.code) {
        if (c.codeLockedAt) throw problem(409, 'catalogue.course.code_locked', 'Records depend on this code. Add a new course with the new code, and propose an equivalence.');
        await this.refuseTaken(tx, code);
      }
      if (body.creditUnits !== undefined) check(creditUnitsProblem(body.creditUnits));
      if (body.usualSemester != null) check(usualSemesterProblem(body.usualSemester));
      const levelId = body.levelId === undefined ? c.levelId : await this.level(tx, body.levelId, c.levelId);
      const tags =
        body.tagIds === undefined
          ? null
          : await this.tags(
              tx,
              body.tagIds,
              c.tags.map((t) => t.tagId),
            );
      const hours = body.contactHours === undefined ? null : this.hours(body.contactHours);
      await tx.course.update({
        where: { id: c.id },
        data: {
          code,
          ownerId,
          levelId,
          ...(body.title === undefined ? {} : { title: body.title }),
          ...(body.description === undefined ? {} : { description: body.description || null }),
          ...(body.creditUnits === undefined ? {} : { creditUnits: body.creditUnits }),
          ...(body.usualSemester === undefined ? {} : { usualSemester: body.usualSemester }),
        },
        select: { id: true },
      });
      if (tags) {
        await tx.courseTagLink.deleteMany({ where: { courseId: c.id } });
        await this.writeTags(tx, tenant.tenantId, c.id, tags);
      }
      if (hours) {
        await tx.courseContactHours.deleteMany({ where: { courseId: c.id } });
        await this.writeHours(tx, tenant.tenantId, c.id, hours);
      }
    });
  }

  /** Q18: it stays readable and keeps its code; an equivalence can still name it. */
  async retire(tenant: TenantContext, actor: Actor, id: string, expected: number, body: Dated & { reason: string }, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.course.retired' }, meta, now, async (tx, c) => {
      if (c.status === 'RETIRED') throw problem(409, 'catalogue.course.already_retired', 'This course is already retired.');
      await tx.course.update({ where: { id: c.id }, data: { status: 'RETIRED' }, select: { id: true } });
    });
  }

  /** Q18, Q27: back under an active owner: the one it had, or another that the caller may also give courses to. */
  async reactivate(tenant: TenantContext, actor: Actor, id: string, expected: number, body: Dated & { reason: string; ownerId?: string | undefined }, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.course.reactivated' }, meta, now, async (tx, c) => {
      if (c.status !== 'RETIRED') throw problem(409, 'catalogue.course.not_retired', 'This course isn’t retired.');
      const owner = await this.owner(tx, actor, body.ownerId ?? c.ownerId);
      await tx.course.update({ where: { id: c.id }, data: { status: 'ACTIVE', ownerId: owner.id }, select: { id: true } });
    });
  }

  // ─── The shared frame, and helpers

  /**
   * One change to one course: the lists held, the row locked, the permission decided on it as loaded, its version and its
   * date checked, `write` run, then the change row with the state after it and the audit of what differs. A write that
   * changes nothing records nothing.
   */
  private async change(
    tenant: TenantContext,
    actor: Actor,
    id: string,
    expected: number,
    w: Dated & { readonly action: string },
    meta: SessionMeta,
    now: Date,
    write: (tx: TenantTx, c: LoadedCourse) => Promise<void>,
  ) {
    if (!UUID.test(id)) throw notFound();
    try {
      return await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        await lockListsShared(tx, tenant.tenantId);
        await tx.$queryRaw`SELECT 1 FROM course WHERE id = ${id}::uuid FOR UPDATE`;
        const c = await this.find(tx, id);
        enforceOn(actor, MANAGE, orgUnit(c.owner));
        if (c.version !== expected) throw stale();
        const last = await tx.courseChange.findFirstOrThrow({ where: { courseId: c.id }, orderBy: [{ effectiveFrom: 'desc' }, { seq: 'desc' }], select: { effectiveFrom: true } });
        const day = effectiveDay(w.effectiveFrom, now, dayOf(last.effectiveFrom));
        await write(tx, c);
        const after = stateOfCourse(await this.find(tx, id));
        const d = courseDifference(stateOfCourse(c), after);
        if (d.kinds.length > 0) {
          await tx.course.update({ where: { id: c.id }, data: { version: { increment: 1 } }, select: { id: true } });
          await this.record(tx, tenant.tenantId, c.id, after, d.kinds, day, actor.userId, w.reason ?? null);
          await this.audit.write(tx, tenant.tenantId, {
            actorType: 'USER',
            actorId: actor.userId,
            action: w.action,
            entityType: 'course',
            entityId: c.id,
            before: d.before,
            after: { ...d.after, effectiveFrom: day },
            reason: w.reason ?? null,
            ...SessionService.auditMeta(meta),
          });
        }
        return this.toView(tx, actor, await this.find(tx, id), null);
      });
    } catch (err) {
      throw conflict(err);
    }
  }

  private async record(tx: TenantTx, tenantId: string, courseId: string, state: CourseState, kinds: readonly CourseChangeKind[], day: string, actorId: string, reason: string | null): Promise<void> {
    await tx.courseChange.create({ data: { tenantId, courseId, kinds: [...kinds], ...courseChangeData(state), effectiveFrom: calendarDay(day), actorId, reason }, select: { id: true } });
  }

  private async find(tx: TenantTx, id: string): Promise<LoadedCourse> {
    const c = UUID.test(id) ? await loadCourse(tx, id) : null;
    if (!c) throw notFound();
    return c;
  }

  /** The unit that will own it: held, one the caller may give courses to, and one that can own a course (Q15). */
  private async owner(tx: TenantTx, actor: Actor, unitId: string): Promise<HeldUnit> {
    const [unit] = await holdUnits(tx, [unitId]);
    if (!unit) throw notFound('catalogue.unit_not_found');
    enforceOn(actor, MANAGE, orgUnit(unit), 'catalogue.unit_not_found');
    check(courseOwnerProblem(unit));
    return unit;
  }

  private code(raw: string): string {
    const code = normaliseCourseCode(raw);
    if (code === null) throw refuse(courseCodeProblem());
    return code;
  }

  /** Q15: checked here for the words; the unique index holds it against a race. Retired courses count. */
  private async refuseTaken(tx: TenantTx, code: string): Promise<void> {
    if ((await tx.course.count({ where: { code } })) > 0) throw codeTaken();
  }

  /** An archived level stays on the courses that have it, and is given to no other. */
  private async level(tx: TenantTx, id: string | null, kept: string | null): Promise<string | null> {
    if (id === null) return null;
    const level = UUID.test(id) ? await tx.courseLevel.findUnique({ where: { id }, select: { id: true, name: true, status: true } }) : null;
    if (!level) throw notFound('catalogue.level_not_found');
    if (level.status !== 'ACTIVE' && level.id !== kept) throw problem(422, 'catalogue.course.level_archived', `${level.name} is archived. Choose another course level.`);
    return level.id;
  }

  /** As a level: an archived tag stays where it is. One listed twice is one tag. */
  private async tags(tx: TenantTx, ids: readonly string[], kept: readonly string[]): Promise<string[]> {
    const wanted = [...new Set(ids.map((i) => i.toLowerCase()))];
    if (wanted.some((i) => !UUID.test(i))) throw notFound('catalogue.tag_not_found');
    const found = await tx.courseTag.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, status: true } });
    if (found.length !== wanted.length) throw notFound('catalogue.tag_not_found');
    const archived = found.find((t) => t.status !== 'ACTIVE' && !kept.includes(t.id));
    if (archived) throw problem(422, 'catalogue.course.tag_archived', `${archived.name} is archived. Choose another course tag.`);
    return wanted;
  }

  private hours(given: readonly ContactHours[]): readonly ContactHours[] {
    const hours = contactHours(given);
    if ('problem' in hours) throw refuse(hours.problem);
    return hours.ok;
  }

  private async writeTags(tx: TenantTx, tenantId: string, courseId: string, tags: readonly string[]): Promise<void> {
    if (tags.length > 0) await tx.courseTagLink.createMany({ data: tags.map((tagId) => ({ tenantId, courseId, tagId })) });
  }

  private async writeHours(tx: TenantTx, tenantId: string, courseId: string, hours: readonly ContactHours[]): Promise<void> {
    if (hours.length > 0) await tx.courseContactHours.createMany({ data: hours.map((h) => ({ tenantId, courseId, component: h.component, hours: h.hours, per: h.per })) });
  }

  private async toView(tx: TenantTx, actor: Actor, c: LoadedCourse, asAt: string | null) {
    const context = orgUnit(c.owner);
    const first = await tx.courseChange.findFirstOrThrow({ where: { courseId: c.id }, orderBy: [{ effectiveFrom: 'asc' }, { seq: 'asc' }], select: { effectiveFrom: true } });
    const upTo = asAt === null ? {} : { effectiveFrom: { lte: calendarDay(asAt) } };
    const last = await tx.courseChange.findFirst({ where: { courseId: c.id, ...upTo }, orderBy: [{ effectiveFrom: 'desc' }, { seq: 'desc' }], select: COURSE_CHANGE_SELECT });
    if (!last) throw problem(404, 'catalogue.course.not_yet', 'The course hadn’t been added by that day.');
    const [facts] = await courseFacts(tx, [asAt === null ? stateOfCourse(c) : stateOfCourseChange(last)]);
    if (!facts) throw notFound();
    return {
      id: c.id,
      ...facts,
      asAt,
      codeLocked: c.codeLockedAt !== null,
      createdOn: dayOf(first.effectiveFrom),
      lastChangedOn: dayOf(last.effectiveFrom),
      version: c.version,
      can: { manage: holds(actor, MANAGE, context), proposeEquivalence: holds(actor, 'catalogue.equivalence.propose', context) },
    };
  }
}

/** The database's last word on a race, in the API's words. */
const conflict = (err: unknown): unknown => (brokenIndex(err) === 'course_tenant_id_code_key' ? codeTaken() : err);
