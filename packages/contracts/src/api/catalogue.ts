// Spec 0047 (P2-S4): the catalogue: the institution's academic lists, programmes and accreditation. Bodies are strict;
// rules (codes, durations, families, dates) are the use case's, answered as 422 with a stable code.
import { z } from 'zod';
import { defineOperations, type PathParam } from './operation.js';
import { Cursor, Page, paged, PageLimit } from './pagination.js';

const Uuid = z.string().meta({ format: 'uuid' });
const Instant = z.string().meta({ format: 'date-time' });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).meta({ description: 'A calendar day, YYYY-MM-DD.' });
const Key = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);
const Bool = z.enum(['true', 'false']);
const Reason = z.string().trim().min(1).max(500);
const ListStatus = z.enum(['ACTIVE', 'ARCHIVED']);
const SortOrder = z.number().int().min(0).max(10_000);
const StudyMode = z.enum(['FULL_TIME', 'PART_TIME', 'SANDWICH', 'DISTANCE']);
const ProgrammeStatus = z.enum(['PLANNED', 'ACTIVE', 'PHASING_OUT', 'CLOSED']);
/** A qualification's family and award, and a regulator: the profiles' keys (`QUALIFICATION_FAMILIES`, spec 0041). */
const Family = z.enum(['bachelor', 'postgraduate_diploma', 'master', 'doctorate', 'diploma', 'certificate', 'nd', 'hnd', 'nid', 'professional_diploma', 'nce', 'pgde', 'nsq']);
const Award = z.enum(['degree', 'diploma', 'certificate']);
const Regulator = z.enum(['nuc', 'nbte', 'ncce']);
const Decision = z.enum(['APPROVED_TO_RUN', 'FULL', 'INTERIM', 'DENIED', 'WITHDRAWN']);
const Standing = z.enum(['NONE_RECORDED', 'NOT_YET_IN_FORCE', 'APPROVED_TO_RUN', 'FULL', 'INTERIM', 'EXPIRED', 'DENIED', 'WITHDRAWN']);

const UnitRef = z.object({ id: Uuid, name: z.string(), code: z.string().nullable() }).strict();
const Ref = z.object({ id: Uuid, key: z.string(), name: z.string() }).strict();
const PersonRef = z.object({ id: Uuid, displayName: z.string() }).strict();
const ProgrammeRef = z.object({ id: Uuid, code: z.string().nullable(), name: z.string() }).strict();

// ─── The lists (Q3, Q4, Q12, Q16)

const Entry = { id: Uuid, key: z.string(), name: z.string(), sortOrder: z.number().int(), version: z.number().int() };

export const QualificationRow = z
  .object({
    ...Entry,
    abbreviation: z.string(),
    family: Family,
    award: Award,
    /** In order; a programme uses the first of them, one per year. */
    levels: z.array(z.string()),
    regulators: z.array(Regulator),
    /** The institution's configuration. Never a claim that anything is approved or accredited. */
    offered: z.boolean(),
    /** Programmes that use it, closed ones included: its family and award are fixed once there is one. */
    programmes: z.number().int(),
  })
  .strict();
export const EntryModeRow = z.object({ ...Entry, families: z.array(Family), status: ListStatus }).strict();
export const AcademicListEntry = z.object({ ...Entry, status: ListStatus }).strict();
export const TeachingSubjectRow = z.object({ ...Entry, code: z.string().nullable(), unit: UnitRef, status: ListStatus }).strict();

export const CatalogueSettings = z
  .object({
    qualifications: z.array(QualificationRow),
    entryModes: z.array(EntryModeRow),
    courseLevels: z.array(AcademicListEntry),
    courseTags: z.array(AcademicListEntry),
    teachingSubjects: z.array(TeachingSubjectRow),
    families: z.array(z.object({ key: Family, name: z.string() }).strict()),
    regulators: z.array(z.object({ key: Regulator, name: z.string() }).strict()),
    canManage: z.boolean(),
  })
  .strict();

