// Spec 0044 (P2-S3): staff, appointments, direct grants, the staff catalogues and offices, and governance bodies. Bodies
// are strict; the rules (transitions, eligibility, scopes) are the use case's, answered as 422 with a stable code. What
// a response holds depends on the caller's permission (Q20): fields only a manager sees are left out for a viewer.
import { z } from 'zod';
import { defineOperations, type PathParam } from './operation.js';
import { Cursor, PageLimit, paged } from './pagination.js';

const Uuid = z.string().meta({ format: 'uuid' });
const Instant = z.string().meta({ format: 'date-time' });
// No `format: 'date'`: the response validator knows no such format; the pattern says it.
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).meta({ description: 'A calendar day, YYYY-MM-DD (Africa/Lagos).' });
const Reason = z.string().trim().min(1).max(500);
const NamePart = z.string().trim().min(1).max(80);
const Key = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);
const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));
/** E.164, as the account holds it. */
const Phone = z.string().regex(/^\+[1-9][0-9]{7,14}$/);
const Ref = z.object({ id: Uuid, name: z.string() }).strict();
const UnitRef = z.object({ id: Uuid, name: z.string(), code: z.string().nullable() }).strict();
const ServiceState = z.enum(['IN_SERVICE', 'AWAY', 'SEPARATED']);
const StatusClass = z.enum(['IN_SERVICE', 'AWAY', 'SUSPENDED', 'SEPARATED']);
const AccountState = z.enum(['PENDING_ACTIVATION', 'ACTIVE', 'LOCKED', 'DISABLED']);
const Bool = z.enum(['true', 'false']);

// ─── Staff

export const StaffQuery = z
  .object({
    q: z.string().trim().min(1).max(100).optional().meta({ description: 'Staff whose name or staff number contains this.' }),
    unitId: Uuid.optional().meta({ description: 'Staff currently in this unit or a unit under it.' }),
    categoryId: Uuid.optional(),
    rankId: Uuid.optional(),
    serviceState: ServiceState.optional().meta({ description: 'In service, away (a suspension shows as away) or separated.' }),
    statusId: Uuid.optional().meta({ description: 'The exact status. Only with staff.profile.manage (Q20).' }),
    invited: Bool.optional().meta({ description: 'Invited or not yet. Only with staff.profile.manage (Q20).' }),
    invitable: Bool.optional().meta({
      description: 'Waiting for a first invitation: an account not yet activated, with an email, never invited, not separated (the desk’s count). Only with staff.profile.manage (Q20).',
    }),
    cursor: Cursor.optional(),
    limit: PageLimit.optional(),
  })
  .strict();

export const CreateStaffBody = z
  .object({
    staffNumber: z.string().max(40),
    title: z.string().trim().min(1).max(30).nullable().optional(),
    surname: NamePart,
    firstName: NamePart,
    otherNames: z.string().trim().min(1).max(120).nullable().optional(),
    email: Email.nullable().optional(),
    phone: Phone.nullable().optional(),
    primaryUnitId: Uuid,
    categoryId: Uuid.nullable().optional(),
    cadreId: Uuid.nullable().optional(),
    rankId: Uuid.nullable().optional(),
    gradeId: Uuid.nullable().optional(),
    employmentTypeId: Uuid.nullable().optional(),
    statusId: Uuid.optional().meta({ description: 'The institution’s `active` status if left out.' }),
    effectiveOn: Day.optional().meta({ description: 'When the record starts. Today if left out.' }),
  })
  .strict();

export const UpdateStaffBody = z
  .object({
    title: z.string().trim().min(1).max(30).nullable().optional(),
    surname: NamePart.optional(),
    firstName: NamePart.optional(),
    otherNames: z.string().trim().min(1).max(120).nullable().optional(),
    phone: Phone.nullable().optional(),
    categoryId: Uuid.nullable().optional(),
    cadreId: Uuid.nullable().optional(),
    rankId: Uuid.nullable().optional(),
    gradeId: Uuid.nullable().optional(),
    employmentTypeId: Uuid.nullable().optional(),
    statusId: Uuid.optional(),
    staffNumber: z.string().max(40).optional().meta({ description: 'A correction (Q8): step-up and a reason.' }),
    effectiveOn: Day.optional().meta({ description: 'When the change takes effect: today or earlier. Today if left out.' }),
    reason: Reason.optional().meta({ description: 'Required for a status, a rank or a staff-number change (Q7).' }),
    correction: z.boolean().optional().meta({ description: 'The change corrects a mistaken record: needed to change a final status (Q5).' }),
  })
  .strict()
  .refine((b) => Object.keys(b).some((k) => !['effectiveOn', 'reason', 'correction'].includes(k)), { message: 'Change at least one thing.' });

