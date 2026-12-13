// Spec 0047 Q15 to Q21 (P2-S4): courses and the equivalences between them. Bodies are strict; rules (codes, units, owners,
// who may decide) are the use case's, answered as 422 or 409 with a stable code.
import { z } from 'zod';
import { defineOperations, type PathParam } from './operation.js';
import { Cursor, paged, PageLimit } from './pagination.js';

const Uuid = z.string().meta({ format: 'uuid' });
const Instant = z.string().meta({ format: 'date-time' });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).meta({ description: 'A calendar day, YYYY-MM-DD.' });
const Reason = z.string().trim().min(1).max(500);
const Session = z.string().max(20).meta({ description: 'Two years in a row: 2025/2026.' });
const CourseStatus = z.enum(['ACTIVE', 'RETIRED']);
const ContactComponent = z.enum(['THEORY', 'TUTORIAL', 'PRACTICAL', 'WORKSHOP', 'LABORATORY', 'STUDIO', 'FIELDWORK']);
const ContactPeriod = z.enum(['WEEK', 'SEMESTER']);

const UnitRef = z.object({ id: Uuid, name: z.string(), code: z.string().nullable() }).strict();
const Ref = z.object({ id: Uuid, key: z.string(), name: z.string() }).strict();
const PersonRef = z.object({ id: Uuid, displayName: z.string() }).strict();
const ProgrammeRef = z.object({ id: Uuid, code: z.string().nullable(), name: z.string() }).strict();

// ─── Courses (Q15 to Q18)

export const CoursesQuery = z
  .object({
    q: z.string().trim().min(1).max(100).optional().meta({ description: 'Courses whose title or code contains this; `csc101` finds CSC 101.' }),
    unitId: Uuid.optional().meta({ description: 'Owned by this unit or one under it.' }),
    levelId: Uuid.optional(),
    tagId: Uuid.optional(),
    semester: z.enum(['1', '2', '3']).optional().meta({ description: 'Its usual semester.' }),
    status: CourseStatus.optional().meta({ description: 'Left out: active courses.' }),
    cursor: Cursor.optional(),
    limit: PageLimit.optional(),
  })
  .strict();

export const CourseRow = z
  .object({
    id: Uuid,
    /** In its one form: "CSC 101". */
    code: z.string(),
    title: z.string(),
    creditUnits: z.number().int(),
    level: Ref.nullable(),
    usualSemester: z.number().int().nullable(),
    owner: UnitRef,
    tags: z.array(Ref),
    status: CourseStatus,
  })
  .strict();
export const CourseList = paged(CourseRow);

/** As the institution’s document states them, per week or per semester, and never converted (Q17). Hours are a decimal as text. */
const ContactHoursView = z.object({ component: ContactComponent, hours: z.string(), per: ContactPeriod }).strict();
const Facts = {
  code: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  creditUnits: z.number().int(),
  level: Ref.nullable(),
  usualSemester: z.number().int().nullable(),
  owner: UnitRef,
  /** What kind of course it is. Core or elective is the curriculum’s to say, per programme. */
  tags: z.array(Ref),
  contactHours: z.array(ContactHoursView),
  status: CourseStatus,
};

export const CourseView = z
  .object({
    id: Uuid,
    ...Facts,
    /** The day it’s read as at; null for today. */
    asAt: Day.nullable(),
    /** A record depends on the code, so it can’t be corrected any more. */
    codeLocked: z.boolean(),
    createdOn: Day,
    lastChangedOn: Day,
    version: z.number().int(),
    /** What the caller may do here (each action is still decided when it’s asked for). */
    can: z.object({ manage: z.boolean(), proposeEquivalence: z.boolean() }).strict(),
  })
  .strict();

export const CourseChangeKind = z.enum([
  'CREATED',
  'RETITLED',
  'DESCRIBED',
  'UNITS_CHANGED',
  'LEVEL_CHANGED',
  'SEMESTER_CHANGED',
  'CODE_CORRECTED',
  'OWNER_CHANGED',
  'TAGS_CHANGED',
  'CONTACT_HOURS_CHANGED',
  'RETIRED',
  'REACTIVATED',
]);
export const CourseHistory = z
  .object({
    data: z.array(
      z
        .object({
          id: Uuid,
          kinds: z.array(CourseChangeKind),
          effectiveFrom: Day,
          recordedAt: Instant,
          /** The course after the change. */
          state: z.object(Facts).strict(),
          /** Who and why: only for those who may change it (Q24). */
          actor: PersonRef.nullable(),
          reason: z.string().nullable(),
        })
        .strict(),
    ),
    /** Whether who and why are shown. */
    detailed: z.boolean(),
  })
  .strict();