export const SaveQualificationBody = z
  .object({
    abbreviation: z.string().trim().min(1).max(20),
    name: z.string().trim().min(1).max(120),
    family: Family,
    award: Award,
    levels: z.array(z.string().trim().min(1).max(40)).min(1).max(12),
    regulators: z.array(Regulator).min(1).max(3),
    offered: z.boolean(),
    sortOrder: SortOrder.optional(),
    reason: Reason.optional().meta({ description: 'Required to turn a qualification on. It isn’t a claim of approval.' }),
  })
  .strict();
export const SaveEntryModeBody = z.object({ name: z.string().trim().min(1).max(80), families: z.array(Family).min(1).max(13), status: ListStatus, sortOrder: SortOrder.optional() }).strict();
export const SaveAcademicListEntryBody = z.object({ name: z.string().trim().min(1).max(80), status: ListStatus, sortOrder: SortOrder.optional() }).strict();
export const SaveTeachingSubjectBody = z
  .object({ name: z.string().trim().min(1).max(80), code: z.string().max(40).nullable().optional(), unitId: Uuid, status: ListStatus, sortOrder: SortOrder.optional() })
  .strict();

// ─── Programmes (Q5 to Q13)

/** PR D1: what a programme may need attention for. D2's equivalences are on the desk, not here. */
export const ProgrammeAttention = z.enum(['ACCREDITATION_ENDING', 'ACCREDITATION_NONE']);
/**
 * The Programmes page's desk (PR D1): what waits on the caller, as counts in their scope. Null where they can't act on
 * it: both need catalogue.accreditation.manage. D2 adds equivalences waiting for the caller's decision, additively.
 */
export const CatalogueDesk = z
  .object({
    accreditationEnding: z.number().int().nullable(),
    accreditationNone: z.number().int().nullable(),
    /** PR D2: equivalences, or their ends, waiting for the caller's decision (`GET /equivalences?show=TO_DECIDE`); null to anyone who can't approve. */
    equivalencesToDecide: z.number().int().nullable(),
  })
  .strict();

export const ProgrammesQuery = z
  .object({
    q: z.string().trim().min(1).max(100).optional().meta({ description: 'Programmes whose name or code contains this.' }),
    qualificationId: Uuid.optional(),
    unitId: Uuid.optional().meta({ description: 'Owned by this unit or one under it.' }),
    studyMode: StudyMode.optional(),
    status: ProgrammeStatus.optional().meta({ description: 'Left out: every programme that isn’t closed.' }),
    attention: ProgrammeAttention.optional().meta({
      description:
        'Only programmes needing attention, among those whose accreditation you may see (PR D1): ACCREDITATION_ENDING, active or phasing out with a regulator’s accreditation ending within 180 days or ended; ACCREDITATION_NONE, active with a regulator that has nothing recorded. Only where the qualification has a regulator.',
    }),
    cursor: Cursor.optional(),
    limit: PageLimit.optional(),
  })
  .strict();

const QualificationRef = z.object({ id: Uuid, key: z.string(), abbreviation: z.string(), name: z.string(), family: Family }).strict();
/** One regulator's standing, worked out for today in Africa/Lagos (Q14). */
export const AccreditationStanding = z.object({ regulator: Regulator, name: z.string(), standing: Standing, validTo: Day.nullable(), recordId: Uuid.nullable() }).strict();

export const ProgrammeRow = z
  .object({
    id: Uuid,
    code: z.string().nullable(),
    name: z.string(),
    qualification: QualificationRef,
    studyMode: StudyMode,
    owner: UnitRef,
    normalSemesters: z.number().int(),
    status: ProgrammeStatus,
    /** Null where you can’t see its accreditation (Q24). */
    accreditation: z.array(AccreditationStanding).nullable(),
  })
  .strict();
export const ProgrammeList = paged(ProgrammeRow);

const ProgrammeOptionView = z
  .object({
    id: Uuid,
    /** An option’s name, or a combination’s: "Mathematics/Physics", "Mathematics (Double Major)". */
    label: z.string(),
    name: z.string().nullable(),
    code: z.string().nullable(),
    firstSubject: Ref.nullable(),
    secondSubject: Ref.nullable(),
    doubleMajor: z.boolean(),
    status: ListStatus,
  })
  .strict();