export const AddStaffUnitBody = z
  .object({
    unitId: Uuid,
    primary: z.boolean().optional().meta({ description: 'Make it the primary unit (Q6). The old primary unit ends unless kept as a joint one.' }),
    keepOldAsJoint: z.boolean().optional(),
    startsOn: Day.optional(),
    reason: Reason.optional(),
  })
  .strict();
export const EndStaffUnitBody = z.object({ endsOn: Day.optional().meta({ description: 'The first day they are no longer in it. Today if left out.' }), reason: Reason }).strict();
export const StaffEmailBody = z.object({ email: Email.nullable(), reason: Reason.optional() }).strict();
export const BulkInviteBody = z
  .object({ staffIds: z.array(Uuid).min(1).max(500).optional(), unitId: Uuid.optional() })
  .strict()
  .refine((b) => (b.staffIds === undefined) !== (b.unitId === undefined), { message: 'Name the staff, or a unit, not both.' });
export const GrantRoleBody = z
  .object({
    roleId: Uuid,
    scope: z.enum(['INSTITUTION', 'ORG_UNIT']),
    unitId: Uuid.optional(),
    validFrom: Day.optional().meta({ description: 'Today if left out; may be in the future.' }),
    validTo: Day.nullable().optional().meta({ description: 'The last day, or open.' }),
    reason: Reason,
  })
  .strict();
export const ReasonBody = z.object({ reason: Reason }).strict();

const ManagerFields = {
  email: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  status: z.object({ id: Uuid, key: z.string(), name: z.string(), statusClass: StatusClass }).strict().optional(),
  employmentType: Ref.nullable().optional(),
  grade: Ref.nullable().optional(),
  account: z
    .object({ state: AccountState, activated: z.boolean(), invitedAt: Instant.nullable(), holds: z.array(z.object({ reason: z.string(), placedAt: Instant }).strict()), heldEmailChange: z.boolean() })
    .strict()
    .optional(),
};

export const StaffRow = z
  .object({
    id: Uuid,
    staffNumber: z.string(),
    title: z.string().nullable(),
    surname: z.string(),
    firstName: z.string(),
    otherNames: z.string().nullable(),
    primaryUnit: UnitRef.nullable(),
    category: Ref.nullable(),
    rank: Ref.nullable(),
    serviceState: ServiceState,
    ...ManagerFields,
  })
  .strict();
export const StaffList = paged(StaffRow);

/** Spec 0047 Q26: the programme a programme office is held on. */
const ProgrammeRef = z.object({ id: Uuid, code: z.string().nullable(), name: z.string() }).strict();
const OfficeHeld = z.object({ appointmentId: Uuid, office: Ref, unit: UnitRef.nullable(), programme: ProgrammeRef.nullable(), acting: z.boolean(), startsOn: Day, endsOn: Day.nullable() }).strict();
const MembershipHeld = z.object({ membershipId: Uuid, body: Ref, unit: UnitRef.nullable(), position: z.enum(['CHAIR', 'SECRETARY', 'MEMBER']), startsOn: Day, endsOn: Day.nullable() }).strict();

export const StaffView = z
  .object({
    id: Uuid,
    staffNumber: z.string(),
    title: z.string().nullable(),
    surname: z.string(),
    firstName: z.string(),
    otherNames: z.string().nullable(),
    units: z.array(z.object({ unit: UnitRef, primary: z.boolean(), startsOn: Day }).strict()),
    category: Ref.nullable(),
    cadre: Ref.nullable(),
    rank: Ref.nullable(),
    serviceState: ServiceState,
    offices: z.array(OfficeHeld),
    memberships: z.array(MembershipHeld),
    ...ManagerFields,
    version: z.number().int(),
    can: z.object({ manage: z.boolean(), appoint: z.boolean(), grant: z.boolean() }).strict(),
  })
  .strict();

