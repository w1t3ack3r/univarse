// Spec 0048 (P2-S5 PR A, Academics): curriculum versions and their contents. Bodies are strict; the rules (levels, groups,
// cycles, what may change when) are the use case's and the database's, answered as 422 or 409 with a stable code.
import { z } from 'zod';
import { defineOperations, type PathParam } from './operation.js';
import { Cursor, paged, PageLimit } from './pagination.js';
import { FILE_DOWNLOAD_TYPES } from './responses.js';

const Uuid = z.string().meta({ format: 'uuid' });
const Instant = z.string().meta({ format: 'date-time' });
const Session = z.string().max(20).meta({ description: 'Two years in a row: 2025/2026.' });
const Label = z.string().trim().min(1).max(20).meta({ description: 'Letters, digits, dots and hyphens: 2025.1.' });
const Level = z.number().int().min(1).max(20).meta({ description: 'The level’s position in the qualification’s labels, from 1.' });
const PeriodType = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const Units = z.number().int().min(0).max(600);
const Count = z.number().int().min(0).max(60);

export const CurriculumStatus = z.enum(['DRAFT', 'IN_REVIEW', 'RETURNED', 'REJECTED', 'APPROVED', 'PUBLISHED']);
export const CurriculumEntryKind = z.enum(['COMPULSORY', 'REQUIRED', 'ELECTIVE']);
const RuleKind = z.enum(['PREREQUISITE', 'COREQUISITE']);
const RequirementKind = z.enum(['SIWES', 'TEACHING_PRACTICE', 'PROJECT', 'PRACTICAL']);

/** Q8: a semester by number, or a special period by its type's key. */
export const CurriculumPeriod = z
  .union([z.object({ semester: z.number().int().min(1).max(3) }).strict(), z.object({ special: PeriodType }).strict()])
  .meta({ description: 'A semester (1 to 3), or a special period by its type: `{ "special": "siwes" }`.' });

// ─── Rules (Q13): three levels spelled out, so the schema itself holds the depth.

const Leaf = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('PASSED'), courseId: Uuid }).strict(),
  z.object({ kind: z.literal('TAKEN'), courseId: Uuid }).strict(),
  z.object({ kind: z.literal('ONE_OF'), courseIds: z.array(Uuid).min(2).max(20) }).strict(),
  z.object({ kind: z.literal('UNITS'), atLeast: z.number().int().min(1).max(600) }).strict(),
  z.object({ kind: z.literal('LEVEL'), level: Level }).strict(),
]);
const Join = z.enum(['ALL', 'ANY']);
const Group1 = z.object({ kind: Join, of: z.array(Leaf).min(2).max(20) }).strict();
const Group2 = z.object({ kind: Join, of: z.array(z.union([Leaf, Group1])).min(2).max(20) }).strict();
const Group3 = z.object({ kind: Join, of: z.array(z.union([Leaf, Group1, Group2])).min(2).max(20) }).strict();
export const CurriculumCondition = z
  .union([Leaf, Group3])
  .meta({ description: 'A condition: passed, taken, one of, units passed, a level completed; or `ALL`/`ANY` of conditions, three deep at most.' });

// ─── Contents, as written (Q8 to Q14)

const OptionIds = z.array(Uuid).max(200);
export const CurriculumEntryInput = z
  .object({
    courseId: Uuid,
    level: Level,
    period: CurriculumPeriod,
    kind: CurriculumEntryKind,
    group: z.string().min(1).max(40).nullable().meta({ description: 'An elective’s group, by its key; null for any other.' }),
    optionIds: OptionIds.optional().meta({ description: 'Limited to these options; left out or empty, every option.' }),
  })
  .strict();
export const CurriculumGroupInput = z
  .object({
    key: z.string().min(1).max(40).meta({ description: 'The group’s key within this version: what its electives name.' }),
    name: z.string().trim().min(1).max(80),
    level: Level,
    period: CurriculumPeriod,
    minCourses: Count.nullable(),
    maxCourses: Count.nullable(),
    minUnits: Units.nullable(),
    maxUnits: Units.nullable(),
    optionIds: OptionIds.optional(),
  })
  .strict();