const Facts = {
  code: z.string().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  qualification: QualificationRef,
  studyMode: StudyMode,
  owner: UnitRef,
  participants: z.array(UnitRef),
  normalSemesters: z.number().int(),
  minSemesters: z.number().int(),
  maxSemesters: z.number().int(),
  /** The first of the qualification’s labels, one per year or part of a year. */
  levels: z.array(z.string()),
  graduationUnits: z.number().int().nullable(),
  firstSession: z.string().nullable(),
  status: ProgrammeStatus,
  entryRoutes: z.array(z.object({ entryMode: Ref, entryLevel: z.number().int(), entryLevelLabel: z.string().nullable(), durationSemesters: z.number().int() }).strict()),
  options: z.array(ProgrammeOptionView),
  leadsTo: z.array(z.object({ programme: ProgrammeRef, conditions: z.string().nullable() }).strict()),
};

export const ProgrammeView = z
  .object({
    id: Uuid,
    ...Facts,
    /** The day it’s read as at; null for today. */
    asAt: Day.nullable(),
    /** Programmes that lead here, today. */
    ledFrom: z.array(ProgrammeRef),
    codeLocked: z.boolean(),
    /** From the award and the owner’s code, when it has none and that one is free. */
    suggestedCode: z.string().nullable(),
    accreditation: z.array(AccreditationStanding).nullable(),
    createdOn: Day,
    lastChangedOn: Day,
    version: z.number().int(),
    /** The statuses it may move to. */
    moves: z.array(ProgrammeStatus),
    /** What the caller may do here (each action is still decided when it’s asked for). */
    can: z.object({ manage: z.boolean(), accredit: z.boolean() }).strict(),
  })
  .strict();