export const StaffHistory = z
  .object({
    changes: z.array(
      z.object({ id: Uuid, field: z.string(), before: z.string().nullable(), after: z.string().nullable(), effectiveOn: Day, recordedAt: Instant, actorId: Uuid.nullable(), reason: z.string().nullable() }).strict(),
    ),
    units: z.array(
      z
        .object({
          id: Uuid,
          unit: UnitRef,
          primary: z.boolean(),
          startsOn: Day,
          recordedAt: Instant,
          reason: z.string().nullable(),
          endsOn: Day.nullable(),
          endedRecordedAt: Instant.nullable(),
          endReason: z.string().nullable(),
        })
        .strict(),
    ),
    holds: z.array(
      z.object({ id: Uuid, reason: z.string(), effectiveOn: Day.nullable(), placedAt: Instant, liftedAt: Instant.nullable(), liftReason: z.string().nullable() }).strict(),
    ),
    /** Q13: for a status change recorded after it took effect, the person's audited actions in between, for review. */
    integritySignals: z.array(
      z
        .object({
          effectiveOn: Day,
          recordedAt: Instant,
          actions: z.array(z.object({ action: z.string(), occurredAt: Instant, entityType: z.string(), entityId: z.string().nullable() }).strict()),
        })
        .strict(),
    ),
  })
  .strict();

export const EmailChangeResult = z.object({ applied: z.boolean(), heldChangeId: Uuid.nullable() }).strict();
export const EmailChangeRow = z
  .object({ id: Uuid, staff: z.object({ id: Uuid, staffNumber: z.string(), name: z.string() }).strict(), newEmail: z.string(), requestedBy: Uuid, requestedAt: Instant, mine: z.boolean() })
  .strict();
export const EmailChangeList = z.object({ data: z.array(EmailChangeRow) }).strict();
export const InviteResult = z
  .object({
    sent: z.number().int(),
    /** Not sent, by why: no email, invited in the last 24 hours, already activated, an email change held, or separated. */
    skipped: z.object({ noEmail: z.number().int(), recent: z.number().int(), activated: z.number().int(), held: z.number().int(), separated: z.number().int() }).strict(),
    /** Q9: those sent who bear authority (Q10). */
    bearingAuthority: z.number().int(),
  })
  .strict();

export const GrantRow = z
  .object({
    id: Uuid,
    role: z.object({ id: Uuid, key: z.string(), name: z.string() }).strict(),
    scope: z.enum(['INSTITUTION', 'ORG_UNIT', 'PROGRAMME', 'COHORT', 'COURSE_OFFERING', 'HOSTEL']),
    unit: UnitRef.nullable(),
    programme: ProgrammeRef.nullable(),
    validFrom: Instant,
    validTo: Instant.nullable(),
    source: z.enum(['DIRECT', 'APPOINTMENT']),
    appointmentId: Uuid.nullable(),
    reason: z.string().nullable(),
    revokedAt: Instant.nullable(),
    revokedEffectiveAt: Instant.nullable(),
    revokeReason: z.string().nullable(),
  })
  .strict();
export const GrantList = z.object({ data: z.array(GrantRow) }).strict();

/**
 * PR C: the roles staff may hold, for the grant form and an office's role. `directGrant` false: only through an office
 * (Dean, HOD; Q16). `grantsGrants`: it carries identity.role.assign, so no office may give it (Q15).
 */
export const StaffRoleOption = z
  .object({
    id: Uuid,
    key: z.string(),
    name: z.string(),
    grantableAt: z.array(z.enum(['INSTITUTION', 'ORG_UNIT', 'PROGRAMME', 'COHORT', 'COURSE_OFFERING', 'HOSTEL'])),
    directGrant: z.boolean(),
    grantsGrants: z.boolean(),
  })
  .strict();
export const StaffRoleList = z.object({ data: z.array(StaffRoleOption) }).strict();

/**
 * The Staff page's desk (PR C): what waits on the caller, as counts in their scope. Null where they can't act on it:
 * held email changes another person asked for and staff waiting for a first invitation need staff.profile.manage;
 * terms ending in the next 60 days need staff.appointment.manage.
 */
export const StaffDesk = z
  .object({ emailChanges: z.number().int().nullable(), termsEnding: z.number().int().nullable(), notInvited: z.number().int().nullable() })
  .strict();

// ─── Appointments

