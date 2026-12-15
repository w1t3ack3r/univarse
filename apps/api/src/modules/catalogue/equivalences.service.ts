// Spec 0047 Q19, Q20: equivalences between courses. One person proposes, for a course whose unit their permission covers;
// another, with the institution-wide permission and a fresh step-up, records what the academic body decided. Approved ones
// are for everyone who reads courses; proposals, names and reasons only for those who may propose or approve there (Q24).
// The database refuses on its own a decision by the proposer, a change of terms and a second ending.
import { Injectable } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import { endSessionProblem, equivalenceProblem, isCalendarDate, lagosToday, sameEquivalence, type CatalogueProblem, type EquivalenceTerms } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { decodeCursor, encodeCursor } from '../../shared/http/cursor.js';
import { stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { holds, INSTITUTION, orgUnits, scopeRoots, type ResourceContext } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { badCursor, dayOf, notFound, problem, refuse, UUID } from './catalogue-support.js';
import { by } from './state-support.js';

const PROPOSE = 'catalogue.equivalence.propose';
const APPROVE = 'catalogue.equivalence.approve';
const SELECT = {
  id: true,
  status: true,
  oneWay: true,
  appliesFrom: true,
  endsFrom: true,
  version: true,
  courses: {
    select: { side: true, course: { select: { id: true, code: true, title: true, creditUnits: true, status: true, owner: { select: { id: true, name: true, code: true, path: true } } } } },
  },
  programmes: { select: { programme: { select: { id: true, code: true, name: true } } } },
  decisions: {
    // One waits at a time, so their ids (uuidv7) are in the order they were proposed.
    orderBy: { id: 'desc' },
    select: {
      id: true,
      kind: true,
      status: true,
      endsFrom: true,
      reason: true,
      proposedById: true,
      proposedAt: true,
      decidedById: true,
      decidedAt: true,
      body: true,
      decidedOn: true,
      reference: true,
      rejectionReason: true,
    },
  },
} as const;
const load = (tx: TenantTx, id: string) => tx.courseEquivalence.findUnique({ where: { id }, select: SELECT });
type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>;
type Decision = Loaded['decisions'][number];

export interface ProposeEquivalence {
  passed: string[];
  countsAs: string[];
  oneWay: boolean;
  appliesFrom: string;
  programmeIds?: string[] | undefined;
  reason: string;
}
export interface EquivalenceFilter {
  courseId?: string | undefined;
  show?: 'WAITING' | 'TO_DECIDE' | 'APPROVED' | 'ENDED' | 'TURNED_DOWN' | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}
interface Outcome {
  readonly status: 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
  readonly body?: string;
  readonly decidedOn?: Date;
  readonly reference?: string | null;
  readonly rejectionReason?: string;
}

const check = (p: CatalogueProblem | null): void => {
  if (p) throw refuse(p);
};
/** An id as typed, in the one form the sets below compare. */
const idOf = (id: string) => id.toLowerCase();
/** Any one of its courses' units is enough to propose, as any one of a person's units is (spec 0044 Q22). */
const contextOf = (e: Loaded): ResourceContext => orgUnits(e.courses.map((c) => c.course.owner));
const openOf = (e: Loaded): Decision | null => e.decisions.find((d) => d.status === 'PROPOSED') ?? null;
/**
 * PR D2: what waits for this person's decision: an open proposal, of an equivalence or its end, that someone else made. Only
 * an approver decides (institution only, Q23), and never their own (Q20); to anyone else it's nothing.
 */
const toDecide = (actor: Actor) =>
  holds(actor, APPROVE, INSTITUTION) ? { decisions: { some: { status: 'PROPOSED' as const, proposedById: { not: actor.userId } } } } : { id: { in: [] as string[] } };
const inScope = (actor: Actor, e: Loaded) => holds(actor, PROPOSE, contextOf(e)) || holds(actor, APPROVE, INSTITUTION);

@Injectable()
export class EquivalencesService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
  ) {}

  async list(tenant: TenantContext, actor: Actor, q: EquivalenceFilter) {
    const limit = q.limit ?? 50;
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && after === null) throw badCursor();
    if (q.courseId !== undefined && !UUID.test(q.courseId)) return { data: [], page: { nextCursor: null, limit, hasMore: false } };
    // docs/06 §6: the scope is in the query.
    const roots = holds(actor, APPROVE, INSTITUTION) ? 'all' : scopeRoots(actor, PROPOSE);
    const mine = roots === 'all' ? {} : { courses: { some: { course: { OR: roots.map((id) => ({ owner: { path: { contains: `/${id}/` } } })) } } } };
    const shown = {
      WAITING: { AND: [mine, { decisions: { some: { status: 'PROPOSED' as const } } }] },
      TO_DECIDE: toDecide(actor),
      APPROVED: { status: 'APPROVED' as const, endsFrom: null },
      ENDED: { endsFrom: { not: null } },
      TURNED_DOWN: { AND: [mine, { status: { in: ['REJECTED' as const, 'WITHDRAWN' as const] } }] },
      all: { OR: [{ status: 'APPROVED' as const }, { AND: [mine, { status: 'PROPOSED' as const }] }] },
    }[q.show ?? 'all'];
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const rows = await tx.courseEquivalence.findMany({
        where: { AND: [shown, q.courseId ? { courses: { some: { courseId: q.courseId } } } : {}, after ? { id: { lt: after } } : {}] },
        orderBy: { id: 'desc' },
        take: limit + 1,
        select: SELECT,
      });
      const page = rows.slice(0, limit);
      return {
        data: await this.toViews(tx, actor, page),
        page: { nextCursor: rows.length > limit ? encodeCursor(page.at(-1)?.id ?? '') : null, limit, hasMore: rows.length > limit },
      };
    });
  }

  /** PR D2: the desk's count, of what `show=TO_DECIDE` lists; null to anyone who can't approve. */
  async toDecideCount(tenant: TenantContext, actor: Actor): Promise<number | null> {
    if (!holds(actor, APPROVE, INSTITUTION)) return null;
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => tx.courseEquivalence.count({ where: toDecide(actor) }));
  }

  async view(tenant: TenantContext, actor: Actor, id: string) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const e = await this.find(tx, id);
      if (e.status !== 'APPROVED' && !inScope(actor, e)) throw notFound();
      return this.toView(tx, actor, e);
    });
  }

  /** Q19. A replay of the same key by the same person answers with its equivalence. */
  async propose(tenant: TenantContext, actor: Actor, body: ProposeEquivalence, creationKey: string, meta: SessionMeta) {
    const { tenantId } = tenant;
    return this.shards.tx(tenant.shardId, tenantId, async (tx) => {
      // One proposal at a time in an institution, so two for the same courses (or the same request twice) can't both pass.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`course-equivalences:${tenantId}`}, 0))`;
      const made = await tx.courseEquivalence.findUnique({ where: { tenantId_creationKey: { tenantId, creationKey } }, select: SELECT });
      if (made) {
        if (made.decisions.find((d) => d.kind === 'APPROVAL')?.proposedById !== actor.userId) throw problem(409, 'catalogue.key_reused', 'Idempotency key reused');
        enforceOn(actor, PROPOSE, contextOf(made), 'catalogue.course_not_found');
        return { view: await this.toView(tx, actor, made), replayed: true };
      }
      const terms: EquivalenceTerms = {
        passed: body.passed.map(idOf),
        countsAs: body.countsAs.map(idOf),
        oneWay: body.oneWay,
        appliesFrom: body.appliesFrom,
        endsFrom: null,
        programmeIds: (body.programmeIds ?? []).map(idOf),
      };
      await this.checkCourses(tx, actor, [...terms.passed, ...terms.countsAs]);
      check(equivalenceProblem(terms));
      await this.checkProgrammes(tx, terms.programmeIds);
      await this.refuseDuplicate(tx, terms);
      const { id } = await tx.courseEquivalence.create({ data: { tenantId, oneWay: terms.oneWay, appliesFrom: terms.appliesFrom, creationKey }, select: { id: true } });
      await tx.courseEquivalenceCourse.createMany({
        data: [
          ...terms.passed.map((courseId) => ({ tenantId, equivalenceId: id, courseId, side: 'PASSED' as const })),
          ...terms.countsAs.map((courseId) => ({ tenantId, equivalenceId: id, courseId, side: 'COUNTS_AS' as const })),
        ],
      });
      if (terms.programmeIds.length > 0) await tx.courseEquivalenceProgramme.createMany({ data: terms.programmeIds.map((programmeId) => ({ tenantId, equivalenceId: id, programmeId })) });
      // Last: from here the database lets nobody change what's being decided.
      await tx.courseEquivalenceDecision.create({ data: { tenantId, equivalenceId: id, kind: 'APPROVAL', reason: body.reason, proposedById: actor.userId }, select: { id: true } });
      await this.record(tx, tenantId, actor, 'catalogue.equivalence.proposed', id, null, terms, body.reason, meta);
      return { view: await this.toView(tx, actor, await this.find(tx, id)), replayed: false };
    });
  }

  /** Q20: ended once, from a session, by the same two steps. */
  async proposeEnd(tenant: TenantContext, actor: Actor, id: string, expected: number, body: { endsFrom: string; reason: string }, meta: SessionMeta) {
    return this.change(tenant, actor, id, expected, async (tx, e) => {
      enforceOn(actor, PROPOSE, contextOf(e));
      if (e.status !== 'APPROVED') throw problem(409, 'catalogue.equivalence.not_approved', 'Only an approved equivalence can be ended.');
      if (e.endsFrom !== null) throw problem(409, 'catalogue.equivalence.ended', `This equivalence has already been ended, from ${e.endsFrom}.`);
      if (openOf(e)) throw problem(409, 'catalogue.equivalence.end_waiting', 'Ending this equivalence is already waiting for a decision.');
      check(endSessionProblem(e.appliesFrom, body.endsFrom));
      await tx.courseEquivalenceDecision.create({
        data: { tenantId: tenant.tenantId, equivalenceId: e.id, kind: 'END', endsFrom: body.endsFrom, reason: body.reason, proposedById: actor.userId },
        select: { id: true },
      });
      await this.record(tx, tenant.tenantId, actor, 'catalogue.equivalence.end_proposed', e.id, null, { endsFrom: body.endsFrom }, body.reason, meta);
    });
  }

  /** Q20: only the person who proposed it, while it waits. */
  async withdraw(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, async (tx, e) => {
      enforceOn(actor, PROPOSE, contextOf(e));
      const open = this.open(e);
      if (open.proposedById !== actor.userId) throw problem(422, 'catalogue.equivalence.not_proposer', 'Only the person who proposed it can withdraw it.');
      await this.settle(tx, e, open, actor, { status: 'WITHDRAWN' }, now);
      await this.record(tx, tenant.tenantId, actor, 'catalogue.equivalence.withdrawn', e.id, { status: 'PROPOSED' }, { kind: open.kind, status: 'WITHDRAWN' }, null, meta);
    });
  }

  /** Q20: what the academic body decided, recorded by someone other than the proposer. */
  async approve(tenant: TenantContext, actor: Actor, id: string, expected: number, body: { body: string; decidedOn: string; reference?: string | null | undefined }, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, async (tx, e) => {
      enforceOn(actor, APPROVE, INSTITUTION);
      const open = this.decidable(e, actor);
      if (!isCalendarDate(body.decidedOn)) throw problem(422, 'catalogue.equivalence.decided_invalid', 'Give the day the body decided as a calendar day.');
      if (body.decidedOn > lagosToday(now)) throw problem(422, 'catalogue.equivalence.decided_future', 'Record a decision once the body has made it.');
      const reference = body.reference || null;
      await this.settle(tx, e, open, actor, { status: 'APPROVED', body: body.body, decidedOn: calendarDay(body.decidedOn), reference }, now);
      // Q15: from now a record depends on these codes, so a renumbered course is a new one.
      const locked = open.kind === 'APPROVAL' ? await this.lockCodes(tx, e, now) : [];
      await this.record(
        tx,
        tenant.tenantId,
        actor,
        open.kind === 'APPROVAL' ? 'catalogue.equivalence.approved' : 'catalogue.equivalence.ended',
        e.id,
        { status: 'PROPOSED' },
        { kind: open.kind, status: 'APPROVED', endsFrom: open.endsFrom, body: body.body, decidedOn: body.decidedOn, reference, proposedById: open.proposedById, locked },
        null,
        meta,
      );
    });
  }

  async reject(tenant: TenantContext, actor: Actor, id: string, expected: number, reason: string, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, async (tx, e) => {
      enforceOn(actor, APPROVE, INSTITUTION);
      const open = this.decidable(e, actor);
      await this.settle(tx, e, open, actor, { status: 'REJECTED', rejectionReason: reason }, now);
      await this.record(tx, tenant.tenantId, actor, 'catalogue.equivalence.rejected', e.id, { status: 'PROPOSED' }, { kind: open.kind, status: 'REJECTED', proposedById: open.proposedById }, reason, meta);
    });
  }

  // ─── The shared frame, and helpers

  /** One change to one equivalence: its row locked, its scope and version checked, then `write`, which decides its own permission. */
  private async change(tenant: TenantContext, actor: Actor, id: string, expected: number, write: (tx: TenantTx, e: Loaded) => Promise<void>) {
    if (!UUID.test(id)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM course_equivalence WHERE id = ${id}::uuid FOR UPDATE`;
      const e = await this.find(tx, id);
      if (!inScope(actor, e)) throw notFound();
      if (e.version !== expected) throw stale();
      await write(tx, e);
      await tx.courseEquivalence.update({ where: { id: e.id }, data: { version: { increment: 1 } }, select: { id: true } });
      return this.toView(tx, actor, await this.find(tx, id));
    });
  }

  private async find(tx: TenantTx, id: string): Promise<Loaded> {
    const e = UUID.test(id) ? await load(tx, id) : null;
    if (!e) throw notFound();
    return e;
  }

  private open(e: Loaded): Decision {
    const open = openOf(e);
    if (!open) throw problem(409, 'catalogue.equivalence.not_waiting', 'Nothing is waiting for a decision here.');
    return open;
  }

  private decidable(e: Loaded, actor: Actor): Decision {
    const open = this.open(e);
    if (open.proposedById === actor.userId) throw problem(422, 'catalogue.equivalence.own_proposal', 'You proposed this, so someone else decides it.');
    return open;
  }

  /** The decision made, then the equivalence as it says (the database checks the one against the other). */
  private async settle(tx: TenantTx, e: Loaded, open: Decision, actor: Actor, outcome: Outcome, now: Date): Promise<void> {
    await tx.courseEquivalenceDecision.update({ where: { id: open.id }, data: { ...outcome, decidedById: actor.userId, decidedAt: now }, select: { id: true } });
    if (open.kind === 'APPROVAL') await tx.courseEquivalence.update({ where: { id: e.id }, data: { status: outcome.status }, select: { id: true } });
    else if (outcome.status === 'APPROVED') await tx.courseEquivalence.update({ where: { id: e.id }, data: { endsFrom: open.endsFrom }, select: { id: true } });
  }

  /**
   * The courses whose codes this locked, held in id order against a correction meanwhile. Not FOR UPDATE: that would also
   * hold off a proposal naming them (its foreign keys), which takes them in its own order, and the two could deadlock.
   */
  private async lockCodes(tx: TenantTx, e: Loaded, now: Date): Promise<string[]> {
    const ids = e.courses.map((c) => c.course.id);
    const held = await tx.$queryRaw<{ id: string; locked: boolean }[]>`SELECT id::text, code_locked_at IS NOT NULL AS locked FROM course WHERE id = ANY (${ids}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
    const open = held.filter((c) => !c.locked).map((c) => c.id);
    await tx.course.updateMany({ where: { id: { in: open } }, data: { codeLockedAt: now } });
    return open;
  }

  /** They exist, and the caller may propose for at least one of them. Otherwise it's as if they weren't there. */
  private async checkCourses(tx: TenantTx, actor: Actor, ids: readonly string[]): Promise<void> {
    if (ids.some((x) => !UUID.test(x))) throw notFound('catalogue.course_not_found');
    const wanted = [...new Set(ids)];
    const found = await tx.course.findMany({ where: { id: { in: wanted } }, select: { owner: { select: { path: true } } } });
    if (found.length !== wanted.length) throw notFound('catalogue.course_not_found');
    enforceOn(actor, PROPOSE, orgUnits(found.map((c) => c.owner)), 'catalogue.course_not_found');
  }

  private async checkProgrammes(tx: TenantTx, ids: readonly string[]): Promise<void> {
    if (ids.some((x) => !UUID.test(x))) throw notFound('catalogue.programme_not_found');
    if (new Set(ids).size !== ids.length) throw problem(422, 'catalogue.equivalence.programme_repeated', 'A programme is listed twice.');
    if (ids.length > 0 && (await tx.programme.count({ where: { id: { in: [...ids] } } })) !== ids.length) throw notFound('catalogue.programme_not_found');
  }

  /** Not one that's waiting, nor one that's approved and still applies to the same people then. */
  private async refuseDuplicate(tx: TenantTx, terms: EquivalenceTerms): Promise<void> {
    const named = (ids: readonly string[]) => ({ courses: { some: { courseId: { in: [...ids] } } } });
    const near = await tx.courseEquivalence.findMany({ where: { status: { in: ['PROPOSED', 'APPROVED'] }, AND: [named(terms.passed), named(terms.countsAs)] }, select: SELECT });
    if (near.some((e) => sameEquivalence(termsOf(e), terms))) {
      throw problem(409, 'catalogue.equivalence.duplicate', 'An equivalence between those courses is already waiting or approved.');
    }
  }

  private async record(tx: TenantTx, tenantId: string, actor: Actor, action: string, entityId: string, before: object | null, after: object, reason: string | null, meta: SessionMeta): Promise<void> {
    await this.audit.write(tx, tenantId, {
      actorType: 'USER',
      actorId: actor.userId,
      action,
      entityType: 'course_equivalence',
      entityId,
      ...(before ? { before } : {}),
      after,
      reason,
      ...SessionService.auditMeta(meta),
    });
  }

  private async toView(tx: TenantTx, actor: Actor, e: Loaded) {
    const [view] = await this.toViews(tx, actor, [e]);
    if (!view) throw notFound();
    return view;
  }

  private async toViews(tx: TenantTx, actor: Actor, rows: readonly Loaded[]) {
    const detailed = new Set(rows.filter((e) => inScope(actor, e)).map((e) => e.id));
    const ids = rows.filter((e) => detailed.has(e.id)).flatMap((e) => e.decisions.flatMap((d) => [d.proposedById, d.decidedById].filter((x): x is string => x !== null)));
    const people = new Map((await tx.userAccount.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } })).map((u) => [u.id, u]));
    const person = (id: string | null) => (id === null ? null : (people.get(id) ?? null));
    return rows.map((e) => {
      const open = openOf(e);
      const proposes = holds(actor, PROPOSE, contextOf(e));
      const passed = side(e, 'PASSED');
      const countsAs = side(e, 'COUNTS_AS');
      return {
        id: e.id,
        status: e.status,
        passed,
        countsAs,
        oneWay: e.oneWay,
        passedUnits: unitsOf(passed),
        countsAsUnits: unitsOf(countsAs),
        appliesFrom: e.appliesFrom,
        endsFrom: e.endsFrom,
        programmes: e.programmes.map((p) => p.programme).sort(by((p) => `${p.name}:${p.id}`)),
        approval: bodyDecision(e, 'APPROVAL'),
        end: bodyDecision(e, 'END'),
        detailed: detailed.has(e.id),
        proposals: detailed.has(e.id)
          ? e.decisions.map((d) => ({
              id: d.id,
              kind: d.kind,
              status: d.status,
              endsFrom: d.endsFrom,
              reason: d.reason,
              proposedBy: person(d.proposedById),
              proposedAt: d.proposedAt.toISOString(),
              decidedBy: person(d.decidedById),
              decidedAt: d.decidedAt?.toISOString() ?? null,
              rejectionReason: d.rejectionReason,
            }))
          : [],
        version: e.version,
        can: {
          withdraw: proposes && open?.proposedById === actor.userId,
          proposeEnd: proposes && e.status === 'APPROVED' && e.endsFrom === null && open === null,
          decide: open !== null && open.proposedById !== actor.userId && holds(actor, APPROVE, INSTITUTION),
        },
      };
    });
  }
}

const side = (e: Loaded, which: 'PASSED' | 'COUNTS_AS') =>
  e.courses
    .filter((c) => c.side === which)
    .map(({ course: { owner, ...c } }) => ({ ...c, owner: { id: owner.id, name: owner.name, code: owner.code } }))
    .sort(by((c) => c.code));
const unitsOf = (courses: readonly { creditUnits: number }[]) => courses.reduce((n, c) => n + c.creditUnits, 0);

const termsOf = (e: Loaded): EquivalenceTerms => ({
  passed: side(e, 'PASSED').map((c) => c.id),
  countsAs: side(e, 'COUNTS_AS').map((c) => c.id),
  oneWay: e.oneWay,
  appliesFrom: e.appliesFrom,
  endsFrom: e.endsFrom,
  programmeIds: e.programmes.map((p) => p.programme.id),
});

/** The academic body's approval of the equivalence, or of its end: part of the decision, so whoever sees it sees this. */
function bodyDecision(e: Loaded, kind: Decision['kind']) {
  const d = e.decisions.find((x) => x.kind === kind && x.status === 'APPROVED');
  return d?.body && d.decidedOn ? { body: d.body, decidedOn: dayOf(d.decidedOn), reference: d.reference } : null;
}