export const ProgrammeChangeKind = z.enum([
  'CREATED',
  'RENAMED',
  'DESCRIBED',
  'AWARD_CORRECTED',
  'DURATIONS_CHANGED',
  'GRADUATION_UNITS_CHANGED',
  'FIRST_SESSION_CHANGED',
  'CODE_CORRECTED',
  'CODE_CHANGED',
  'OWNER_CHANGED',
  'PARTICIPANTS_CHANGED',
  'ENTRY_ROUTES_CHANGED',
  'OPTIONS_CHANGED',
  'PROGRESSIONS_CHANGED',
  'ACTIVATED',
  'PHASED_OUT',
  'CLOSED',
  'REOPENED',
]);
export const ProgrammeHistory = z
  .object({
    data: z.array(
      z
        .object({
          id: Uuid,
          kinds: z.array(ProgrammeChangeKind),
          effectiveFrom: Day,
          recordedAt: Instant,
          /** The programme after the change. */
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

export const GetProgrammeQuery = z.object({ asAt: Day.optional().meta({ description: 'The programme as it was on this day (Q11).' }) }).strict();

const Dated = { effectiveFrom: Day.optional().meta({ description: 'Today in Africa/Lagos if left out; never in the future.' }) };
const ProgrammeName = z.string().trim().min(1).max(160);
const ProgrammeDescription = z.string().trim().max(2000);
/** As typed: trimmed and upper-cased by the use case; empty means "no code yet". */
const CodeInput = z.string().max(40);
const Semesters = z.number().int().min(1).max(60).meta({ description: 'Whole semesters.' });
const GraduationUnits = z.number().int().min(1).max(999);
const Session = z.string().max(20).meta({ description: 'Two years in a row: 2025/2026.' });

export const CreateProgrammeBody = z
  .object({
    name: ProgrammeName,
    qualificationId: Uuid,
    studyMode: StudyMode,
    ownerId: Uuid,
    code: CodeInput.nullable().optional(),
    description: ProgrammeDescription.nullable().optional(),
    normalSemesters: Semesters,
    minSemesters: Semesters.optional().meta({ description: 'The normal duration if left out.' }),
    maxSemesters: Semesters.optional().meta({ description: '1.5 times the normal duration, rounded up, if left out.' }),
    graduationUnits: GraduationUnits.nullable().optional(),
    firstSession: Session.nullable().optional(),
    ...Dated,
  })
  .strict();

export const UpdateProgrammeBody = z
  .object({
    name: ProgrammeName.optional(),
    description: ProgrammeDescription.nullable().optional(),
    code: CodeInput.nullable().optional(),
    qualificationId: Uuid.optional(),
    studyMode: StudyMode.optional(),
    normalSemesters: Semesters.optional(),
    minSemesters: Semesters.optional(),
    maxSemesters: Semesters.optional(),
    graduationUnits: GraduationUnits.nullable().optional(),
    firstSession: Session.nullable().optional(),
    ...Dated,
    reason: Reason.optional(),
  })
  .strict()
  .refine((b) => Object.entries(b).some(([k, v]) => k !== 'effectiveFrom' && k !== 'reason' && v !== undefined), { message: 'Change at least one thing.' });

export const ChangeProgrammeOwnerBody = z.object({ ownerId: Uuid, ...Dated, reason: Reason }).strict();
export const ChangeProgrammeStatusBody = z.object({ status: ProgrammeStatus, ...Dated, reason: Reason }).strict();
export const ChangeProgrammeCodeBody = z.object({ code: CodeInput, ...Dated, reason: Reason }).strict();
export const SetProgrammeParticipantsBody = z.object({ unitIds: z.array(Uuid).max(30), ...Dated, reason: Reason.optional() }).strict();
export const SetProgrammeEntryRoutesBody = z
  .object({
    routes: z.array(z.object({ entryModeId: Uuid, entryLevel: z.number().int().min(1).max(12), durationSemesters: Semesters.optional().meta({ description: 'What’s left from the entry level if left out.' }) }).strict()).max(30),
    ...Dated,
    reason: Reason.optional(),
  })
  .strict();
export const SetProgrammeOptionsBody = z
  .object({
    options: z
      .array(
        z
          .object({
            id: Uuid.optional().meta({ description: 'One it already has. Left out: a new one.' }),
            name: z.string().trim().min(1).max(120).nullable().optional(),
            code: z.string().trim().max(12).nullable().optional(),
            firstSubjectId: Uuid.nullable().optional(),
            secondSubjectId: Uuid.nullable().optional(),
            doubleMajor: z.boolean().optional(),
            status: ListStatus.optional(),
          })
          .strict(),
      )
      .max(200)
      .meta({ description: 'In order. One the programme has that isn’t listed is archived, never deleted.' }),
    ...Dated,
    reason: Reason.optional(),
  })
  .strict();
export const SetProgrammeProgressionsBody = z
  .object({ leadsTo: z.array(z.object({ programmeId: Uuid, conditions: z.string().trim().max(2000).nullable().optional() }).strict()).max(30), ...Dated, reason: Reason.optional() })
  .strict();

// ─── Accreditation (Q14)

export const AccreditationRow = z
  .object({
    id: Uuid,
    /** Null: the institution’s own. */
    programme: ProgrammeRef.nullable(),
    regulator: Regulator,
    decision: Decision,
    decidedOn: Day,
    reference: z.string().nullable(),
    validFrom: Day.nullable(),
    validTo: Day.nullable(),
    reviewOn: Day.nullable(),
    conditions: z.string().nullable(),
    recordedAt: Instant,
    voidedAt: Instant.nullable(),
    /** Who and why: only for those who may record one there (Q24). */
    recordedBy: PersonRef.nullable(),
    voidedBy: PersonRef.nullable(),
    voidReason: z.string().nullable(),
  })
  .strict();
export const AccreditationQuery = z
  .object({
    programmeId: Uuid.optional(),
    institution: Bool.optional().meta({ description: 'Only the institution’s own records.' }),
    includeVoided: Bool.optional().meta({ description: 'Voided records too. Left out by default.' }),
    cursor: Cursor.optional(),
    limit: PageLimit.optional(),
  })
  .strict();
export const AccreditationList = z
  .object({
    data: z.array(AccreditationRow),
    page: Page,
    /** The institution’s own standing with each regulator; null without an institution-wide grant. */
    institution: z.array(AccreditationStanding).nullable(),
  })
  .strict();
export const ProgrammeAccreditation = z.object({ today: Day, standings: z.array(AccreditationStanding), data: z.array(AccreditationRow), canManage: z.boolean() }).strict();
export const RecordAccreditationBody = z
  .object({
    programmeId: Uuid.nullable().meta({ description: 'Null for the institution itself.' }),
    regulator: Regulator,
    decision: Decision,
    decidedOn: Day,
    reference: z.string().trim().max(120).nullable().optional(),
    validFrom: Day.nullable().optional(),
    validTo: Day.nullable().optional(),
    reviewOn: Day.nullable().optional(),
    conditions: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();
export const VoidAccreditationBody = z.object({ reason: Reason }).strict();

// ─── Operations

const id = (what: string): PathParam => ({
  schema: Uuid,
  description: `The ${what}’s id. A malformed id, an unknown one, or one you may not act on is 404.`,
  invalid: { status: 404, code: 'resource.not_found' },
});
const keyParam: PathParam = { schema: Key, description: 'The entry’s key (lower-case `snake_case`).', invalid: { status: 404, code: 'resource.not_found' } };

const DATES = ['catalogue.effective_date_invalid', 'catalogue.effective_date_future', 'catalogue.effective_date_out_of_order'] as const;
const DURATIONS = ['catalogue.programme.duration_invalid', 'catalogue.programme.duration_order', 'catalogue.programme.too_few_levels'] as const;
const ROUTES = [
  'catalogue.programme.needs_route',
  'catalogue.programme.entry_mode_unknown',
  'catalogue.programme.entry_mode_archived',
  'catalogue.programme.entry_mode_family',
  'catalogue.programme.entry_level_invalid',
  'catalogue.programme.route_duration_invalid',
  'catalogue.programme.route_repeated',
] as const;
const CLOSED = 'catalogue.programme.closed';
const SETTINGS_WRITE = { success: 200, etag: true, ifMatch: true, tag: 'catalogue', params: { key: keyParam } } as const;
const PROGRAMME_WRITE = { success: 200, response: ProgrammeView, etag: true, ifMatch: true, tag: 'catalogue', params: { id: id('programme') } } as const;

export const CatalogueOps = defineOperations({
  getCatalogueSettings: {
    operationId: 'getCatalogueSettings',
    summary: 'The institution’s academic lists: qualifications, entry modes, course levels, course tags and teaching subjects',
    tag: 'catalogue',
    success: 200,
    response: CatalogueSettings,
  },
  saveQualification: {
    ...SETTINGS_WRITE,
    operationId: 'saveQualification',
    summary: 'Create (If-Match "v0") or edit one qualification; turning it on needs a reason',
    body: SaveQualificationBody,
    response: QualificationRow,
    errors: {
      422: [
        'catalogue.settings.name_taken',
        'catalogue.settings.reason_required',
        'catalogue.settings.family_fixed',
        'catalogue.settings.level_repeated',
        'catalogue.settings.level_used',
        'catalogue.settings.regulator_used',
      ],
    },
  },
  saveEntryMode: {
    ...SETTINGS_WRITE,
    operationId: 'saveEntryMode',
    summary: 'Create (If-Match "v0") or edit one entry mode',
    body: SaveEntryModeBody,
    response: EntryModeRow,
    errors: {
      422: ['catalogue.settings.name_taken', 'catalogue.settings.families_required', 'catalogue.settings.hnd_admission_fixed', 'catalogue.settings.direct_entry_hnd', 'catalogue.settings.family_used'],
    },
  },
  saveCourseLevel: {
    ...SETTINGS_WRITE,
    operationId: 'saveCourseLevel',
    summary: 'Create (If-Match "v0") or edit one course level',
    body: SaveAcademicListEntryBody,
    response: AcademicListEntry,
    errors: { 422: ['catalogue.settings.name_taken'] },
  },
  saveCourseTag: {
    ...SETTINGS_WRITE,
    operationId: 'saveCourseTag',
    summary: 'Create (If-Match "v0") or edit one course tag',
    body: SaveAcademicListEntryBody,
    response: AcademicListEntry,
    errors: { 422: ['catalogue.settings.name_taken'] },
  },
  saveTeachingSubject: {
    ...SETTINGS_WRITE,
    operationId: 'saveTeachingSubject',
    summary: 'Create (If-Match "v0") or edit one teaching subject, with the unit that teaches it',
    body: SaveTeachingSubjectBody,
    response: TeachingSubjectRow,
    errors: {
      404: ['catalogue.unit_not_found'],
      422: ['catalogue.settings.name_taken', 'catalogue.settings.code_taken', 'catalogue.settings.code_invalid', 'catalogue.settings.subject_unit'],
    },
  },
  getCatalogueDesk: {
    operationId: 'getCatalogueDesk',
    summary: 'What waits on you in the catalogue: counts in your scope, null where you can’t act',
    tag: 'catalogue',
    success: 200,
    response: CatalogueDesk,
  },
  listProgrammes: {
    operationId: 'listProgrammes',
    summary: 'Programmes by name, closed ones left out; not limited by your scope',
    tag: 'catalogue',
    query: ProgrammesQuery,
    success: 200,
    response: ProgrammeList,
  },
  getProgramme: {
    operationId: 'getProgramme',
    summary: 'One programme, with its ETag; or as it was on a day',
    tag: 'catalogue',
    params: { id: id('programme') },
    query: GetProgrammeQuery,
    success: 200,
    response: ProgrammeView,
    etag: true,
    errors: { 404: ['catalogue.programme.not_yet'], 422: ['catalogue.effective_date_invalid', 'catalogue.effective_date_future'] },
  },
  getProgrammeHistory: {
    operationId: 'getProgrammeHistory',
    summary: 'A programme’s changes, newest first; who and why only for those who may change it',
    tag: 'catalogue',
    params: { id: id('programme') },
    success: 200,
    response: ProgrammeHistory,
  },
  createProgramme: {
    operationId: 'createProgramme',
    summary: 'Set up a programme, as planned (Idempotency-Key required; a replay answers with the same one)',
    tag: 'catalogue',
    body: CreateProgrammeBody,
    success: 201,
    response: ProgrammeView,
    etag: true,
    errors: {
      404: ['catalogue.unit_not_found', 'catalogue.qualification_not_found'],
      409: ['catalogue.programme.code_taken', 'catalogue.programme.duplicate', 'catalogue.key_reused'],
      422: [...DATES, ...DURATIONS, 'catalogue.programme.owner_kind', 'catalogue.programme.owner_inactive', 'catalogue.programme.code_invalid', 'catalogue.session_invalid', 'catalogue.programme.limit_reached'],
    },
  },
  updateProgramme: {
    ...PROGRAMME_WRITE,
    operationId: 'updateProgramme',
    summary: 'Rename or describe a programme, change its durations, units or first session, or correct an unlocked code; its award and study mode until it has been active',
    body: UpdateProgrammeBody,
    errors: {
      404: ['catalogue.qualification_not_found'],
      409: ['catalogue.programme.code_taken', 'catalogue.programme.code_locked', 'catalogue.programme.duplicate'],
      422: [
        ...DATES,
        ...DURATIONS,
        ...ROUTES,
        CLOSED,
        'catalogue.programme.award_fixed',
        'catalogue.programme.award_parts',
        'catalogue.programme.code_invalid',
        'catalogue.programme.code_required',
        'catalogue.session_invalid',
      ],
    },
  },
  changeProgrammeOwner: {
    ...PROGRAMME_WRITE,
    operationId: 'changeProgrammeOwner',
    summary: 'Give a programme a new owner (both units, step-up, a reason): another unit’s head has authority over it from then',
    body: ChangeProgrammeOwnerBody,
    errors: { 404: ['catalogue.unit_not_found'], 422: [...DATES, CLOSED, 'catalogue.programme.owner_kind', 'catalogue.programme.owner_inactive', 'catalogue.programme.same_owner'] },
  },
  changeProgrammeStatus: {
    ...PROGRAMME_WRITE,
    operationId: 'changeProgrammeStatus',
    summary: 'Activate, phase out, close or plan again (step-up, a reason); closing ends its appointments',
    body: ChangeProgrammeStatusBody,
    errors: { 409: ['catalogue.programme.duplicate'], 422: [...DATES, 'catalogue.programme.same_status', 'catalogue.programme.status_move', 'catalogue.programme.not_ready'] },
  },
  changeProgrammeCode: {
    ...PROGRAMME_WRITE,
    operationId: 'changeProgrammeCode',
    summary: 'Give a programme with a locked code a new one (step-up, a reason); the old one stays reserved',
    body: ChangeProgrammeCodeBody,
    errors: {
      409: ['catalogue.programme.code_taken', 'catalogue.programme.code_not_locked'],
      422: [...DATES, CLOSED, 'catalogue.programme.code_invalid', 'catalogue.programme.code_required', 'catalogue.programme.same_code'],
    },
  },
  setProgrammeParticipants: {
    ...PROGRAMME_WRITE,
    operationId: 'setProgrammeParticipants',
    summary: 'Set the units that take part in a programme; it gives them no authority over it',
    body: SetProgrammeParticipantsBody,
    errors: {
      404: ['catalogue.unit_not_found'],
      422: [...DATES, CLOSED, 'catalogue.programme.participant_is_owner', 'catalogue.programme.participant_kind', 'catalogue.programme.participant_inactive'],
    },
  },
  setProgrammeEntryRoutes: {
    ...PROGRAMME_WRITE,
    operationId: 'setProgrammeEntryRoutes',
    summary: 'Set how students enter a programme: each mode, its level, and the normal duration from there',
    body: SetProgrammeEntryRoutesBody,
    errors: { 422: [...DATES, ...ROUTES, CLOSED] },
  },
  setProgrammeOptions: {
    ...PROGRAMME_WRITE,
    operationId: 'setProgrammeOptions',
    summary: 'Set a programme’s options, or an NCE programme’s subject combinations',
    body: SetProgrammeOptionsBody,
    errors: {
      404: ['catalogue.option_not_found', 'catalogue.subject_not_found'],
      422: [
        ...DATES,
        CLOSED,
        'catalogue.programme.option_not_combination',
        'catalogue.programme.option_name_required',
        'catalogue.programme.option_code_invalid',
        'catalogue.programme.option_repeated',
        'catalogue.programme.combination_required',
        'catalogue.programme.combination_shape',
        'catalogue.programme.combination_same',
        'catalogue.programme.combination_fixed',
        'catalogue.programme.subject_archived',
      ],
    },
  },
  setProgrammeProgressions: {
    ...PROGRAMME_WRITE,
    operationId: 'setProgrammeProgressions',
    summary: 'Set the HND programmes an ND programme may lead to; a link admits no one',
    body: SetProgrammeProgressionsBody,
    errors: { 404: ['catalogue.programme_not_found'], 422: [...DATES, CLOSED, 'catalogue.programme.progression_family', 'catalogue.programme.progression_closed', 'catalogue.programme.progression_repeated'] },
  },
  listAccreditation: {
    operationId: 'listAccreditation',
    summary: 'Accreditation records in your scope, newest first; the institution’s own need an institution-wide grant',
    tag: 'catalogue',
    query: AccreditationQuery,
    success: 200,
    response: AccreditationList,
  },
  getProgrammeAccreditation: {
    operationId: 'getProgrammeAccreditation',
    summary: 'A programme’s accreditation records, voided ones included, and its standing today with each regulator',
    tag: 'catalogue',
    params: { id: id('programme') },
    success: 200,
    response: ProgrammeAccreditation,
  },
  recordAccreditation: {
    operationId: 'recordAccreditation',
    summary: 'Record what a regulator decided (Idempotency-Key, step-up); a record is never edited',
    tag: 'catalogue',
    body: RecordAccreditationBody,
    success: 201,
    response: AccreditationRow,
    errors: {
      404: ['resource.not_found', 'catalogue.programme_not_found'],
      409: ['catalogue.key_reused'],
      422: [
        'catalogue.accreditation.regulator',
        'catalogue.accreditation.date_invalid',
        'catalogue.accreditation.decided_future',
        'catalogue.accreditation.no_end',
        'catalogue.accreditation.dates_order',
        'catalogue.accreditation.review_order',
      ],
    },
  },
  voidAccreditation: {
    operationId: 'voidAccreditation',
    summary: 'Void a record entered by mistake (step-up, a reason), once',
    tag: 'catalogue',
    params: { id: id('record') },
    body: VoidAccreditationBody,
    success: 200,
    response: AccreditationRow,
    errors: { 409: ['catalogue.accreditation.voided'] },
  },
});