export const AppointmentsQuery = z
  .object({
    officeId: Uuid.optional(),
    unitId: Uuid.optional(),
    programmeId: Uuid.optional(),
    staffId: Uuid.optional(),
    current: Bool.optional().meta({ description: 'Only appointments running today (default true).' }),
    endingWithin: z.string().regex(/^[1-9][0-9]{0,2}$/).transform(Number).optional().meta({ description: 'Running, and ending within this many days.' }),
    since: Day.optional().meta({
      description: 'With current=false: only appointments in force on or after this day (not cancelled, and not ended or ending before it). Ended ones need staff.appointment.manage, as without it.',
    }),
    withinUnitId: Uuid.optional().meta({ description: 'Only appointments held at this unit or a unit under it.' }),
    openUnits: Bool.optional().meta({ description: 'Leave out appointments held at archived units (institution and programme offices stay).' }),
    cursor: Cursor.optional(),
    limit: PageLimit.optional(),
  })
  .strict();
export const MakeAppointmentBody = z
  .object({
    officeId: Uuid,
    staffId: Uuid,
    unitId: Uuid.nullable().optional(),
    programmeId: Uuid.nullable().optional().meta({ description: 'For an office held on a programme (spec 0047 Q26).' }),
    startsOn: Day,
    endsOn: Day.nullable().optional(),
    acting: z.boolean().optional(),
    coversAppointmentId: Uuid.nullable().optional(),
    reason: Reason,
  })
  .strict();
export const EndAppointmentBody = z
  .object({ lastDay: Day.optional(), now: z.literal(true).optional(), reason: Reason })
  .strict()
  .refine((b) => (b.lastDay === undefined) !== (b.now === undefined), { message: 'Give the last day, or end it now.' });
export const ExtendAppointmentBody = z.object({ endsOn: Day.nullable(), reason: Reason }).strict();

export const AppointmentRow = z
  .object({
    id: Uuid,
    office: z.object({ id: Uuid, key: z.string(), name: z.string() }).strict(),
    staff: z.object({ id: Uuid, staffNumber: z.string(), name: z.string() }).strict(),
    unit: UnitRef.nullable(),
    programme: ProgrammeRef.nullable(),
    startsOn: Day,
    endsOn: Day.nullable(),
    acting: z.boolean(),
    /** Manager only (Q21). */
    coversAppointmentId: Uuid.nullable().optional(),
    endedAt: Instant.nullable().optional(),
    cancelled: z.boolean().optional(),
    reason: z.string().optional(),
    version: z.number().int(),
  })
  .strict();
export const AppointmentList = paged(AppointmentRow);

/**
 * PR C: an office with no substantive holder today, at each active unit in scope of a type it's held at (an institution
 * office once, for those who see the institution). Single-holder offices only. An acting holder of the vacancy is shown.
 */
export const Vacancy = z
  .object({
    office: z.object({ id: Uuid, key: z.string(), name: z.string() }).strict(),
    unit: UnitRef.nullable(),
    acting: z.object({ appointmentId: Uuid, staff: z.object({ id: Uuid, staffNumber: z.string(), name: z.string() }).strict(), endsOn: Day.nullable() }).strict().nullable(),
  })
  .strict();
export const VacancyList = z.object({ data: z.array(Vacancy) }).strict();

// ─── Catalogues and offices

const CatalogueEntry = z.object({ id: Uuid, key: z.string(), name: z.string(), sortOrder: z.number().int(), status: z.enum(['ACTIVE', 'ARCHIVED']), version: z.number().int() }).strict();
export const StaffCatalogues = z
  .object({
    categories: z.array(CatalogueEntry),
    cadres: z.array(CatalogueEntry.extend({ categoryId: Uuid, ranks: z.array(CatalogueEntry.extend({ otherTitles: z.array(z.string()) }).strict()) }).strict()),
    grades: z.array(CatalogueEntry),
    employmentTypes: z.array(CatalogueEntry),
    employmentStatuses: z.array(CatalogueEntry.extend({ statusClass: StatusClass, isFinal: z.boolean() }).strict()),
    canManage: z.boolean(),
  })
  .strict();
export const CatalogueList = z.enum(['categories', 'cadres', 'ranks', 'grades', 'employment-types', 'employment-statuses']);
export const SaveCatalogueEntryBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    status: z.enum(['ACTIVE', 'ARCHIVED']),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
    /** A cadre's category, a rank's cadre (by key; fixed once made). */
    parentKey: Key.optional(),
    otherTitles: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
    statusClass: StatusClass.optional(),
    isFinal: z.boolean().optional(),
  })
  .strict();
export const CatalogueEntryView = CatalogueEntry.extend({
  parentId: Uuid.nullable(),
  otherTitles: z.array(z.string()).nullable(),
  statusClass: StatusClass.nullable(),
  isFinal: z.boolean().nullable(),
}).strict();

