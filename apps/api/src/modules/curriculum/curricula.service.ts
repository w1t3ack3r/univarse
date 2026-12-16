// Spec 0048 (P2-S5 PR A): curriculum versions and their contents. Published versions are for everyone who reads curricula
// (Q22); drafts and versions in review only for those who may prepare the programme's (PR B adds the stages' holders and the
// Registry). The database holds Q5 and Q6 on its own: a version moves only as listed, and its contents change only while
// it's a draft or returned.
import { Injectable } from '@nestjs/common';
import type { TenantModels, TenantTx } from '@univarse/db';
import {
  admissionSessionOn,
  cohortProblem,
  contentChanges,
  contentsProblem,
  coursesIn,
  coursesNamed,
  curriculumChecks,
  EDITABLE_STATES,
  lagosToday,
  suggestLabel,
  versionFor,
  versionLabelProblem,
  type Condition,
  type Contents,
  type CurriculumPeriod,
  type CurriculumProblem,
  type CurriculumState,
  type Entry,
  type Group,
  type Requirement,
  type Rule,
  type CheckResult,
} from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { decodeCursor, encodeCursor } from '../../shared/http/cursor.js';
import { stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { CatalogueDirectory, type CourseFacts, type CurriculumProgramme } from '../catalogue/programme-directory.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { holds } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { InstitutionProfileReader, type NamedEntry } from '../profiles/profile-reader.js';
import { ReviewReader, type ReviewContext } from './review-reader.js';
import { SettingsService } from '../settings/settings.service.js';
import { badCursor, brokenIndex, notFound, PREPARE, problem, refuse, UUID } from './curriculum-support.js';

const PROGRAMME_MISSING = 'curriculum.programme_not_found';

const VERSION = {
  id: true,
  programmeId: true,
  label: true,
  cohort: true,
  edition: true,
  notes: true,
  copiedFromId: true,
  status: true,
  submittedAt: true,
  publishedAt: true,
  createdById: true,
  createdAt: true,
  version: true,
} as const;
const CONTENTS = {
  groups: { orderBy: { sortOrder: 'asc' }, select: { key: true, name: true, level: true, semester: true, periodType: true, minCourses: true, maxCourses: true, minUnits: true, maxUnits: true, optionIds: true } },
  entries: {
    orderBy: { sortOrder: 'asc' },
    select: { courseId: true, level: true, semester: true, periodType: true, kind: true, groupKey: true, optionIds: true, publishedCode: true, publishedTitle: true, publishedUnits: true },
  },
  rules: { orderBy: { id: 'asc' }, select: { courseId: true, kind: true, condition: true } },
  requirements: { orderBy: { sortOrder: 'asc' }, select: { kind: true, level: true, semester: true, periodType: true, durationAmount: true, durationPer: true, courseId: true, conditions: true } },
} as const;
const FULL = { ...VERSION, ...CONTENTS } as const;
const load = (tx: TenantTx, id: string) => tx.curriculumVersion.findUnique({ where: { id }, select: FULL });
type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>;
type Summary = TenantModels.Prisma.CurriculumVersionGetPayload<{ select: typeof VERSION }>;

export interface CreateCurriculum {
  programmeId: string;
  cohort: string;
  label?: string | undefined;
  edition?: string | null | undefined;
  notes?: string | null | undefined;
}
export interface CopyCurriculum {
  cohort: string;
  label?: string | undefined;
  notes?: string | null | undefined;
}
export interface UpdateCurriculum {
  label?: string | undefined;
  cohort?: string | undefined;
  edition?: string | null | undefined;
  notes?: string | null | undefined;
}
type PeriodInput = { semester: number } | { special: string };
export interface ContentsInput {
  entries: { courseId: string; level: number; period: PeriodInput; kind: Entry['kind']; group: string | null; optionIds?: string[] | undefined }[];
  groups: {
    key: string;
    name: string;
    level: number;
    period: PeriodInput;
    minCourses: number | null;
    maxCourses: number | null;
    minUnits: number | null;
    maxUnits: number | null;
    optionIds?: string[] | undefined;
  }[];
  rules: { courseId: string; kind: Rule['kind']; condition: unknown }[];
  requirements: { kind: Requirement['kind']; level: number; period: PeriodInput; duration: { amount: number; per: 'WEEKS' | 'MONTHS' } | null; courseId: string | null; conditions: string | null }[];
}

const check = (p: CurriculumProblem | null): void => {
  if (p) throw refuse(p);
};
const idOf = (id: string) => id.toLowerCase();
/** The programme owner's path, from its policy context (ADR-041: read through the catalogue's directory). */
export const ownerPathOf = (p: CurriculumProgramme): string => (p.context.scope === 'PROGRAMME' ? p.context.ownerPath : '');
const periodOf = (semester: number | null, periodType: string | null): CurriculumPeriod => (periodType === null ? { semester: semester ?? 1 } : { special: periodType });
const toPeriod = (p: PeriodInput): CurriculumPeriod => ('special' in p ? { special: p.special } : { semester: p.semester });
const columns = (p: CurriculumPeriod) => (p.special === undefined ? { semester: p.semester, periodType: null } : { semester: null, periodType: p.special });

/** The stored contents, as packages/domain reads them. */
function contentsOf(v: Pick<Loaded, 'entries' | 'groups' | 'rules' | 'requirements'>): Contents {
  return {
    groups: v.groups.map((g) => ({
      key: g.key,
      name: g.name,
      level: g.level,
      period: periodOf(g.semester, g.periodType),
      minCourses: g.minCourses,
      maxCourses: g.maxCourses,
      minUnits: g.minUnits,
      maxUnits: g.maxUnits,
      optionIds: g.optionIds,
    })),
    entries: v.entries.map((e) => ({ courseId: e.courseId, level: e.level, period: periodOf(e.semester, e.periodType), kind: e.kind, group: e.groupKey, optionIds: e.optionIds })),
    rules: v.rules.map((r) => ({ courseId: r.courseId, kind: r.kind, condition: r.condition as unknown as Condition })),
    requirements: v.requirements.map((r) => ({
      kind: r.kind,
      level: r.level,
      period: periodOf(r.semester, r.periodType),
      duration: r.durationAmount !== null && r.durationPer !== null ? { amount: r.durationAmount, per: r.durationPer } : null,
      courseId: r.courseId,
      conditions: r.conditions,
    })),
  };
}

/** A body's contents, ids in one form, as packages/domain reads them. */
function contentsFrom(b: ContentsInput): Contents {
  return {
    groups: b.groups.map((g) => ({ ...g, name: g.name.trim(), period: toPeriod(g.period), optionIds: (g.optionIds ?? []).map(idOf) })),
    entries: b.entries.map((e) => ({ courseId: idOf(e.courseId), level: e.level, period: toPeriod(e.period), kind: e.kind, group: e.group, optionIds: (e.optionIds ?? []).map(idOf) })),
    rules: b.rules.map((r) => ({ courseId: idOf(r.courseId), kind: r.kind, condition: lowerIds(r.condition as Condition) })),
    requirements: b.requirements.map((r) => ({ ...r, period: toPeriod(r.period), courseId: r.courseId === null ? null : idOf(r.courseId) })),
  };
}

function lowerIds(c: Condition): Condition {
  switch (c.kind) {
    case 'PASSED':
    case 'TAKEN':
      return { ...c, courseId: idOf(c.courseId) };
    case 'ONE_OF':
      return { ...c, courseIds: c.courseIds.map(idOf) };
    case 'ALL':
    case 'ANY':
      return { ...c, of: c.of.map(lowerIds) };
    default:
      return c;
  }
}

@Injectable()
export class CurriculaService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly catalogue: CatalogueDirectory,
    private readonly profile: InstitutionProfileReader,
    private readonly settings: SettingsService,
    private readonly reviews: ReviewReader,
  ) {}

  // ─── Reading

  /** Q22: a programme's versions, the newest cohort first. Published ones to all; the rest to those who may prepare them. */
  async list(tenant: TenantContext, actor: Actor, q: { programmeId: string; cursor?: string | undefined; limit?: number | undefined }) {
    const limit = q.limit ?? 50;
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && after === null) throw badCursor();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const p = await this.catalogue.programme(tx, q.programmeId, PROGRAMME_MISSING);
      const drafts = holds(actor, PREPARE, p.context);
      const last = after === null ? null : await tx.curriculumVersion.findFirst({ where: { id: after, programmeId: p.id }, select: { cohort: true, id: true } });
      if (after !== null && last === null) throw badCursor();
      const rows = await tx.curriculumVersion.findMany({
        where: {
          programmeId: p.id,
          ...(drafts ? {} : { status: 'PUBLISHED' as const }),
          ...(last ? { OR: [{ cohort: { lt: last.cohort } }, { cohort: last.cohort, id: { lt: last.id } }] } : {}),
        },
        orderBy: [{ cohort: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        select: VERSION,
      });
      const page = rows.slice(0, limit);
      const current = await this.currentOf(tx, [p.id]);
      const sources = await this.sources(tx, page);
      return {
        data: page.map((v) => this.summary(v, p, current, sources)),
        page: { nextCursor: rows.length > limit ? encodeCursor(page.at(-1)?.id ?? '') : null, limit, hasMore: rows.length > limit },
      };
    });
  }

  /** Q4: the published version that applies to a programme's cohort, or none. */
  async forCohort(tenant: TenantContext, q: { programmeId: string; cohort: string }) {
    check(cohortProblem(q.cohort));
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const p = await this.catalogue.programme(tx, q.programmeId, PROGRAMME_MISSING);
      const published = await tx.curriculumVersion.findMany({ where: { programmeId: p.id, status: 'PUBLISHED' }, select: VERSION });
      const v = versionFor(published, q.cohort);
      if (!v) return { curriculum: null };
      return { curriculum: this.summary(v, p, await this.currentOf(tx, [p.id]), await this.sources(tx, [v])) };
    });
  }

  async view(tenant: TenantContext, actor: Actor, id: string) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const { v, p } = await this.visible(tx, actor, id);
      return this.toView(tx, tenant, actor, v, p);
    });
  }

  /** Q7: what changed from the version this one was copied from, when that one is still there and the caller may see it. */
  async changes(tenant: TenantContext, actor: Actor, id: string) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const { v, p } = await this.visible(tx, actor, id);
      const source = v.copiedFromId === null ? null : await load(tx, v.copiedFromId);
      const from = source && (await this.mayRead(tx, actor, source, p)) ? source : null;
      const before = from ? contentsOf(from) : { entries: [], groups: [], rules: [], requirements: [] };
      const c = contentChanges(before, contentsOf(v));
      const facts = await this.facts(tx, [v, ...(from ? [from] : [])]);
      const course = (courseId: string, of: Loaded) => this.course(courseId, of, facts);
      const placement = (e: Entry) => ({ level: e.level, period: e.period, kind: e.kind, group: e.group });
      const brief = (courseId: string) => {
        const f = facts.get(courseId);
        return { id: courseId, code: f?.code ?? '—', title: f?.title ?? 'A course no longer in the catalogue' };
      };
      const entry = (e: Entry, of: Loaded) => ({ course: course(e.courseId, of), level: e.level, period: e.period, kind: e.kind, group: e.group, optionIds: [...e.optionIds] });
      const group = (g: Group) => ({ ...g, optionIds: [...g.optionIds] });
      return {
        from: from ? { id: from.id, label: from.label, cohort: from.cohort } : null,
        added: c.added.map((e) => entry(e, v)),
        removed: from ? c.removed.map((e) => entry(e, from)) : [],
        moved: c.moved.map((m) => ({ course: course(m.courseId, v), before: placement(m.before), after: placement(m.after) })),
        groupsAdded: c.groupsAdded.map(group),
        groupsRemoved: c.groupsRemoved.map(group),
        groupsChanged: c.groupsChanged.map((g) => ({ before: group(g.before), after: group(g.after) })),
        rulesChanged: c.rulesChanged.map((r) => ({ course: brief(r.courseId), kind: r.kind, before: r.before?.condition ?? null, after: r.after?.condition ?? null })),
        requirementsChanged: c.requirementsChanged,
        none: from === null ? c.none && v.entries.length === 0 : c.none,
      };
    });
  }

  // ─── Writing

  /** Q3. A replay of the same key by the same person answers with its draft. */
  async create(tenant: TenantContext, actor: Actor, body: CreateCurriculum, creationKey: string, meta: SessionMeta) {
    const { tenantId } = tenant;
    return this.shards.tx(tenant.shardId, tenantId, async (tx) => {
      const replay = await this.replay(tx, tenant, actor, creationKey);
      if (replay) return replay;
      const p = await this.preparable(tx, actor, body.programmeId);
      const label = await this.labelFor(tx, p.id, body.cohort, body.label);
      const id = await this.insert(tx, {
        tenantId,
        programmeId: p.id,
        label,
        cohort: body.cohort,
        edition: body.edition ?? null,
        notes: body.notes ?? null,
        createdById: actor.userId,
        creationKey,
      });
      await this.record(tx, tenantId, actor, 'curriculum.version.created', id, null, { programmeId: p.id, label, cohort: body.cohort }, meta);
      return { view: await this.toView(tx, tenant, actor, await this.find(tx, id), p), replayed: false };
    });
  }

  /** Q7: a new draft of the same programme with everything the version holds. */
  async copy(tenant: TenantContext, actor: Actor, id: string, body: CopyCurriculum, creationKey: string, meta: SessionMeta) {
    const { tenantId } = tenant;
    return this.shards.tx(tenant.shardId, tenantId, async (tx) => {
      const replay = await this.replay(tx, tenant, actor, creationKey);
      if (replay) return replay;
      const { v: source } = await this.visible(tx, actor, id);
      const p = await this.preparable(tx, actor, source.programmeId);
      const label = await this.labelFor(tx, p.id, body.cohort, body.label);
      const newId = await this.insert(tx, {
        tenantId,
        programmeId: p.id,
        label,
        cohort: body.cohort,
        // The source's edition; a copy that follows a newer one is changed by its preparer.
        edition: source.edition,
        notes: body.notes ?? null,
        copiedFromId: source.id,
        createdById: actor.userId,
        creationKey,
      });
      await this.writeContents(tx, tenantId, newId, contentsOf(source));
      await this.record(tx, tenantId, actor, 'curriculum.version.copied', newId, null, { programmeId: p.id, label, cohort: body.cohort, copiedFrom: source.id }, meta);
      return { view: await this.toView(tx, tenant, actor, await this.find(tx, newId), p), replayed: false };
    });
  }

  async update(tenant: TenantContext, actor: Actor, id: string, expected: number, body: UpdateCurriculum, meta: SessionMeta) {
    return this.change(tenant, actor, id, expected, async (tx, v) => {
      if (body.cohort !== undefined) check(cohortProblem(body.cohort));
      if (body.label !== undefined) check(versionLabelProblem(body.label));
      const data = {
        ...(body.label !== undefined ? { label: body.label } : {}),
        ...(body.cohort !== undefined ? { cohort: body.cohort } : {}),
        ...(body.edition !== undefined ? { edition: body.edition } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
      };
      try {
        await tx.curriculumVersion.update({ where: { id: v.id }, data, select: { id: true } });
      } catch (err) {
        if (brokenIndex(err)?.includes('label')) throw labelTaken(data.label ?? v.label);
        throw err;
      }
      await this.record(tx, tenant.tenantId, actor, 'curriculum.version.changed', v.id, { label: v.label, cohort: v.cohort, edition: v.edition, notes: v.notes }, data, meta);
    });
  }

  /** Q8 to Q14: the whole contents at once, so groups, entries and rules are always consistent with one another. */
  async putContents(tenant: TenantContext, actor: Actor, id: string, expected: number, body: ContentsInput, meta: SessionMeta) {
    return this.change(tenant, actor, id, expected, async (tx, v, p) => {
      const contents = contentsFrom(body);
      check(contentsProblem(contents, { levels: p.levels.length, periodTypes: (await this.profile.specialPeriodTypes(tx)).map((t) => t.key), optionIds: new Set(p.options.map((o) => o.id)) }));
      const named = coursesNamed(contents);
      if ((await this.catalogue.courses(tx, named)).size !== named.length) throw notFound('curriculum.course_not_found');
      await this.writeContents(tx, tenant.tenantId, v.id, contents);
      const before = contentsOf(v);
      await this.record(
        tx,
        tenant.tenantId,
        actor,
        'curriculum.version.contents_changed',
        v.id,
        { entries: before.entries.length, groups: before.groups.length, rules: before.rules.length, requirements: before.requirements.length },
        { entries: contents.entries.length, groups: contents.groups.length, rules: contents.rules.length, requirements: contents.requirements.length },
        meta,
      );
    });
  }

  /** Q5: only a draft that was never submitted. */
  async remove(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta): Promise<void> {
    if (!UUID.test(id)) throw notFound();
    await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM curriculum_version WHERE id = ${id}::uuid FOR UPDATE`;
      const { v, p } = await this.visible(tx, actor, id);
      enforceOn(actor, PREPARE, p.context);
      if (v.version !== expected) throw stale();
      if (v.status !== 'DRAFT' || v.submittedAt !== null) throw problem(409, 'curriculum.not_deletable', 'Only a draft that was never submitted can be deleted. Copy it to start again.');
      await tx.curriculumVersion.delete({ where: { id: v.id }, select: { id: true } });
      await this.record(tx, tenant.tenantId, actor, 'curriculum.version.deleted', v.id, { programmeId: v.programmeId, label: v.label, cohort: v.cohort }, { deleted: true }, meta);
    });
  }

  // ─── The shared frame, and helpers

  /** One change to one version: its row locked, then seen, prepared, its version and state checked, then `write`. */
  private async change(tenant: TenantContext, actor: Actor, id: string, expected: number, write: (tx: TenantTx, v: Loaded, p: CurriculumProgramme) => Promise<void>) {
    if (!UUID.test(id)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM curriculum_version WHERE id = ${id}::uuid FOR UPDATE`;
      const { v, p } = await this.visible(tx, actor, id);
      enforceOn(actor, PREPARE, p.context);
      if (v.version !== expected) throw stale();
      if (!EDITABLE_STATES.includes(v.status)) throw notEditable(v.status);
      await write(tx, v, p);
      await tx.curriculumVersion.update({ where: { id: v.id }, data: { version: { increment: 1 } }, select: { id: true } });
      return this.toView(tx, tenant, actor, await this.find(tx, id), p);
    });
  }

  private async find(tx: TenantTx, id: string): Promise<Loaded> {
    const v = UUID.test(id) ? await load(tx, id) : null;
    if (!v) throw notFound();
    return v;
  }

  /**
   * Q22: published, to whoever reads curricula; anything else, to those who may prepare the programme's, and (PR B) a version
   * in review or decided to its reviewers and the Registry. Otherwise 404.
   */
  private async mayRead(tx: TenantTx, actor: Actor, v: Pick<Loaded, 'id' | 'status'>, p: CurriculumProgramme): Promise<boolean> {
    if (v.status === 'PUBLISHED' || holds(actor, PREPARE, p.context)) return true;
    if (v.status === 'DRAFT') return false;
    return this.reviews.mayReview(actor, await this.reviews.context(tx, actor, v.id, ownerPathOf(p), new Date()));
  }

  private async visible(tx: TenantTx, actor: Actor, id: string): Promise<{ v: Loaded; p: CurriculumProgramme }> {
    const v = await this.find(tx, id);
    const p = await this.catalogue.programme(tx, v.programmeId, 'resource.not_found');
    if (!(await this.mayRead(tx, actor, v, p))) throw notFound();
    return { v, p };
  }

  // ─── For the review (PR B), inside the caller's transaction

  /** The version and its programme, or 404 when the caller may not see it (Q22). */
  async loadVisible(tx: TenantTx, actor: Actor, id: string): Promise<{ v: Loaded; p: CurriculumProgramme }> {
    if (!UUID.test(id)) throw notFound();
    return this.visible(tx, actor, id);
  }

  async viewIn(tx: TenantTx, tenant: TenantContext, actor: Actor, id: string) {
    const { v, p } = await this.visible(tx, actor, id);
    return this.toView(tx, tenant, actor, v, p);
  }

  /** Q15: the version's checks against the catalogue and the institution as they are now. */
  async checksIn(tx: TenantTx, tenant: TenantContext, v: Loaded, p: CurriculumProgramme): Promise<CheckResult> {
    const [facts, periodTypes] = await Promise.all([this.facts(tx, [v]), this.profile.specialPeriodTypes(tx)]);
    return this.checksOf(tenant, v, p, facts, periodTypes);
  }

  private async checksOf(tenant: TenantContext, v: Loaded, p: CurriculumProgramme, facts: ReadonlyMap<string, CourseFacts>, periodTypes: readonly NamedEntry[]): Promise<CheckResult> {
    return curriculumChecks(
      contentsOf(v),
      {
        levels: p.levels.length,
        periodTypes: periodTypes.map((t) => t.key),
        optionIds: new Set(p.options.map((o) => o.id)),
        courses: new Map([...facts].map(([id, f]) => [id, { units: f.units, active: f.status === 'ACTIVE' }])),
        unitLimits: await this.settings.get(tenant, 'registration.unitLimits'),
        graduationUnits: p.graduationUnits,
        spannedLevels: Math.ceil(p.normalSemesters / 2),
      },
      p.levels.map((l) => l.label),
    );
  }

  /** The programme, held against closing meanwhile, which the caller may prepare for, and which isn't closed. */
  private async preparable(tx: TenantTx, actor: Actor, programmeId: string): Promise<CurriculumProgramme> {
    if (!UUID.test(programmeId)) throw notFound(PROGRAMME_MISSING);
    await tx.$queryRaw`SELECT 1 FROM programme WHERE id = ${programmeId}::uuid FOR NO KEY UPDATE`;
    const p = await this.catalogue.programme(tx, programmeId, PROGRAMME_MISSING);
    enforceOn(actor, PREPARE, p.context, PROGRAMME_MISSING);
    if (p.status === 'CLOSED') throw problem(422, 'curriculum.programme_closed', 'This programme is closed, so it takes no new curriculum.');
    return p;
  }

  private async replay(tx: TenantTx, tenant: TenantContext, actor: Actor, creationKey: string) {
    const made = await tx.curriculumVersion.findUnique({ where: { tenantId_creationKey: { tenantId: actor.tenantId, creationKey } }, select: { id: true, createdById: true } });
    if (!made) return null;
    if (made.createdById !== actor.userId) throw problem(409, 'curriculum.key_reused', 'Idempotency key reused');
    const { v, p } = await this.visible(tx, actor, made.id);
    enforceOn(actor, PREPARE, p.context);
    return { view: await this.toView(tx, tenant, actor, v, p), replayed: true };
  }

  private async labelFor(tx: TenantTx, programmeId: string, cohort: string, given: string | undefined): Promise<string> {
    check(cohortProblem(cohort));
    if (given !== undefined) {
      check(versionLabelProblem(given));
      return given;
    }
    const taken = await tx.curriculumVersion.findMany({ where: { programmeId }, select: { label: true } });
    return suggestLabel(cohort, taken.map((t) => t.label));
  }

  private async insert(tx: TenantTx, data: TenantModels.Prisma.CurriculumVersionUncheckedCreateInput): Promise<string> {
    try {
      return (await tx.curriculumVersion.create({ data, select: { id: true } })).id;
    } catch (err) {
      if (brokenIndex(err)?.includes('label')) throw labelTaken(data.label);
      throw err;
    }
  }

  /** Replaces everything, children first, then parents first: the database checks each link as it goes. */
  private async writeContents(tx: TenantTx, tenantId: string, versionId: string, c: Contents): Promise<void> {
    await tx.curriculumRule.deleteMany({ where: { versionId } });
    await tx.curriculumRequirement.deleteMany({ where: { versionId } });
    await tx.curriculumEntry.deleteMany({ where: { versionId } });
    await tx.curriculumGroup.deleteMany({ where: { versionId } });
    if (c.groups.length > 0) {
      await tx.curriculumGroup.createMany({
        data: c.groups.map((g, i) => ({
          tenantId,
          versionId,
          key: g.key,
          name: g.name,
          level: g.level,
          ...columns(g.period),
          minCourses: g.minCourses,
          maxCourses: g.maxCourses,
          minUnits: g.minUnits,
          maxUnits: g.maxUnits,
          optionIds: [...g.optionIds],
          sortOrder: i,
        })),
      });
    }
    if (c.entries.length > 0) {
      await tx.curriculumEntry.createMany({
        data: c.entries.map((e, i) => ({ tenantId, versionId, courseId: e.courseId, level: e.level, ...columns(e.period), kind: e.kind, groupKey: e.group, optionIds: [...e.optionIds], sortOrder: i })),
      });
    }
    if (c.rules.length > 0) {
      await tx.curriculumRule.createMany({ data: c.rules.map((r) => ({ tenantId, versionId, courseId: r.courseId, kind: r.kind, condition: r.condition })) });
    }
    if (c.requirements.length > 0) {
      await tx.curriculumRequirement.createMany({
        data: c.requirements.map((r, i) => ({
          tenantId,
          versionId,
          kind: r.kind,
          level: r.level,
          ...columns(r.period),
          durationAmount: r.duration?.amount ?? null,
          durationPer: r.duration?.per ?? null,
          courseId: r.courseId,
          conditions: r.conditions,
          sortOrder: i,
        })),
      });
    }
  }

  private async record(tx: TenantTx, tenantId: string, actor: Actor, action: string, entityId: string, before: object | null, after: object, meta: SessionMeta): Promise<void> {
    await this.audit.write(tx, tenantId, {
      actorType: 'USER',
      actorId: actor.userId,
      action,
      entityType: 'curriculum_version',
      entityId,
      ...(before ? { before } : {}),
      after,
      reason: null,
      ...SessionService.auditMeta(meta),
    });
  }

  /** Q25: for each programme, the published version new students are admitted to today, by id. */
  private async currentOf(tx: TenantTx, programmeIds: readonly string[]): Promise<Set<string>> {
    const published = await tx.curriculumVersion.findMany({ where: { programmeId: { in: [...programmeIds] }, status: 'PUBLISHED' }, select: { id: true, programmeId: true, cohort: true } });
    const cohort = admissionSessionOn(lagosToday(new Date()));
    const current = new Set<string>();
    for (const programmeId of programmeIds) {
      const v = versionFor(
        published.filter((x) => x.programmeId === programmeId),
        cohort,
      );
      if (v) current.add(v.id);
    }
    return current;
  }

  private async sources(tx: TenantTx, rows: readonly Pick<Summary, 'copiedFromId'>[]): Promise<Map<string, { id: string; label: string; cohort: string }>> {
    const ids = [...new Set(rows.map((r) => r.copiedFromId).filter((x): x is string => x !== null))];
    if (ids.length === 0) return new Map();
    return new Map((await tx.curriculumVersion.findMany({ where: { id: { in: ids } }, select: { id: true, label: true, cohort: true } })).map((s) => [s.id, s]));
  }

  private summary(v: Summary, p: CurriculumProgramme, current: ReadonlySet<string>, sources: ReadonlyMap<string, { id: string; label: string; cohort: string }>) {
    return {
      id: v.id,
      programme: { id: p.id, name: p.name, code: p.code, award: p.award },
      label: v.label,
      cohort: v.cohort,
      edition: v.edition,
      status: v.status,
      copiedFrom: v.copiedFromId === null ? null : (sources.get(v.copiedFromId) ?? null),
      publishedAt: v.publishedAt?.toISOString() ?? null,
      createdAt: v.createdAt.toISOString(),
      current: current.has(v.id),
      version: v.version,
    };
  }

  /** Every course the versions name, as the catalogue has them today. */
  private async facts(tx: TenantTx, versions: readonly Loaded[]): Promise<Map<string, CourseFacts>> {
    const ids = versions.flatMap((v) => [...v.entries.map((e) => e.courseId), ...v.rules.flatMap((r) => coursesIn(r.condition as unknown as Condition))]);
    return this.catalogue.courses(tx, ids);
  }

  /** Q10: a published version's course as it was when published; any other's as the catalogue has it today. */
  private course(courseId: string, v: Loaded, facts: ReadonlyMap<string, CourseFacts>) {
    const today = facts.get(courseId);
    const e = v.entries.find((x) => x.courseId === courseId);
    const status = today?.status ?? 'RETIRED';
    if (e?.publishedCode && e.publishedTitle && e.publishedUnits !== null) return { id: courseId, code: e.publishedCode, title: e.publishedTitle, units: e.publishedUnits, status };
    return { id: courseId, code: today?.code ?? '—', title: today?.title ?? 'A course no longer in the catalogue', units: today?.units ?? 0, status };
  }

  private async toView(tx: TenantTx, tenant: TenantContext, actor: Actor, v: Loaded, p: CurriculumProgramme) {
    const prepare = holds(actor, PREPARE, p.context);
    const editable = EDITABLE_STATES.includes(v.status);
    const ctx: ReviewContext = await this.reviews.context(tx, actor, v.id, ownerPathOf(p), new Date());
    const { review, regulatorDecisions, reviewCan } = await this.reviews.block(tx, actor, v, ctx, prepare);
    const [facts, periodTypes, current, sources, creator] = await Promise.all([
      this.facts(tx, [v]),
      this.profile.specialPeriodTypes(tx),
      this.currentOf(tx, [p.id]),
      this.sources(tx, [v]),
      prepare ? tx.userAccount.findUnique({ where: { id: v.createdById }, select: { id: true, displayName: true } }) : null,
    ]);
    const contents = contentsOf(v);
    const brief = (id: string) => {
      const f = facts.get(id);
      return { id, code: f?.code ?? '—', title: f?.title ?? 'A course no longer in the catalogue' };
    };
    return {
      ...this.summary(v, p, current, sources),
      notes: v.notes,
      levels: p.levels.map((l) => ({ position: l.position, label: l.label })),
      periodTypes: periodTypes.map((t: NamedEntry) => ({ key: t.key, name: t.name })),
      options: p.options.map((o) => ({ id: o.id, name: o.name })),
      entries: contents.entries.map((e) => ({ course: this.course(e.courseId, v, facts), level: e.level, period: e.period, kind: e.kind, group: e.group, optionIds: [...e.optionIds] })),
      groups: contents.groups.map((g) => ({ ...g, optionIds: [...g.optionIds] })),
      rules: contents.rules.map((r) => ({ courseId: r.courseId, kind: r.kind, condition: r.condition, courses: coursesIn(r.condition).map(brief) })),
      requirements: contents.requirements.map((r) => ({ ...r })),
      checks: v.status === 'PUBLISHED' ? null : await this.checksOf(tenant, v, p, facts, periodTypes),
      createdBy: creator ?? null,
      review,
      regulatorDecisions,
      can: { edit: prepare && editable, delete: prepare && v.status === 'DRAFT' && v.submittedAt === null, copy: prepare && p.status !== 'CLOSED', ...reviewCan },
    };
  }

}

const labelTaken = (label: string) => problem(409, 'curriculum.label_taken', `This programme already has a version labelled ${label}.`);
const notEditable = (status: CurriculumState) =>
  problem(409, 'curriculum.not_editable', status === 'PUBLISHED' ? 'A published curriculum never changes. Copy it to make a new draft.' : 'This version is in review or decided, so it can’t change. Copy it to make a new draft.');