export const GetCourseQuery = z.object({ asAt: Day.optional().meta({ description: 'The course as it was on this day (Q18).' }) }).strict();

const Dated = { effectiveFrom: Day.optional().meta({ description: 'Today in Africa/Lagos if left out; never in the future.' }) };
const CodeInput = z.string().min(1).max(40).meta({ description: 'However it’s written: `csc-101` and `CSC101` are CSC 101.' });
const Title = z.string().trim().min(1).max(200);
const Description = z.string().trim().max(4000);
const CreditUnits = z.number().int().min(0).max(999).meta({ description: 'A whole number from 0 to 60.' });
const UsualSemester = z.number().int().min(0).max(99).meta({ description: 'From 1 to 3.' });
const ContactHoursInput = z
  .array(z.object({ component: ContactComponent, hours: z.string().max(10).meta({ description: 'Above 0, with one decimal place at most: `1.5`.' }), per: ContactPeriod }).strict())
  .max(7);
const TagIds = z.array(Uuid).max(20);

export const CreateCourseBody = z
  .object({
    code: CodeInput,
    title: Title,
    description: Description.nullable().optional(),
    creditUnits: CreditUnits,
    levelId: Uuid.nullable().optional(),
    usualSemester: UsualSemester.nullable().optional(),
    ownerId: Uuid.meta({ description: 'Any active unit except the institution itself.' }),
    tagIds: TagIds.optional(),
    contactHours: ContactHoursInput.optional(),
    ...Dated,
  })
  .strict();
export const UpdateCourseBody = z
  .object({
    code: CodeInput.optional().meta({ description: 'A correction, until a record depends on the code.' }),
    title: Title.optional(),
    description: Description.nullable().optional(),
    creditUnits: CreditUnits.optional(),
    levelId: Uuid.nullable().optional(),
    usualSemester: UsualSemester.nullable().optional(),
    ownerId: Uuid.optional().meta({ description: 'Another owner needs your permission on both units.' }),
    tagIds: TagIds.optional().meta({ description: 'All of them: what isn’t listed is taken off.' }),
    contactHours: ContactHoursInput.optional().meta({ description: 'All of them: what isn’t listed is taken off.' }),
    ...Dated,
    reason: Reason.optional(),
  })
  .strict()
  .refine((b) => Object.entries(b).some(([k, v]) => k !== 'effectiveFrom' && k !== 'reason' && v !== undefined), { message: 'Change at least one thing.' });
export const RetireCourseBody = z.object({ ...Dated, reason: Reason }).strict();
export const ReactivateCourseBody = z.object({ ownerId: Uuid.optional().meta({ description: 'A new owner, when the one it had isn’t active.' }), ...Dated, reason: Reason }).strict();

// ─── Equivalences (Q19, Q20)

const EquivalenceStatus = z.enum(['PROPOSED', 'APPROVED', 'REJECTED', 'WITHDRAWN']);
const EquivalenceCourse = z.object({ id: Uuid, code: z.string(), title: z.string(), creditUnits: z.number().int(), status: CourseStatus, owner: UnitRef }).strict();
/** Which academic body decided, when, and its reference. UniVarse records that decision; it doesn’t replace it. */
const BodyDecision = z.object({ body: z.string(), decidedOn: Day, reference: z.string().nullable() }).strict();

export const EquivalenceView = z
  .object({
    id: Uuid,
    status: EquivalenceStatus,
    /** Passing every one of these counts as `countsAs`; and the other way round, unless `oneWay`. */
    passed: z.array(EquivalenceCourse),
    countsAs: z.array(EquivalenceCourse),
    oneWay: z.boolean(),
    /** Each side’s credit units today, added up, for the person who decides. */
    passedUnits: z.number().int(),
    countsAsUnits: z.number().int(),
    appliesFrom: z.string(),
    /** The first session it no longer applies in; null unless it’s been ended. */
    endsFrom: z.string().nullable(),
    /** The programmes it’s limited to; empty for every programme. */
    programmes: z.array(ProgrammeRef),
    approval: BodyDecision.nullable(),
    end: BodyDecision.nullable(),
    /** Whether `proposals` is shown: only where your permission to propose or approve covers one of its courses (Q24). */
    detailed: z.boolean(),
    /** Newest first: what was asked for, by whom and why, and what became of it. */
    proposals: z.array(
      z
        .object({
          id: Uuid,
          kind: z.enum(['APPROVAL', 'END']),
          status: EquivalenceStatus,
          endsFrom: z.string().nullable(),
          reason: z.string(),
          proposedBy: PersonRef.nullable(),
          proposedAt: Instant,
          decidedBy: PersonRef.nullable(),
          decidedAt: Instant.nullable(),
          rejectionReason: z.string().nullable(),
        })
        .strict(),
    ),
    version: z.number().int(),
    can: z.object({ withdraw: z.boolean(), proposeEnd: z.boolean(), decide: z.boolean() }).strict(),
  })
  .strict();
