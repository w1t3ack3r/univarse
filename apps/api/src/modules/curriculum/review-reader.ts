// Spec 0048 Q16 to Q20, Q22: what a version's review shows, and who sees it. A version in review is read by those who may
// prepare it, by whoever holds the stage that's waiting or decided one, and by the Registry (who publishes). Names, comments
// and the submitter show to the same people; anyone else who reads a published version sees its stages and outcomes.
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import type { ChainHolder } from '@univarse/domain';
import type { Actor } from '../identity/actor.js';
import { FilesService } from '../files/files.service.js';
import { holds, holdsSomewhere, INSTITUTION } from '../identity/policy.js';
import { StageHolderDirectory, type StageHolders } from './stage-holders.js';

export const SUBMISSION = {
  id: true,
  number: true,
  submittedById: true,
  submittedAt: true,
  stages: true,
  stage: true,
  status: true,
  closedAt: true,
  decisions: { orderBy: { stage: 'asc' }, select: { id: true, stage: true, kind: true, decidedById: true, decidedAt: true, comment: true, bodyDecidedOn: true, bodyReference: true } },
} as const;
export type Submission = NonNullable<Awaited<ReturnType<typeof latestOf>>>;
const latestOf = (tx: TenantTx, versionId: string) => tx.curriculumSubmission.findFirst({ where: { versionId }, orderBy: { number: 'desc' }, select: SUBMISSION });

export const stagesOf = (s: Pick<Submission, 'stages'>): ChainHolder[] => s.stages as unknown as ChainHolder[];

export interface ReviewContext {
  readonly submission: Submission | null;
  /** The holders of each of the submission's stages, today. */
  readonly holders: readonly StageHolders[];
  /** The caller holds the stage that's waiting. */
  readonly holdsWaiting: boolean;
  /** The caller decided a stage of this submission. */
  readonly decided: boolean;
}

@Injectable()
export class ReviewReader {
  constructor(
    private readonly stageHolders: StageHolderDirectory,
    private readonly files: FilesService,
  ) {}

  /** Spec 0048 D2a: the documents on a version's decisions, by the decision they're on (read by those `detailed` lets in). */
  private async documents(tx: TenantTx, versionId: string): Promise<Map<string, { id: string; name: string }[]>> {
    const rows = await tx.curriculumDocument.findMany({ where: { versionId }, orderBy: [{ createdAt: 'asc' }, { position: 'asc' }], select: { decisionId: true, regulatorDecisionId: true, fileId: true } });
    const names = await this.files.names(tx, rows.map((r) => r.fileId));
    const out = new Map<string, { id: string; name: string }[]>();
    for (const r of rows) {
      const parent = r.decisionId ?? r.regulatorDecisionId ?? '';
      out.set(parent, [...(out.get(parent) ?? []), { id: r.fileId, name: names.get(r.fileId) ?? 'Document' }]);
    }
    return out;
  }

  /** The version's latest submission, and who holds its stages now. */
  async context(tx: TenantTx, actor: Actor, versionId: string, ownerPath: string, now: Date): Promise<ReviewContext> {
    const submission = await latestOf(tx, versionId);
    if (!submission) return { submission: null, holders: [], holdsWaiting: false, decided: false };
    const holders = await this.stageHolders.resolve(tx, stagesOf(submission), ownerPath, now);
    const holdsWaiting = submission.status === 'OPEN' && (holders[submission.stage]?.userIds.includes(actor.userId) ?? false);
    return { submission, holders, holdsWaiting, decided: submission.decisions.some((d) => d.decidedById === actor.userId) };
  }

  /** Q22: beyond those who may prepare it, a version in review is for its reviewers and the Registry. */
  mayReview(actor: Actor, ctx: ReviewContext): boolean {
    return holds(actor, 'curriculum.version.publish', INSTITUTION) || ctx.holdsWaiting || ctx.decided;
  }

  /** The review as a version shows it, and what the caller may do with it. */
  async block(
    tx: TenantTx,
    actor: Actor,
    v: { readonly id: string; readonly status: string; readonly submittedAt: Date | null },
    ctx: ReviewContext,
    prepare: boolean,
  ) {
    const detailed = prepare || this.mayReview(actor, ctx);
    const s = ctx.submission;
    const ids = s ? [s.submittedById, ...s.decisions.map((d) => d.decidedById)] : [];
    const people = detailed && ids.length > 0 ? new Map((await tx.userAccount.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } })).map((u) => [u.id, u])) : new Map<string, { id: string; displayName: string }>();
    const person = (id: string) => (detailed ? (people.get(id) ?? null) : null);
    const regulators = await tx.curriculumRegulatorDecision.findMany({ where: { versionId: v.id }, orderBy: { id: 'desc' }, select: { id: true, regulator: true, outcome: true, decidedOn: true, reference: true, conditions: true, recordedAt: true } });
    const docs = detailed ? await this.documents(tx, v.id) : new Map<string, { id: string; name: string }[]>();
    const open = s?.status === 'OPEN';
    return {
      review: s
        ? {
            number: s.number,
            status: s.status,
            submittedAt: s.submittedAt.toISOString(),
            submittedBy: person(s.submittedById),
            stages: stagesOf(s).map((h, i) => {
              const d = s.decisions.find((x) => x.stage === i);
              const held = ctx.holders[i];
              return {
                kind: h.kind,
                key: h.key,
                name: held?.name ?? h.key,
                at: held?.at.unitName ?? null,
                state: d ? d.kind : open && i === s.stage ? ('WAITING' as const) : ('PENDING' as const),
                vacant: open && i === s.stage && (held?.userIds.length ?? 0) === 0,
                decision: d
                  ? {
                      kind: d.kind,
                      decidedAt: d.decidedAt.toISOString(),
                      decidedBy: person(d.decidedById),
                      comment: detailed ? d.comment : null,
                      bodyDecidedOn: d.bodyDecidedOn?.toISOString().slice(0, 10) ?? null,
                      bodyReference: d.bodyReference,
                      documents: docs.get(d.id) ?? [],
                    }
                  : null,
              };
            }),
          }
        : null,
      regulatorDecisions: regulators.map((r) => ({
        id: r.id,
        regulator: r.regulator,
        outcome: r.outcome,
        decidedOn: r.decidedOn.toISOString().slice(0, 10),
        reference: r.reference,
        conditions: r.conditions,
        recordedAt: r.recordedAt.toISOString(),
        documents: docs.get(r.id) ?? [],
      })),
      reviewCan: {
        submit: prepare && (v.status === 'DRAFT' || v.status === 'RETURNED'),
        withdraw: prepare && open && s.submittedById === actor.userId,
        decide: open && ctx.holdsWaiting && s.submittedById !== actor.userId && !ctx.decided && holdsSomewhere(actor, 'curriculum.version.decide'),
        publish: v.status === 'APPROVED' && holds(actor, 'curriculum.version.publish', INSTITUTION),
        recordRegulator: v.submittedAt !== null && holds(actor, 'curriculum.regulator.record', INSTITUTION),
      },
    };
  }
}