export const OfficeRow = z
  .object({
    id: Uuid,
    key: z.string(),
    name: z.string(),
    scope: z.enum(['INSTITUTION', 'UNIT']),
    /** Spec 0047 Q26: held on a programme, not in a unit. Fixed. */
    onProgramme: z.boolean(),
    singleHolder: z.boolean(),
    role: z.object({ id: Uuid, key: z.string(), name: z.string() }).strict().nullable(),
    unitTypes: z.array(z.string()),
    sortOrder: z.number().int(),
    status: z.enum(['ACTIVE', 'ARCHIVED']),
    version: z.number().int(),
  })
  .strict();
export const OfficeList = z.object({ data: z.array(OfficeRow), canManage: z.boolean() }).strict();
export const SaveOfficeBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    scope: z.enum(['INSTITUTION', 'UNIT']),
    singleHolder: z.boolean(),
    unitTypes: z.array(Key).max(50),
    /** Q15: setting or changing it also needs identity.role.assign. Null: no role. */
    roleKey: z.string().regex(/^[A-Z][A-Z0-9_]{1,59}$/).nullable(),
    status: z.enum(['ACTIVE', 'ARCHIVED']),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
    reason: Reason.optional().meta({ description: 'Required when the role changes.' }),
  })
  .strict();
export const SaveOfficeResult = OfficeRow.extend({ holdersAffected: z.number().int() }).strict();

// ─── Governance bodies

export const GovernanceBodyRow = z
  .object({
    id: Uuid,
    key: z.string(),
    name: z.string(),
    kind: z.enum(['ACADEMIC', 'ADMINISTRATIVE', 'ASSEMBLY']),
    function: z.string().nullable(),
    scope: z.enum(['INSTITUTION', 'UNIT']),
    status: z.enum(['ACTIVE', 'ARCHIVED']),
    version: z.number().int(),
  })
  .strict();
export const GovernanceBodyList = z.object({ data: z.array(GovernanceBodyRow), canManage: z.boolean() }).strict();
export const GovernanceMemberRow = z
  .object({
    id: Uuid,
    staff: z.object({ id: Uuid, staffNumber: z.string(), name: z.string() }).strict(),
    unit: UnitRef.nullable(),
    position: z.enum(['CHAIR', 'SECRETARY', 'MEMBER']),
    exOfficio: z.boolean(),
    startsOn: Day,
    endsOn: Day.nullable(),
  })
  .strict();
export const GovernanceBodyView = GovernanceBodyRow.extend({ members: z.array(GovernanceMemberRow) }).strict();
export const CreateGovernanceBodyBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(['ACADEMIC', 'ADMINISTRATIVE', 'ASSEMBLY']),
    function: z.enum(['governing_body', 'academic_governing_body', 'executive_management', 'unit_academic_board']).nullable().optional(),
    scope: z.enum(['INSTITUTION', 'UNIT']),
  })
  .strict();
export const UpdateGovernanceBodyBody = z
  .object({ name: z.string().trim().min(1).max(80).optional(), status: z.enum(['ACTIVE', 'ARCHIVED']).optional() })
  .strict()
  .refine((b) => b.name !== undefined || b.status !== undefined, { message: 'Change at least one thing.' });
export const AddMemberBody = z
  .object({
    staffId: Uuid,
    unitId: Uuid.nullable().optional(),
    position: z.enum(['CHAIR', 'SECRETARY', 'MEMBER']),
    exOfficio: z.boolean().optional(),
    startsOn: Day,
    endsOn: Day.nullable().optional(),
    reason: Reason.optional(),
  })
  .strict();
export const EndMemberBody = z.object({ lastDay: Day.optional(), reason: Reason }).strict();

// ─── Operations

const id = (what: string): PathParam => ({
  schema: Uuid,
  description: `The ${what}’s id. A malformed id, an unknown one, or one outside your scope is 404.`,
  invalid: { status: 404, code: 'resource.not_found' },
});
const keyParam: PathParam = { schema: Key, description: 'The entry’s key (lower-case `snake_case`).', invalid: { status: 404, code: 'resource.not_found' } };
const listParam: PathParam = { schema: CatalogueList, description: 'Which catalogue.', invalid: { status: 404, code: 'resource.not_found' } };