export const EquivalenceList = paged(EquivalenceView);
export const EquivalencesQuery = z
  .object({
    courseId: Uuid.optional().meta({ description: 'Those with this course on either side.' }),
    show: z
      .enum(['WAITING', 'TO_DECIDE', 'APPROVED', 'ENDED', 'TURNED_DOWN'])
      .optional()
      .meta({
        description:
          'Waiting for a decision; waiting for yours (someone else’s proposal, and you approve: PR D2); approved and not ended; ended from a session; rejected or withdrawn. Left out: all but those turned down or withdrawn.',
      }),
    cursor: Cursor.optional(),
    limit: PageLimit.optional(),
  })
  .strict();
export const ProposeEquivalenceBody = z
  .object({
    passed: z.array(Uuid).min(1).max(10),
    countsAs: z.array(Uuid).min(1).max(10),
    oneWay: z.boolean(),
    appliesFrom: Session,
    programmeIds: z.array(Uuid).max(200).optional().meta({ description: 'Only for these programmes. Left out or empty: every programme.' }),
    reason: Reason,
  })
  .strict();
export const ProposeEquivalenceEndBody = z.object({ endsFrom: Session.meta({ description: 'The first session it no longer applies in: 2027/2028.' }), reason: Reason }).strict();
export const ApproveEquivalenceBody = z
  .object({ body: z.string().trim().min(1).max(120).meta({ description: 'The academic body that decided, such as Senate.' }), decidedOn: Day, reference: z.string().trim().max(120).nullable().optional() })
  .strict();
export const RejectEquivalenceBody = z.object({ reason: Reason }).strict();

// ─── Operations

const id = (what: string): PathParam => ({
  schema: Uuid,
  description: `The ${what}’s id. A malformed id, an unknown one, or one you may not act on is 404.`,
  invalid: { status: 404, code: 'resource.not_found' },
});
const DATES = ['catalogue.effective_date_invalid', 'catalogue.effective_date_future', 'catalogue.effective_date_out_of_order'] as const;
const COURSE_FACTS = [
  'catalogue.course.code_invalid',
  'catalogue.course.units_invalid',
  'catalogue.course.semester_invalid',
  'catalogue.course.hours_invalid',
  'catalogue.course.hours_repeated',
  'catalogue.course.level_archived',
  'catalogue.course.tag_archived',
] as const;
const OWNER = ['catalogue.course.owner_root', 'catalogue.course.owner_inactive'] as const;
const NAMED = ['catalogue.unit_not_found', 'catalogue.level_not_found', 'catalogue.tag_not_found'] as const;
const COURSE_WRITE = { success: 200, response: CourseView, etag: true, ifMatch: true, tag: 'catalogue', params: { id: id('course') } } as const;
const EQUIVALENCE_WRITE = { success: 200, response: EquivalenceView, etag: true, ifMatch: true, tag: 'catalogue', params: { id: id('equivalence') } } as const;