export const CurriculumRuleInput = z.object({ courseId: Uuid, kind: RuleKind, condition: CurriculumCondition }).strict();
export const CurriculumRequirementInput = z
  .object({
    kind: RequirementKind,
    level: Level,
    period: CurriculumPeriod,
    duration: z.object({ amount: z.number().int().min(1).max(104), per: z.enum(['WEEKS', 'MONTHS']) }).strict().nullable(),
    courseId: Uuid.nullable().meta({ description: 'When the requirement is also one of this version’s courses.' }),
    conditions: z.string().trim().min(1).max(500).nullable(),
  })
  .strict();
export const PutCurriculumContentsBody = z
  .object({
    entries: z.array(CurriculumEntryInput).max(600),
    groups: z.array(CurriculumGroupInput).max(120),
    rules: z.array(CurriculumRuleInput).max(600),
    requirements: z.array(CurriculumRequirementInput).max(40),
  })
  .strict()
  .meta({ description: 'The whole contents, replacing what was there: groups, entries, rules and requirements together.' });

// ─── Versions (Q3 to Q7)

export const CreateCurriculumBody = z
  .object({
    programmeId: Uuid,
    cohort: Session,
    label: Label.optional().meta({ description: 'Left out: the next free for the cohort’s year (2025.1, 2025.2).' }),
    edition: z.string().trim().min(1).max(60).nullable().optional(),
    notes: z.string().trim().min(1).max(2000).nullable().optional(),
  })
  .strict();
export const CopyCurriculumBody = z
  .object({ cohort: Session, label: Label.optional(), notes: z.string().trim().min(1).max(2000).nullable().optional() })
  .strict()
  .meta({ description: 'A new draft of the same programme with everything this one holds, for a cohort.' });
export const UpdateCurriculumBody = z
  .object({ label: Label.optional(), cohort: Session.optional(), edition: z.string().trim().min(1).max(60).nullable().optional(), notes: z.string().trim().min(1).max(2000).nullable().optional() })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'Change at least one thing.' });
export const CurriculaQuery = z
  .object({
    programmeId: Uuid.meta({ description: 'The programme’s versions, the newest cohort first.' }),
    cursor: Cursor.optional(),
    limit: PageLimit.optional(),
  })
  .strict();
export const CurriculumForQuery = z.object({ programmeId: Uuid, cohort: Session }).strict();

const ProgrammeRef = z.object({ id: Uuid, name: z.string(), code: z.string().nullable(), award: z.string() }).strict();
const PersonRef = z.object({ id: Uuid, displayName: z.string() }).strict();
const VersionRef = z.object({ id: Uuid, label: z.string(), cohort: z.string() }).strict();
const Problem = z.object({ code: z.string(), message: z.string() }).strict();

export const CurriculumSummary = z
  .object({
    id: Uuid,
    programme: ProgrammeRef,
    label: z.string(),
    cohort: z.string(),
    edition: z.string().nullable(),
    status: CurriculumStatus,
    copiedFrom: VersionRef.nullable().meta({ description: 'Null once the draft it came from was deleted.' }),
    publishedAt: Instant.nullable(),
    createdAt: Instant,
    /** Q4: published, and the one new students of the programme are admitted to now. */
    current: z.boolean(),
    version: z.number().int(),
  })
  .strict();
export const CurriculumList = paged(CurriculumSummary);

const CourseFacts = z
  .object({ id: Uuid, code: z.string(), title: z.string(), units: z.number().int(), status: z.enum(['ACTIVE', 'RETIRED']) })
  .strict()
  .meta({ description: 'As the catalogue has it today; for a published version, as it was when published (Q10).' });
export const CurriculumEntryView = z
  .object({ course: CourseFacts, level: z.number().int(), period: CurriculumPeriod, kind: CurriculumEntryKind, group: z.string().nullable(), optionIds: z.array(Uuid) })
  .strict();
export const CurriculumGroupView = CurriculumGroupInput.extend({ optionIds: z.array(Uuid) }).strict();
const CourseBrief = z.object({ id: Uuid, code: z.string(), title: z.string() }).strict();
export const CurriculumRuleView = z
  .object({ courseId: Uuid, kind: RuleKind, condition: CurriculumCondition, courses: z.array(CourseBrief).meta({ description: 'Every course the condition names.' }) })
  .strict();