const DATES = ['staff.effective_date_invalid', 'staff.effective_date_future'] as const;
const APPOINTMENT = [
  'staff.appointment.self',
  'staff.appointment.office_archived',
  'staff.appointment.separated',
  'staff.appointment.date_invalid',
  'staff.appointment.ends_before_start',
  'staff.appointment.too_far',
  'staff.appointment.unit_required',
  'staff.appointment.programme_required',
  'staff.appointment.programme_not_unit',
  'staff.appointment.programme_closed',
  'staff.appointment.no_programme',
  'staff.appointment.unit_inactive',
  'staff.appointment.unit_type',
  'staff.appointment.no_unit',
  'staff.appointment.office_held',
  'staff.appointment.cover_unknown',
  'staff.appointment.cover_outside',
  'staff.appointment.cover_not_away',
  'staff.appointment.cover_taken',
  'staff.appointment.not_vacant',
  'staff.appointment.acting_held',
] as const;
const GRANTS = [
  'staff.grant.self',
  'staff.grant.not_staff_role',
  'staff.grant.office_only',
  'staff.grant.scope',
  'staff.grant.unit_required',
  'staff.grant.root',
  'staff.grant.not_their_unit',
  'staff.grant.unit_kind',
  'staff.grant.no_unit',
  'staff.grant.dates',
] as const;