export const CourseOps = defineOperations({
  listCourses: { operationId: 'listCourses', summary: 'Courses by code, a page at a time; every course in the institution', tag: 'catalogue', query: CoursesQuery, success: 200, response: CourseList },
  getCourse: {
    operationId: 'getCourse',
    summary: 'One course, today or as it was on a day',
    tag: 'catalogue',
    params: { id: id('course') },
    query: GetCourseQuery,
    success: 200,
    response: CourseView,
    etag: true,
    errors: { 404: ['catalogue.course.not_yet'], 422: ['catalogue.effective_date_invalid', 'catalogue.effective_date_future'] },
  },
  getCourseHistory: {
    operationId: 'getCourseHistory',
    summary: 'A course’s changes, newest first; who and why only for those who may change it',
    tag: 'catalogue',
    params: { id: id('course') },
    success: 200,
    response: CourseHistory,
  },
  createCourse: {
    operationId: 'createCourse',
    summary: 'Add a course (Idempotency-Key required; a replay answers with the same one)',
    tag: 'catalogue',
    body: CreateCourseBody,
    success: 201,
    response: CourseView,
    etag: true,
    errors: { 404: [...NAMED], 409: ['catalogue.course.code_taken', 'catalogue.key_reused'], 422: [...DATES, ...COURSE_FACTS, ...OWNER, 'catalogue.course.limit_reached'] },
  },
  updateCourse: {
    ...COURSE_WRITE,
    operationId: 'updateCourse',
    summary: 'Change a course’s facts or its owner, or correct a code no record depends on',
    body: UpdateCourseBody,
    errors: { 404: [...NAMED], 409: ['catalogue.course.code_taken', 'catalogue.course.code_locked'], 422: [...DATES, ...COURSE_FACTS, ...OWNER, 'catalogue.course.retired'] },
  },
  retireCourse: {
    ...COURSE_WRITE,
    operationId: 'retireCourse',
    summary: 'Retire a course: it stays readable and keeps its code',
    body: RetireCourseBody,
    errors: { 409: ['catalogue.course.already_retired'], 422: [...DATES] },
  },
  reactivateCourse: {
    ...COURSE_WRITE,
    operationId: 'reactivateCourse',
    summary: 'Bring a retired course back, under an active owner',
    body: ReactivateCourseBody,
    errors: { 404: ['catalogue.unit_not_found'], 409: ['catalogue.course.not_retired'], 422: [...DATES, ...OWNER] },
  },
  listEquivalences: {
    operationId: 'listEquivalences',
    summary: 'Course equivalences, newest first: approved ones for everyone, proposals where your permission covers a course',
    tag: 'catalogue',
    query: EquivalencesQuery,
    success: 200,
    response: EquivalenceList,
  },
  getEquivalence: { operationId: 'getEquivalence', summary: 'One equivalence', tag: 'catalogue', params: { id: id('equivalence') }, success: 200, response: EquivalenceView, etag: true },
  proposeEquivalence: {
    operationId: 'proposeEquivalence',
    summary: 'Propose an equivalence for someone else to decide (Idempotency-Key required; a replay answers with the same one)',
    tag: 'catalogue',
    body: ProposeEquivalenceBody,
    success: 201,
    response: EquivalenceView,
    etag: true,
    errors: {
      404: ['catalogue.course_not_found', 'catalogue.programme_not_found'],
      409: ['catalogue.equivalence.duplicate', 'catalogue.key_reused'],
      422: ['catalogue.session_invalid', 'catalogue.equivalence.several_to_several', 'catalogue.equivalence.course_repeated', 'catalogue.equivalence.programme_repeated'],
    },
  },
  withdrawEquivalence: {
    ...EQUIVALENCE_WRITE,
    operationId: 'withdrawEquivalence',
    summary: 'Take back your own proposal while it waits',
    errors: { 409: ['catalogue.equivalence.not_waiting'], 422: ['catalogue.equivalence.not_proposer'] },
  },
  proposeEquivalenceEnd: {
    ...EQUIVALENCE_WRITE,
    operationId: 'proposeEquivalenceEnd',
    summary: 'Propose ending an approved equivalence from a session, for someone else to decide',
    body: ProposeEquivalenceEndBody,
    errors: {
      409: ['catalogue.equivalence.not_approved', 'catalogue.equivalence.ended', 'catalogue.equivalence.end_waiting'],
      422: ['catalogue.session_invalid', 'catalogue.equivalence.end_before_start'],
    },
  },
  approveEquivalence: {
    ...EQUIVALENCE_WRITE,
    operationId: 'approveEquivalence',
    summary: 'Record the academic body’s approval of what waits: the equivalence, or its end. Never your own proposal',
    body: ApproveEquivalenceBody,
    errors: { 409: ['catalogue.equivalence.not_waiting'], 422: ['catalogue.equivalence.own_proposal', 'catalogue.equivalence.decided_invalid', 'catalogue.equivalence.decided_future'] },
  },
  rejectEquivalence: {
    ...EQUIVALENCE_WRITE,
    operationId: 'rejectEquivalence',
    summary: 'Turn down what waits, with a reason. Never your own proposal',
    body: RejectEquivalenceBody,
    errors: { 409: ['catalogue.equivalence.not_waiting'], 422: ['catalogue.equivalence.own_proposal'] },
  },
});