export const CurriculumRequirementView = CurriculumRequirementInput;

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).meta({ description: 'A calendar day, YYYY-MM-DD.' });
/** Spec 0048 D2a (B1, Q18, Q20): a document on a decision, read at `GET /curricula/{id}/documents/{fileId}`. */
const DocumentRef = z.object({ id: Uuid, name: z.string() }).strict();
const Documents = z
  .array(Uuid)
  .max(5)
  .optional()
  .meta({ description: 'Up to five of your own files, uploaded and scanned clean; held by the decision for ever.' });
const Holder = z.object({ kind: z.enum(['OFFICE', 'BODY']), key: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/) }).strict().meta({ description: 'An office by its key (`department_head`), or a governance body by its function (`academic_governing_body`).' });
const DecisionKind = z.enum(['APPROVED', 'RETURNED', 'REJECTED']);
export const CurriculumReview = z
  .object({
    number: z.number().int(),
    status: z.enum(['OPEN', 'APPROVED', 'RETURNED', 'REJECTED', 'WITHDRAWN']),
    submittedAt: Instant,
    submittedBy: PersonRef.nullable().meta({ description: 'Shown to those who may prepare it, its reviewers and the Registry.' }),
    stages: z.array(
      z
        .object({
          kind: z.enum(['OFFICE', 'BODY']),
          key: z.string(),
          name: z.string().meta({ description: 'The office’s or body’s name.' }),
          at: z.string().nullable().meta({ description: 'For an office: the unit whose holder decides it now.' }),
          state: z.enum(['APPROVED', 'RETURNED', 'REJECTED', 'WAITING', 'PENDING']),
          vacant: z.boolean().meta({ description: 'It waits and nobody holds it (Q17: no override; an appointment fills it).' }),
          decision: z
            .object({
              kind: DecisionKind,
              decidedAt: Instant,
              decidedBy: PersonRef.nullable(),
              comment: z.string().nullable(),
              bodyDecidedOn: Day.nullable(),
              bodyReference: z.string().nullable(),
              documents: z.array(DocumentRef).meta({ description: 'Shown with the names and comments, to those with a part in the review.' }),
            })
            .strict()
            .nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export const RegulatorDecisionView = z
  .object({
    id: Uuid,
    regulator: z.string(),
    outcome: z.enum(['APPROVED', 'APPROVED_WITH_CONDITIONS', 'NOT_APPROVED']),
    decidedOn: Day,
    reference: z.string().nullable(),
    conditions: z.string().nullable(),
    recordedAt: Instant,
    documents: z.array(DocumentRef),
  })
  .strict();

export const CurriculumView = CurriculumSummary.extend({
  notes: z.string().nullable(),
  levels: z.array(z.object({ position: z.number().int(), label: z.string() }).strict()).meta({ description: 'The qualification’s levels, in order.' }),
  periodTypes: z.array(z.object({ key: z.string(), name: z.string() }).strict()).meta({ description: 'The institution’s special periods.' }),
  options: z.array(z.object({ id: Uuid, name: z.string() }).strict()).meta({ description: 'The programme’s options or NCE combinations.' }),
  regulators: z.array(z.object({ key: z.string(), name: z.string() }).strict()).meta({ description: 'The regulators of the programme’s qualification, for recording their decisions (Q20).' }),
  entries: z.array(CurriculumEntryView),
  groups: z.array(CurriculumGroupView),
  rules: z.array(CurriculumRuleView),
  requirements: z.array(CurriculumRequirementView),
  /** Q15: shown on a version not yet published. Errors stop submission; warnings go to the reviewers. */
  checks: z.object({ errors: z.array(Problem), warnings: z.array(Problem) }).strict().nullable(),
  createdBy: PersonRef.nullable().meta({ description: 'Shown to those who may prepare it.' }),
  /** PR B, Q16 to Q18: the latest submission and its stages; null for a version never submitted. */
  review: CurriculumReview.nullable(),
  /** Q20: regulators' decisions on it, newest first. */
  regulatorDecisions: z.array(RegulatorDecisionView),
  can: z
    .object({
      edit: z.boolean(),
      delete: z.boolean(),
      copy: z.boolean(),
      submit: z.boolean(),
      withdraw: z.boolean(),
      decide: z.boolean().meta({ description: 'The caller holds the stage that waits, didn’t submit it, and decided no other stage of it.' }),
      publish: z.boolean(),
      recordRegulator: z.boolean(),
    })
    .strict(),
}).strict();

const Placement = z.object({ level: z.number().int(), period: CurriculumPeriod, kind: CurriculumEntryKind, group: z.string().nullable() }).strict();
export const CurriculumChanges = z
  .object({
    from: VersionRef.nullable().meta({ description: 'The version this one was copied from; null when it wasn’t, or that draft is gone.' }),
    added: z.array(CurriculumEntryView),
    removed: z.array(CurriculumEntryView),
    moved: z.array(z.object({ course: CourseFacts, before: Placement, after: Placement }).strict()),
    groupsAdded: z.array(CurriculumGroupView),
    groupsRemoved: z.array(CurriculumGroupView),
    groupsChanged: z.array(z.object({ before: CurriculumGroupView, after: CurriculumGroupView }).strict()),
    rulesChanged: z.array(z.object({ course: CourseBrief, kind: RuleKind, before: CurriculumCondition.nullable(), after: CurriculumCondition.nullable() }).strict()),
    requirementsChanged: z.boolean(),
    none: z.boolean(),
  })
  .strict();
export const CurriculumFor = z.object({ curriculum: CurriculumSummary.nullable() }).strict();

// ─── The review (PR B)

const Comment = z.string().trim().min(1).max(2000);
export const ApproveCurriculumBody = z
  .object({
    comment: Comment.optional(),
    bodyDecidedOn: Day.optional().meta({ description: 'A governance body’s stage: the day it decided. Required there.' }),
    bodyReference: z.string().trim().min(1).max(120).nullable().optional(),
    documents: Documents,
  })
  .strict();
export const ReturnCurriculumBody = ApproveCurriculumBody.extend({ comment: Comment.meta({ description: 'What to correct, or why it’s turned down.' }) }).strict();
export const RecordRegulatorDecisionBody = z
  .object({
    regulator: z.string().regex(/^[a-z][a-z0-9_]{0,19}$/).meta({ description: 'One of the programme’s qualification’s regulators: `nuc`, `nbte`, `ncce`.' }),
    outcome: z.enum(['APPROVED', 'APPROVED_WITH_CONDITIONS', 'NOT_APPROVED']),
    decidedOn: Day,
    reference: z.string().trim().min(1).max(120).nullable().optional(),
    conditions: z.string().trim().min(1).max(2000).nullable().optional(),
    documents: Documents,
  })
  .strict();
export const CurriculumChain = z
  .object({
    version: z.number().int(),
    stages: z.array(z.object({ holder: Holder, enabled: z.boolean(), name: z.string() }).strict()),
    offices: z.array(z.object({ key: z.string(), name: z.string() }).strict()).meta({ description: 'The institution’s unit offices a stage can name.' }),
    bodies: z.array(z.object({ function: z.string(), name: z.string() }).strict()).meta({ description: 'Its governance bodies with a function a stage can name.' }),
    canManage: z.boolean(),
  })
  .strict();
export const PutCurriculumChainBody = z
  .object({ stages: z.array(z.object({ holder: Holder, enabled: z.boolean() }).strict()).min(1).max(8) })
  .strict()
  .meta({ description: 'The stages in order; at least one on. A submission keeps the chain it was submitted with.' });
const DeskItem = z
  .object({ id: Uuid, label: z.string(), cohort: z.string(), programme: ProgrammeRef, waitingAt: z.string().nullable().meta({ description: 'The stage it waits at.' }) })
  .strict();
const DeskList = z.object({ count: z.number().int(), items: z.array(DeskItem).meta({ description: 'The first five, oldest first.' }) }).strict();
export const CurriculumDesk = z
  .object({
    toDecide: DeskList.nullable().meta({ description: 'Stages you hold and may decide; null if you decide none.' }),
    toPublish: DeskList.nullable().meta({ description: 'Approved versions to publish; null without the permission.' }),
    vacant: DeskList.nullable().meta({ description: 'Stages that wait with nobody holding them; for those who make appointments.' }),
  })
  .strict();

// ─── Operations (`@Product('academics')`)

const id: PathParam = {
  schema: Uuid,
  description: 'The curriculum version’s id. A malformed id, an unknown one, or one you may not see is 404.',
  invalid: { status: 404, code: 'resource.not_found' },
};
const VERSION_FACTS = ['curriculum.label_invalid', 'curriculum.cohort_invalid', 'curriculum.label_taken'] as const;
const CONTENTS = [
  'curriculum.level_invalid',
  'curriculum.period_invalid',
  'curriculum.course_repeated',
  'curriculum.elective_no_group',
  'curriculum.elective_wrong_group',
  'curriculum.group_not_elective',
  'curriculum.group_invalid',
  'curriculum.group_name_invalid',
  'curriculum.group_repeated',
  'curriculum.group_unbounded',
  'curriculum.group_bound_invalid',
  'curriculum.group_bound_order',
  'curriculum.option_invalid',
  'curriculum.option_repeated',
  'curriculum.rule_course_absent',
  'curriculum.rule_repeated',
  'curriculum.rule_cycle',
  'curriculum.rule.own_course',
  'curriculum.rule.one_of_short',
  'curriculum.rule.course_repeated',
  'curriculum.rule.units_invalid',
  'curriculum.rule.level_invalid',
  'curriculum.rule.group_short',
  'curriculum.rule.too_deep',
  'curriculum.rule.too_long',
  'curriculum.requirement_duration_invalid',
  'curriculum.requirement_course_invalid',
  'curriculum.requirement_conditions_long',
  'curriculum.too_large',
] as const;
const FROZEN = 'curriculum.not_editable';
const STAGE = ['curriculum.stage_not_yours', 'curriculum.own_submission', 'curriculum.decided_before', 'curriculum.comment_required', 'curriculum.body_day_required', 'curriculum.body_day_future', 'file.not_holdable'] as const;
const WRITE = { success: 200, response: CurriculumView, etag: true, ifMatch: true, tag: 'curriculum', params: { id } } as const;

export const CurriculumOps = defineOperations({
  listCurricula: { operationId: 'listCurricula', summary: 'A programme’s curriculum versions, newest cohort first; drafts only where you may see them', tag: 'curriculum', query: CurriculaQuery, success: 200, response: CurriculumList, errors: { 404: ['curriculum.programme_not_found'] } },
  getCurriculumFor: {
    operationId: 'getCurriculumFor',
    summary: 'The published version that applies to a programme’s cohort (Q4), or none',
    tag: 'curriculum',
    query: CurriculumForQuery,
    success: 200,
    response: CurriculumFor,
    errors: { 404: ['curriculum.programme_not_found'], 422: ['curriculum.cohort_invalid'] },
  },
  getCurriculum: { operationId: 'getCurriculum', summary: 'One version, with its contents and, until published, its checks', tag: 'curriculum', params: { id }, success: 200, response: CurriculumView, etag: true },
  getCurriculumChanges: { operationId: 'getCurriculumChanges', summary: 'What changed from the version this one was copied from (Q7)', tag: 'curriculum', params: { id }, success: 200, response: CurriculumChanges },
  createCurriculum: {
    operationId: 'createCurriculum',
    summary: 'Start a draft for a programme and cohort (Idempotency-Key required; a replay answers with the same draft)',
    tag: 'curriculum',
    body: CreateCurriculumBody,
    success: 201,
    response: CurriculumView,
    etag: true,
    errors: { 404: ['curriculum.programme_not_found'], 409: ['curriculum.label_taken', 'curriculum.key_reused'], 422: [...VERSION_FACTS, 'curriculum.programme_closed'] },
  },
  copyCurriculum: {
    operationId: 'copyCurriculum',
    summary: 'A new draft with everything this version holds (Idempotency-Key required)',
    tag: 'curriculum',
    params: { id },
    body: CopyCurriculumBody,
    success: 201,
    response: CurriculumView,
    etag: true,
    errors: { 409: ['curriculum.label_taken', 'curriculum.key_reused'], 422: [...VERSION_FACTS, 'curriculum.programme_closed'] },
  },
  updateCurriculum: { ...WRITE, operationId: 'updateCurriculum', summary: 'Change a draft’s label, cohort, edition or notes', body: UpdateCurriculumBody, errors: { 409: [FROZEN, 'curriculum.label_taken'], 422: [...VERSION_FACTS] } },
  putCurriculumContents: {
    ...WRITE,
    operationId: 'putCurriculumContents',
    summary: 'Replace a draft’s contents: its groups, courses, rules and requirements, together',
    body: PutCurriculumContentsBody,
    errors: { 404: ['curriculum.course_not_found'], 409: [FROZEN], 422: [...CONTENTS] },
  },
  submitCurriculum: {
    ...WRITE,
    operationId: 'submitCurriculum',
    summary: 'Submit a draft or returned version to the institution’s approval chain (Q15, Q16)',
    errors: { 409: ['curriculum.not_submittable', 'curriculum.no_chain'], 422: ['curriculum.not_ready'] },
  },
  withdrawCurriculum: { ...WRITE, operationId: 'withdrawCurriculum', summary: 'Withdraw your submission while it waits; the version is a draft again', errors: { 409: ['curriculum.not_in_review'], 422: ['curriculum.not_submitter'] } },
  approveCurriculum: { ...WRITE, operationId: 'approveCurriculum', summary: 'Approve the stage you hold (step-up); the last approval approves the version', body: ApproveCurriculumBody, errors: { 409: ['curriculum.not_in_review'], 422: [...STAGE] } },
  returnCurriculum: { ...WRITE, operationId: 'returnCurriculum', summary: 'Return it for correction, saying what (step-up)', body: ReturnCurriculumBody, errors: { 409: ['curriculum.not_in_review'], 422: [...STAGE] } },
  rejectCurriculum: { ...WRITE, operationId: 'rejectCurriculum', summary: 'Turn it down, saying why (step-up); a new draft can be copied from it', body: ReturnCurriculumBody, errors: { 409: ['curriculum.not_in_review'], 422: [...STAGE] } },
  publishCurriculum: {
    ...WRITE,
    operationId: 'publishCurriculum',
    summary: 'Publish an approved version (step-up): it keeps its courses as they are and locks their codes (Q19)',
    errors: { 404: ['curriculum.course_not_found'], 409: ['curriculum.not_approved', 'curriculum.cohort_published'] },
  },
  recordCurriculumRegulatorDecision: {
    operationId: 'recordCurriculumRegulatorDecision',
    summary: 'Record a regulator’s decision on a submitted version; never a stage (Q20)',
    tag: 'curriculum',
    params: { id },
    body: RecordRegulatorDecisionBody,
    success: 201,
    response: CurriculumView,
    errors: { 409: ['curriculum.not_submitted'], 422: ['curriculum.regulator_unknown', 'curriculum.regulator_day_invalid', 'curriculum.regulator_day_future', 'curriculum.regulator_conditions', 'file.not_holdable'] },
  },
  getCurriculumDocument: {
    operationId: 'getCurriculumDocument',
    summary: 'A document on one of its decisions (binary), to those with a part in its review',
    tag: 'curriculum',
    params: {
      id,
      fileId: {
        schema: Uuid,
        description: 'The document’s file id. One that isn’t on this version’s decisions, or that you may not read, is 404.',
        invalid: { status: 404, code: 'resource.not_found' },
      },
    },
    success: 200,
    binary: FILE_DOWNLOAD_TYPES,
    errors: { 409: ['file.not_ready'] },
  },
  getCurriculumChain: { operationId: 'getCurriculumChain', summary: 'The institution’s curriculum approval chain', tag: 'curriculum', success: 200, response: CurriculumChain, etag: true },
  putCurriculumChain: {
    operationId: 'putCurriculumChain',
    summary: 'Change the approval chain (step-up); a submission keeps the chain it was submitted with',
    tag: 'curriculum',
    body: PutCurriculumChainBody,
    success: 200,
    response: CurriculumChain,
    etag: true,
    ifMatch: true,
    errors: { 422: ['curriculum.chain.length', 'curriculum.chain.none_on', 'curriculum.chain.holder_repeated', 'curriculum.chain.office_unknown', 'curriculum.chain.body_unknown'] },
  },
  getCurriculumDesk: { operationId: 'getCurriculumDesk', summary: 'What waits on you: stages to decide, versions to publish, stages nobody holds (Q26)', tag: 'curriculum', success: 200, response: CurriculumDesk },
  deleteCurriculum: {
    operationId: 'deleteCurriculum',
    summary: 'Delete a draft that was never submitted (If-Match)',
    tag: 'curriculum',
    params: { id },
    success: 204,
    ifMatch: true,
    errors: { 409: ['curriculum.not_deletable'] },
  },
});
