// Spec 0048 PR B, Q16 to Q20 and Q26: a curriculum's review. A version is submitted with the chain as it is that day; each
// stage is decided by whoever holds it (Q17, never the submitter, one stage per person); the last approval makes it approved,
// and the Registry publishes it, locking its codes through the catalogue's directory (ADR-041). A regulator's decision is
// recorded on its own. The database refuses on its own a decision by the submitter, a second stage by one person, a
// decision out of turn, and any change to what was decided.
import { Injectable } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import { chainProblem, isCalendarDate, lagosToday, nextStage, stagesForSubmission, type ChainHolder, type ChainStage } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { CatalogueDirectory } from '../catalogue/programme-directory.js';
import { FilesService } from '../files/files.service.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { holds, holdsSomewhere, INSTITUTION } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { CurriculaService, ownerPathOf } from './curricula.service.js';
import { notFound, PREPARE, problem, refuse, UUID } from './curriculum-support.js';
import { ReviewReader, stagesOf, SUBMISSION } from './review-reader.js';
import { StageHolderDirectory } from './stage-holders.js';

const DECIDE = 'curriculum.version.decide';
const PUBLISH = 'curriculum.version.publish';
const REGULATOR = 'curriculum.regulator.record';
const CHAIN = 'curriculum.chain.manage';

export interface Decision {
  comment?: string | null | undefined;
  /** A governance body's stage: the meeting's day and its reference. */
  bodyDecidedOn?: string | undefined;
  bodyReference?: string | null | undefined;
  /** Spec 0048 D2a (B1): the decider's own scanned files, held by the decision for ever. */
  documents?: readonly string[] | undefined;
}
export interface RegulatorBody {
  regulator: string;
  outcome: 'APPROVED' | 'APPROVED_WITH_CONDITIONS' | 'NOT_APPROVED';
  decidedOn: string;
  reference?: string | null | undefined;
  conditions?: string | null | undefined;
  documents?: readonly string[] | undefined;
}

const DESK_ITEMS = 5;
/** What a held document's file says it belongs to (the files module's `owner`). */
const DOCUMENT_OWNER = 'curriculum_document';