export const StaffOps = defineOperations({
  listStaff: { operationId: 'listStaff', summary: 'Staff in your scope (Q20’s fields for your permission)', tag: 'staff', query: StaffQuery, success: 200, response: StaffList },
  createStaff: {
    operationId: 'createStaff',
    summary: 'Add a staff member and their account (Idempotency-Key; nothing is emailed)',
    tag: 'staff',
    body: CreateStaffBody,
    success: 201,
    response: StaffView,
    etag: true,
    errors: {
      404: ['staff.unit_not_found', 'staff.catalogue_not_found'],
      409: ['staff.number_taken', 'staff.email_taken', 'staff.key_reused'],
      422: ['staff.number_invalid', 'staff.unit_inactive', 'staff.rank_cadre', 'staff.cadre_category', 'staff.catalogue_archived', ...DATES],
    },
  },
  getStaff: { operationId: 'getStaff', summary: 'One staff member, with their ETag', tag: 'staff', params: { id: id('staff member') }, success: 200, response: StaffView, etag: true },
  updateStaff: {
    operationId: 'updateStaff',
    summary: 'Change a staff member’s record from a date (If-Match; a reason for a status, rank or number change)',
    tag: 'staff',
    params: { id: id('staff member') },
    body: UpdateStaffBody,
    success: 200,
    response: StaffView,
    etag: true,
    ifMatch: true,
    errors: {
      404: ['staff.catalogue_not_found'],
      409: ['staff.number_taken'],
      422: [
        ...DATES,
        'staff.reason_required',
        'staff.number_invalid',
        'staff.number_same',
        'staff.rank_cadre',
        'staff.cadre_category',
        'staff.catalogue_archived',
        'staff.status.final',
        'staff.status.reemploy_in_service',
      ],
      428: ['auth.step_up_required'],
    },
  },
  getStaffHistory: { operationId: 'getStaffHistory', summary: 'A staff member’s history: fields, units, holds, and integrity signals', tag: 'staff', params: { id: id('staff member') }, success: 200, response: StaffHistory },
  addStaffUnit: {
    operationId: 'addStaffUnit',
    summary: 'Add a unit (joint) or change the primary one, from a date',
    tag: 'staff',
    params: { id: id('staff member') },
    body: AddStaffUnitBody,
    success: 200,
    response: StaffView,
    etag: true,
    errors: { 404: ['staff.unit_not_found'], 422: [...DATES, 'staff.unit_inactive', 'staff.unit_already', 'staff.unit_root'] },
  },
  endStaffUnit: {
    operationId: 'endStaffUnit',
    summary: 'End a joint unit (never the primary one: change it instead); grants on it end with it',
    tag: 'staff',
    params: { id: id('staff member'), unitId: id('unit') },
    body: EndStaffUnitBody,
    success: 200,
    response: StaffView,
    etag: true,
    errors: { 422: [...DATES, 'staff.unit_primary', 'staff.unit_not_current', 'staff.unit_before_start'] },
  },
  changeStaffEmail: {
    operationId: 'changeStaffEmail',
    summary: 'Change a staff account’s email: applied, or held for a second person (Q10)',
    tag: 'staff',
    params: { id: id('staff member') },
    body: StaffEmailBody,
    success: 200,
    response: EmailChangeResult,
    errors: { 409: ['staff.email_taken', 'staff.email_change_held'], 422: ['staff.email_same', 'staff.email_active_account'], 428: ['auth.step_up_required'] },
  },
  getStaffDesk: { operationId: 'getStaffDesk', summary: 'What waits on you: counts in your scope, null where you can’t act', tag: 'staff', success: 200, response: StaffDesk },
  listStaffEmailChanges: { operationId: 'listStaffEmailChanges', summary: 'Email changes held for a second person (Q10)', tag: 'staff', success: 200, response: EmailChangeList },
  approveStaffEmailChange: {
    operationId: 'approveStaffEmailChange',
    summary: 'Approve another person’s held email change (step-up)',
    tag: 'staff',
    params: { id: id('change') },
    success: 200,
    response: EmailChangeResult,
    errors: { 409: ['staff.email_taken', 'staff.email_change_decided'], 422: ['staff.email_change_own'] },
  },
  rejectStaffEmailChange: {
    operationId: 'rejectStaffEmailChange',
    summary: 'Reject a held email change',
    tag: 'staff',
    params: { id: id('change') },
    success: 200,
    response: EmailChangeResult,
    errors: { 409: ['staff.email_change_decided'] },
  },
  inviteStaff: {
    operationId: 'inviteStaff',
    summary: 'Email a staff member their invitation (step-up; one per account in 24 hours)',
    tag: 'staff',
    params: { id: id('staff member') },
    success: 200,
    response: InviteResult,
  },
  inviteStaffBulk: { operationId: 'inviteStaffBulk', summary: 'Invite selected staff, or every pending one with an email in a unit (step-up)', tag: 'staff', body: BulkInviteBody, success: 200, response: InviteResult, errors: { 404: ['staff.unit_not_found'] } },
  listStaffRoleOptions: { operationId: 'listStaffRoleOptions', summary: 'The roles staff may hold, with where each may be granted', tag: 'staff', success: 200, response: StaffRoleList },
  listStaffRoles: { operationId: 'listStaffRoles', summary: 'A staff member’s grants, each with its source', tag: 'staff', params: { id: id('staff member') }, success: 200, response: GrantList },
  grantStaffRole: {
    operationId: 'grantStaffRole',
    summary: 'Grant a role directly (step-up; never Dean or HOD, which come with an office)',
    tag: 'staff',
    params: { id: id('staff member') },
    body: GrantRoleBody,
    success: 201,
    response: GrantRow,
    errors: { 404: ['staff.role_not_found', 'staff.unit_not_found'], 422: [...GRANTS, 'staff.separated'] },
  },
  revokeStaffRole: {
    operationId: 'revokeStaffRole',
    summary: 'Revoke a direct grant now (step-up); a grant from an appointment changes only through it',
    tag: 'staff',
    params: { id: id('staff member'), grantId: id('grant') },
    body: ReasonBody,
    success: 200,
    response: GrantRow,
    errors: { 409: ['staff.grant.revoked'], 422: ['staff.grant.from_appointment', 'staff.grant.self'] },
  },
  listAppointments: { operationId: 'listAppointments', summary: 'Appointments in scope (covers, ended ones and reasons need staff.appointment.manage)', tag: 'staff', query: AppointmentsQuery, success: 200, response: AppointmentList },
  makeAppointment: {
    operationId: 'makeAppointment',
    summary: 'Appoint a staff member to an office (Idempotency-Key, step-up, a reason)',
    tag: 'staff',
    body: MakeAppointmentBody,
    success: 201,
    response: AppointmentRow,
    errors: { 404: ['staff.office_not_found', 'staff.unit_not_found', 'staff.programme_not_found', 'staff.not_found'], 409: ['staff.key_reused'], 422: [...APPOINTMENT] },
  },
  endAppointment: {
    operationId: 'endAppointment',
    summary: 'End an appointment early, on a day or now (step-up, a reason)',
    tag: 'staff',
    params: { id: id('appointment') },
    body: EndAppointmentBody,
    success: 200,
    response: AppointmentRow,
    errors: { 422: ['staff.appointment.self', 'staff.appointment.ended', 'staff.appointment.not_earlier', 'staff.appointment.date_invalid', 'staff.appointment.before_start'] },
  },
  extendAppointment: {
    operationId: 'extendAppointment',
    summary: 'Extend an appointment (step-up, a reason)',
    tag: 'staff',
    params: { id: id('appointment') },
    body: ExtendAppointmentBody,
    success: 200,
    response: AppointmentRow,
    errors: { 422: ['staff.appointment.self', 'staff.appointment.ended', 'staff.appointment.not_later', 'staff.appointment.date_invalid', ...APPOINTMENT] },
  },
  cancelAppointment: {
    operationId: 'cancelAppointment',
    summary: 'Cancel an appointment made by mistake (step-up, a reason): its grants are revoked from now',
    tag: 'staff',
    params: { id: id('appointment') },
    body: ReasonBody,
    success: 200,
    response: AppointmentRow,
    errors: { 422: ['staff.appointment.self', 'staff.appointment.cancelled'] },
  },
  getStaffCatalogues: { operationId: 'getStaffCatalogues', summary: 'The staff catalogues', tag: 'staff', success: 200, response: StaffCatalogues },
  saveStaffCatalogueEntry: {
    operationId: 'saveStaffCatalogueEntry',
    summary: 'Create (If-Match "v0") or edit one catalogue entry',
    tag: 'staff',
    params: { list: listParam, key: keyParam },
    body: SaveCatalogueEntryBody,
    success: 200,
    response: CatalogueEntryView,
    etag: true,
    ifMatch: true,
    errors: { 404: ['staff.catalogue_parent_not_found'], 422: ['staff.catalogue.parent_fixed', 'staff.catalogue.parent_required', 'staff.catalogue.class_used', 'staff.catalogue.class_required', 'staff.catalogue.name_taken'] },
  },
  listVacancies: { operationId: 'listVacancies', summary: 'Single-holder offices with no substantive holder today, in your scope', tag: 'staff', success: 200, response: VacancyList },
  listOffices: { operationId: 'listOffices', summary: 'The institution’s offices', tag: 'staff', success: 200, response: OfficeList },
  saveOffice: {
    operationId: 'saveOffice',
    summary: 'Create (If-Match "v0") or edit one office; its role needs identity.role.assign too (Q15)',
    tag: 'staff',
    params: { key: keyParam },
    body: SaveOfficeBody,
    success: 200,
    response: SaveOfficeResult,
    etag: true,
    ifMatch: true,
    errors: {
      404: ['staff.role_not_found'],
      403: ['staff.office.role_needs_grant'],
      422: ['staff.office.scope_fixed', 'staff.office.unknown_unit_type', 'staff.office.role_grants_grants', 'staff.office.role_scope', 'staff.grant.not_staff_role', 'staff.office.reason_required', 'staff.office.held'],
    },
  },
  listGovernanceBodies: { operationId: 'listGovernanceBodies', summary: 'The institution’s governance bodies', tag: 'staff', success: 200, response: GovernanceBodyList },
  getGovernanceBody: { operationId: 'getGovernanceBody', summary: 'One body, with its current members in your scope', tag: 'staff', params: { id: id('body') }, success: 200, response: GovernanceBodyView, etag: true },
  createGovernanceBody: { operationId: 'createGovernanceBody', summary: 'Add a governance body (Idempotency-Key)', tag: 'staff', body: CreateGovernanceBodyBody, success: 201, response: GovernanceBodyView, etag: true, errors: { 409: ['staff.key_reused', 'staff.body.name_taken'] } },
  updateGovernanceBody: {
    operationId: 'updateGovernanceBody',
    summary: 'Rename or archive a body (If-Match)',
    tag: 'staff',
    params: { id: id('body') },
    body: UpdateGovernanceBodyBody,
    success: 200,
    response: GovernanceBodyView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['staff.body.name_taken'] },
  },
  addGovernanceMember: {
    operationId: 'addGovernanceMember',
    summary: 'Add a member to a body (Idempotency-Key)',
    tag: 'staff',
    params: { id: id('body') },
    body: AddMemberBody,
    success: 201,
    response: GovernanceMemberRow,
    errors: { 404: ['staff.not_found', 'staff.unit_not_found'], 409: ['staff.key_reused'], 422: ['staff.body.archived', 'staff.body.unit_required', 'staff.body.no_unit', 'staff.separated', 'staff.member.dates', 'staff.member.already'] },
  },
  endGovernanceMember: {
    operationId: 'endGovernanceMember',
    summary: 'End a membership (a reason)',
    tag: 'staff',
    params: { id: id('body'), memberId: id('membership') },
    body: EndMemberBody,
    success: 200,
    response: GovernanceMemberRow,
    errors: { 422: ['staff.member.ended', 'staff.member.dates'] },
  },
});