@Injectable()
export class CurriculumReviewService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly curricula: CurriculaService,
    private readonly reviews: ReviewReader,
    private readonly stageHolders: StageHolderDirectory,
    private readonly catalogue: CatalogueDirectory,
    private readonly files: FilesService,
  ) {}

  /** Spec 0048 D2a (B1): the files held by a decision, in order, each linked to it once and for ever. */
  private async attach(tx: TenantTx, tenantId: string, actor: Actor, versionId: string, parent: { decisionId: string } | { regulatorDecisionId: string }, ids: readonly string[] | undefined, meta: SessionMeta): Promise<number> {
    const held = await this.files.hold(tx, tenantId, actor, ids ?? [], { type: DOCUMENT_OWNER, id: versionId }, meta);
    if (held.length > 0) await tx.curriculumDocument.createMany({ data: held.map((f, position) => ({ tenantId, versionId, fileId: f.id, position, ...parent })) });
    return held.length;
  }

  /** Spec 0048 D2a: a document on one of the version's decisions, to those its review shows names and comments to. */
  async document(tenant: TenantContext, actor: Actor, id: string, fileId: string, meta: SessionMeta) {
    if (!UUID.test(id) || !UUID.test(fileId)) throw notFound();
    const versionId = await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const { v, p } = await this.curricula.loadVisible(tx, actor, id);
      const detailed = holds(actor, PREPARE, p.context) || this.reviews.mayReview(actor, await this.reviews.context(tx, actor, v.id, ownerPathOf(p), new Date()));
      const linked = await tx.curriculumDocument.findFirst({ where: { versionId: v.id, fileId }, select: { id: true } });
      if (!detailed || !linked) throw notFound();
      return v.id;
    });
    return this.files.readHeld(tenant, actor, fileId, { type: DOCUMENT_OWNER, ids: [versionId] }, meta);
  }

  // ─── Submitting (Q15, Q16)

  async submit(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta, now = new Date()) {
    return this.write(tenant, actor, id, expected, async (tx, v, p) => {
      enforceOn(actor, PREPARE, p.context);
      if (v.status !== 'DRAFT' && v.status !== 'RETURNED') throw problem(409, 'curriculum.not_submittable', 'Only a draft or a returned version is submitted.');
      const { errors } = await this.curricula.checksIn(tx, tenant, v, p);
      if (errors.length > 0) {
        throw Object.assign(problem(422, 'curriculum.not_ready', `Fix ${String(errors.length)} ${errors.length === 1 ? 'problem' : 'problems'} before submitting: ${errors[0]?.message ?? ''}`), {
          errors: errors.map((e) => ({ path: 'contents', code: e.code, message: e.message })),
        });
      }
      const stages = await this.chainStages(tx);
      const holders = stagesForSubmission(stages);
      if (holders.length === 0) throw problem(409, 'curriculum.no_chain', 'The institution has no approval chain for curricula yet. The Registry sets one in the chain’s settings.');
      const number = (await tx.curriculumSubmission.count({ where: { versionId: v.id } })) + 1;
      // The version first: a submission starts only of a version in review (the database checks the one against the other).
      await tx.curriculumVersion.update({ where: { id: v.id }, data: { status: 'IN_REVIEW', submittedAt: v.submittedAt ?? now }, select: { id: true } });
      await tx.curriculumSubmission.create({ data: { tenantId: tenant.tenantId, versionId: v.id, number, submittedById: actor.userId, stages: holders }, select: { id: true } });
      await this.record(tx, tenant.tenantId, actor, 'curriculum.version.submitted', v.id, { status: v.status }, { status: 'IN_REVIEW', submission: number, stages: holders }, null, meta);
    });
  }

  /** Q5: only the submitter, while the submission waits; the version is a draft again. */
  async withdraw(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta, now = new Date()) {
    return this.write(tenant, actor, id, expected, async (tx, v, p) => {
      enforceOn(actor, PREPARE, p.context);
      const s = await this.open(tx, v.id);
      if (s.submittedById !== actor.userId) throw problem(422, 'curriculum.not_submitter', 'Only the person who submitted it can withdraw it.');
      await tx.curriculumSubmission.update({ where: { id: s.id }, data: { status: 'WITHDRAWN', closedAt: now }, select: { id: true } });
      await tx.curriculumVersion.update({ where: { id: v.id }, data: { status: 'DRAFT' }, select: { id: true } });
      await this.record(tx, tenant.tenantId, actor, 'curriculum.version.withdrawn', v.id, { status: 'IN_REVIEW' }, { status: 'DRAFT', submission: s.number }, null, meta);
    });
  }

  // ─── Deciding (Q17, Q18)

  async decide(tenant: TenantContext, actor: Actor, id: string, expected: number, kind: 'APPROVED' | 'RETURNED' | 'REJECTED', body: Decision, meta: SessionMeta, now = new Date()) {
    return this.write(tenant, actor, id, expected, async (tx, v, p) => {
      const s = await this.open(tx, v.id);
      const stages = stagesOf(s);
      const [held] = await this.stageHolders.resolve(tx, [stages[s.stage] as ChainHolder], ownerPathOf(p), now);
      if (!held?.userIds.includes(actor.userId)) throw problem(422, 'curriculum.stage_not_yours', `This stage is for ${held?.name ?? 'someone else'}${held?.at.unitName ? ` of ${held.at.unitName}` : ''}.`);
      if (s.submittedById === actor.userId) throw problem(422, 'curriculum.own_submission', 'You submitted it, so someone else decides it.');
      if (s.decisions.some((d) => d.decidedById === actor.userId)) throw problem(422, 'curriculum.decided_before', 'You decided an earlier stage of this submission, so another person decides this one.');
      if (kind !== 'APPROVED' && !body.comment) throw problem(422, 'curriculum.comment_required', kind === 'RETURNED' ? 'Say what to correct.' : 'Say why it’s turned down.');
      const isBody = stages[s.stage]?.kind === 'BODY';
      if (isBody) {
        if (!body.bodyDecidedOn || !isCalendarDate(body.bodyDecidedOn)) throw problem(422, 'curriculum.body_day_required', `Give the day ${held.name} decided.`);
        if (body.bodyDecidedOn > lagosToday(now)) throw problem(422, 'curriculum.body_day_future', 'Record the body’s decision once it has met.');
      }
      const decision = await tx.curriculumDecision.create({
        data: {
          tenantId: tenant.tenantId,
          submissionId: s.id,
          stage: s.stage,
          kind,
          decidedById: actor.userId,
          decidedAt: now,
          comment: body.comment ?? null,
          ...(isBody ? { bodyDecidedOn: calendarDay(body.bodyDecidedOn ?? ''), bodyReference: body.bodyReference ?? null } : {}),
        },
        select: { id: true },
      });
      const documents = await this.attach(tx, tenant.tenantId, actor, v.id, { decisionId: decision.id }, body.documents, meta);
      const next = kind === 'APPROVED' ? nextStage(s.stage, stages.length) : null;
      if (next !== null) {
        await tx.curriculumSubmission.update({ where: { id: s.id }, data: { stage: next }, select: { id: true } });
      } else {
        // Q18: the last approval approves the version; a return or a rejection closes the submission.
        const closed = kind === 'APPROVED' ? 'APPROVED' : kind;
        await tx.curriculumSubmission.update({ where: { id: s.id }, data: { status: closed, closedAt: now }, select: { id: true } });
        await tx.curriculumVersion.update({ where: { id: v.id }, data: { status: closed }, select: { id: true } });
      }
      await this.record(
        tx,
        tenant.tenantId,
        actor,
        kind === 'APPROVED' ? 'curriculum.stage.approved' : kind === 'RETURNED' ? 'curriculum.stage.returned' : 'curriculum.stage.rejected',
        v.id,
        { submission: s.number, stage: s.stage },
        { stage: s.stage, holder: stages[s.stage], kind, next, bodyDecidedOn: isBody ? body.bodyDecidedOn : null, bodyReference: isBody ? (body.bodyReference ?? null) : null, documents },
        body.comment ?? null,
        meta,
      );
    });
  }

  // ─── Publishing (Q19) and the regulator (Q20)

  async publish(tenant: TenantContext, actor: Actor, id: string, expected: number, meta: SessionMeta, now = new Date()) {
    return this.write(tenant, actor, id, expected, async (tx, v, p) => {
      enforceOn(actor, PUBLISH, INSTITUTION);
      if (v.status !== 'APPROVED') throw problem(409, 'curriculum.not_approved', 'Only an approved version is published.');
      const clash = await tx.curriculumVersion.findFirst({ where: { programmeId: p.id, cohort: v.cohort, status: 'PUBLISHED' }, select: { label: true } });
      if (clash) throw problem(409, 'curriculum.cohort_published', `Version ${clash.label} is already published for the ${v.cohort} cohort.`);
      // Q10: each entry keeps its course as it is today, while the version is approved (the trigger's one exception).
      const facts = await this.catalogue.courses(tx, v.entries.map((e) => e.courseId));
      for (const e of v.entries) {
        const f = facts.get(e.courseId);
        if (!f) throw notFound('curriculum.course_not_found');
        await tx.curriculumEntry.updateMany({ where: { versionId: v.id, courseId: e.courseId }, data: { publishedCode: f.code, publishedTitle: f.title, publishedUnits: f.units } });
      }
      const locked = await this.catalogue.lockCodes(tx, v.entries.map((e) => e.courseId), p.id, now);
      await tx.curriculumVersion.update({ where: { id: v.id }, data: { status: 'PUBLISHED', publishedAt: now }, select: { id: true } });
      await this.record(tx, tenant.tenantId, actor, 'curriculum.version.published', v.id, { status: 'APPROVED' }, { status: 'PUBLISHED', cohort: v.cohort, locked }, null, meta);
    });
  }

  async recordRegulator(tenant: TenantContext, actor: Actor, id: string, body: RegulatorBody, meta: SessionMeta, now = new Date()) {
    if (!UUID.test(id)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const { v, p } = await this.curricula.loadVisible(tx, actor, id);
      enforceOn(actor, REGULATOR, INSTITUTION);
      if (v.submittedAt === null) throw problem(409, 'curriculum.not_submitted', 'A regulator’s decision is recorded on a version that was submitted.');
      if (!p.regulators.includes(body.regulator)) throw problem(422, 'curriculum.regulator_unknown', 'That regulator doesn’t regulate this programme’s qualification.');
      if (!isCalendarDate(body.decidedOn)) throw problem(422, 'curriculum.regulator_day_invalid', 'Give the day the regulator decided.');
      if (body.decidedOn > lagosToday(now)) throw problem(422, 'curriculum.regulator_day_future', 'Record a regulator’s decision once it has been made.');
      if ((body.outcome === 'APPROVED_WITH_CONDITIONS') !== Boolean(body.conditions)) {
        throw problem(422, 'curriculum.regulator_conditions', body.outcome === 'APPROVED_WITH_CONDITIONS' ? 'Say what the conditions are.' : 'Conditions go with an approval with conditions.');
      }
      const recorded = await tx.curriculumRegulatorDecision.create({
        data: { tenantId: tenant.tenantId, versionId: v.id, regulator: body.regulator, outcome: body.outcome, decidedOn: calendarDay(body.decidedOn), reference: body.reference ?? null, conditions: body.conditions ?? null, recordedById: actor.userId, recordedAt: now },
        select: { id: true },
      });
      const documents = await this.attach(tx, tenant.tenantId, actor, v.id, { regulatorDecisionId: recorded.id }, body.documents, meta);
      await this.record(tx, tenant.tenantId, actor, 'curriculum.regulator.recorded', v.id, null, { regulator: body.regulator, outcome: body.outcome, decidedOn: body.decidedOn, reference: body.reference ?? null, documents }, null, meta);
      return this.curricula.viewIn(tx, tenant, actor, v.id);
    });
  }

  // ─── The chain (Q16)

  async chain(tenant: TenantContext, actor: Actor) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, (tx) => this.chainView(tx, actor));
  }

  async saveChain(tenant: TenantContext, actor: Actor, expected: number, stages: ChainStage[], meta: SessionMeta) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      enforceOn(actor, CHAIN, INSTITUTION);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`curriculum-chain:${tenant.tenantId}`}, 0))`;
      const chain = await tx.approvalChain.findFirst({ where: { key: 'curriculum' }, select: { id: true, version: true, stages: { orderBy: { position: 'asc' }, select: { holderKind: true, holderKey: true, enabled: true } } } });
      if ((chain?.version ?? -1) !== expected && !(chain === null && expected === 0)) throw stale();
      const offices = new Set((await tx.office.findMany({ where: { status: 'ACTIVE', scope: 'UNIT', onProgramme: false }, select: { key: true } })).map((o) => o.key));
      const functions = new Set((await tx.governanceBody.findMany({ where: { status: 'ACTIVE', function: { not: null } }, select: { function: true } })).map((b) => b.function ?? ''));
      const p = chainProblem(stages, { offices, functions });
      if (p) throw refuse(p);
      const id = chain?.id ?? (await tx.approvalChain.create({ data: { tenantId: tenant.tenantId, key: 'curriculum' }, select: { id: true } })).id;
      await tx.approvalStage.deleteMany({ where: { chainId: id } });
      await tx.approvalStage.createMany({ data: stages.map((s, position) => ({ tenantId: tenant.tenantId, chainId: id, position, holderKind: s.holder.kind, holderKey: s.holder.key, enabled: s.enabled })) });
      if (chain) await tx.approvalChain.update({ where: { id }, data: { version: { increment: 1 } }, select: { id: true } });
      const before = chain?.stages.map((s) => ({ holder: { kind: s.holderKind, key: s.holderKey }, enabled: s.enabled })) ?? null;
      await this.audit.write(tx, tenant.tenantId, {
        actorType: 'USER',
        actorId: actor.userId,
        action: 'curriculum.chain.changed',
        entityType: 'approval_chain',
        entityId: id,
        ...(before ? { before: { stages: before } } : {}),
        after: { stages },
        reason: null,
        ...SessionService.auditMeta(meta),
      });
      return this.chainView(tx, actor);
    });
  }

  // ─── The desk (Q26)

  /** What waits on the caller: stages they hold, versions to publish, stages nobody holds. Null where they can't act. */
  async desk(tenant: TenantContext, actor: Actor, now = new Date()) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const decides = holdsSomewhere(actor, DECIDE);
      const publishes = holds(actor, PUBLISH, INSTITUTION);
      const appoints = holdsSomewhere(actor, 'staff.appointment.manage');
      const open = decides || appoints ? await tx.curriculumSubmission.findMany({ where: { status: 'OPEN' }, orderBy: { submittedAt: 'asc' }, select: { ...SUBMISSION, versionId: true } }) : [];
      const toDecide: string[] = [];
      const vacant: string[] = [];
      const waitingAt = new Map<string, string>();
      for (const s of open) {
        const v = await tx.curriculumVersion.findUnique({ where: { id: s.versionId }, select: { programmeId: true } });
        if (!v) continue;
        const p = await this.catalogue.programme(tx, v.programmeId, 'resource.not_found');
        const [held] = await this.stageHolders.resolve(tx, [stagesOf(s)[s.stage] as ChainHolder], ownerPathOf(p), now);
        waitingAt.set(s.versionId, held?.name ?? '');
        if (held && held.userIds.length === 0) vacant.push(s.versionId);
        else if (held?.userIds.includes(actor.userId) && s.submittedById !== actor.userId && !s.decisions.some((d) => d.decidedById === actor.userId)) toDecide.push(s.versionId);
      }
      const approved = publishes ? (await tx.curriculumVersion.findMany({ where: { status: 'APPROVED' }, orderBy: { updatedAt: 'asc' }, select: { id: true } })).map((v) => v.id) : [];
      const items = async (ids: readonly string[]) => {
        const rows = await tx.curriculumVersion.findMany({ where: { id: { in: ids.slice(0, DESK_ITEMS) } }, select: { id: true, label: true, cohort: true, programmeId: true } });
        const programmes = await this.catalogue.programmes(tx, rows.map((r) => r.programmeId));
        return ids.slice(0, DESK_ITEMS).flatMap((id) => {
          const r = rows.find((x) => x.id === id);
          const p = r ? programmes.get(r.programmeId) : undefined;
          return r && p ? [{ id: r.id, label: r.label, cohort: r.cohort, programme: { id: p.id, name: p.name, code: p.code, award: p.award }, waitingAt: waitingAt.get(r.id) ?? null }] : [];
        });
      };
      return {
        toDecide: decides ? { count: toDecide.length, items: await items(toDecide) } : null,
        toPublish: publishes ? { count: approved.length, items: await items(approved) } : null,
        vacant: appoints ? { count: vacant.length, items: await items(vacant) } : null,
      };
    });
  }

  // ─── Helpers

  /** One change to one version: its row locked, then seen (404 otherwise) and its version checked, then `write`. */
  private async write(
    tenant: TenantContext,
    actor: Actor,
    id: string,
    expected: number,
    write: (tx: TenantTx, v: Awaited<ReturnType<CurriculaService['loadVisible']>>['v'], p: Awaited<ReturnType<CurriculaService['loadVisible']>>['p']) => Promise<void>,
  ) {
    if (!UUID.test(id)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM curriculum_version WHERE id = ${id}::uuid FOR UPDATE`;
      const { v, p } = await this.curricula.loadVisible(tx, actor, id);
      if (v.version !== expected) throw stale();
      // Before the change: once published, nothing about the version changes, its counter included.
      await tx.curriculumVersion.update({ where: { id: v.id }, data: { version: { increment: 1 } }, select: { id: true } });
      await write(tx, v, p);
      return this.curricula.viewIn(tx, tenant, actor, v.id);
    });
  }

  private async open(tx: TenantTx, versionId: string) {
    const s = await tx.curriculumSubmission.findFirst({ where: { versionId, status: 'OPEN' }, select: SUBMISSION });
    if (!s) throw problem(409, 'curriculum.not_in_review', 'Nothing about this version is waiting for a decision.');
    return s;
  }

  private async chainStages(tx: TenantTx): Promise<ChainStage[]> {
    const chain = await tx.approvalChain.findFirst({ where: { key: 'curriculum' }, select: { stages: { orderBy: { position: 'asc' }, select: { holderKind: true, holderKey: true, enabled: true } } } });
    return (chain?.stages ?? []).map((s) => ({ holder: { kind: s.holderKind, key: s.holderKey }, enabled: s.enabled }));
  }

  private async chainView(tx: TenantTx, actor: Actor) {
    const chain = await tx.approvalChain.findFirst({ where: { key: 'curriculum' }, select: { version: true, stages: { orderBy: { position: 'asc' }, select: { holderKind: true, holderKey: true, enabled: true } } } });
    const offices = new Map((await tx.office.findMany({ where: { scope: 'UNIT', onProgramme: false }, select: { key: true, name: true, status: true } })).map((o) => [o.key, o]));
    const bodies = await tx.governanceBody.findMany({ where: { function: { not: null } }, orderBy: { sortOrder: 'asc' }, select: { function: true, name: true, status: true } });
    const nameOf = (kind: string, key: string) => (kind === 'OFFICE' ? (offices.get(key)?.name ?? key) : (bodies.find((b) => b.function === key)?.name ?? key));
    return {
      version: chain?.version ?? 0,
      stages: (chain?.stages ?? []).map((s) => ({ holder: { kind: s.holderKind, key: s.holderKey }, enabled: s.enabled, name: nameOf(s.holderKind, s.holderKey) })),
      offices: [...offices.values()].filter((o) => o.status === 'ACTIVE').map((o) => ({ key: o.key, name: o.name })),
      bodies: bodies.filter((b) => b.status === 'ACTIVE').map((b) => ({ function: b.function ?? '', name: b.name })),
      canManage: holds(actor, CHAIN, INSTITUTION),
    };
  }

  private async record(tx: TenantTx, tenantId: string, actor: Actor, action: string, entityId: string, before: object | null, after: object, reason: string | null, meta: SessionMeta): Promise<void> {
    await this.audit.write(tx, tenantId, {
      actorType: 'USER',
      actorId: actor.userId,
      action,
      entityType: 'curriculum_version',
      entityId,
      ...(before ? { before } : {}),
      after,
      reason,
      ...SessionService.auditMeta(meta),
    });
  }
}
