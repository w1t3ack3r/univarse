/**
 * Spec 0051 Q6 to Q8: what a training sandbox takes from its institution, by table and column. The copy writes exactly
 * this, and `sandbox-catalogue.int.spec.ts` holds it against the database: a new table or column fails there until
 * someone decides which it is. Anything not plainly configuration is left out, free text above all: a person's name
 * hides in a note.
 */

/** How one column of a copied row is filled. */
export type ColumnRule =
  /** As it is. */
  | 'same'
  /** As it is: an array or a JSON value. */
  | 'same-json'
  /** The row's own new id, worked out from the one it's copied from. */
  | 'new-id'
  /** The sandbox's. */
  | 'sandbox'
  /** An id, pointed at the sandbox's own copy of that row. */
  | { readonly points: string }
  /** Worked out by the copy, as said. */
  | { readonly made: string }
  /** Left empty or at its default, and why. */
  | { readonly left: LeftOut };

export type LeftOut =
  | 'free text'
  | 'when it happened'
  | 'who did it'
  /** A request's key, a lease, a counter: meaningless in a copy. */
  | 'plumbing'
  /** When a real record started to depend on it. The sandbox's own records lock it again. */
  | 'its own history';

export interface CopiedTable {
  readonly table: string;
  readonly columns: Readonly<Record<string, ColumnRule>>;
  /** Which rows, when not all: a fixed condition on the table's own columns. */
  readonly only?: string;
  /** Columns read to decide how the row is made, never written as they are. */
  readonly reads?: readonly string[];
}

const points = (table: string): ColumnRule => ({ points: table });
const made = (how: string): ColumnRule => ({ made: how });
const FREE: ColumnRule = { left: 'free text' };
const WHEN: ColumnRule = { left: 'when it happened' };
const WHO: ColumnRule = { left: 'who did it' };
const PLUMBING: ColumnRule = { left: 'plumbing' };
const HISTORY: ColumnRule = { left: 'its own history' };

const ROW = { id: 'new-id', tenant_id: 'sandbox' } as const;
/** When the copy was written; its version starts again. */
const STAMPS = { created_at: WHEN, updated_at: made('now'), version: PLUMBING } as const;
/** A list entry: a key, a name, its place and whether it's in use. */
const LIST = { ...ROW, key: 'same', name: 'same', sort_order: 'same', status: 'same', ...STAMPS } as const;

/** The `copy` step, parents first: each is written after everything it points at. */
export const COPIED_TABLES: readonly CopiedTable[] = [
  // The structure and its rules (spec 0042).
  { table: 'org_unit_type', columns: { ...LIST, kind: 'same' } },
  { table: 'org_unit_type_rule', columns: { ...ROW, parent_type_id: points('org_unit_type'), child_type_id: points('org_unit_type') } },
  {
    table: 'org_unit',
    // The institution itself is the sandbox's own root, seeded with its name: pointed at, never copied.
    only: 'parent_id IS NOT NULL',
    columns: {
      ...ROW,
      code: 'same',
      name: 'same',
      parent_id: points('org_unit'),
      path: made('its parent’s path and its own id'),
      type_id: points('org_unit_type'),
      state: 'same',
      description: FREE,
      code_locked_at: HISTORY,
      creation_key: PLUMBING,
      ...STAMPS,
    },
  },
  // The staff lists, offices and bodies (spec 0044).
  { table: 'staff_category', columns: LIST },
  { table: 'staff_cadre', columns: { ...LIST, category_id: points('staff_category') } },
  {
    table: 'staff_rank',
    columns: { ...ROW, cadre_id: points('staff_cadre'), key: 'same', name: 'same', other_titles: 'same-json', position: 'same', status: 'same', ...STAMPS },
  },
  { table: 'staff_grade', columns: LIST },
  { table: 'employment_type', columns: LIST },
  { table: 'employment_status', columns: { ...LIST, status_class: 'same', is_final: 'same' } },
  {
    table: 'role',
    // The system's roles are seeded in every institution, the sandbox too: pointed at by their key.
    only: 'NOT is_system',
    columns: { ...ROW, key: 'same', name: 'same', description: FREE, is_system: 'same', permissions: 'same-json', direct_grant: 'same', grantable_at: 'same-json', grantable_unit_kinds: 'same-json', ...STAMPS },
  },
  { table: 'office', columns: { ...LIST, scope: 'same', on_programme: 'same', single_holder: 'same', role_id: points('role') } },
  { table: 'office_unit_type', columns: { ...ROW, office_id: points('office'), unit_type_id: points('org_unit_type') } },
  { table: 'governance_body', columns: { ...LIST, kind: 'same', function: 'same', scope: 'same', creation_key: PLUMBING } },
  // The approval chain (spec 0048), after the offices and bodies its stages name by their keys.
  { table: 'approval_chain', columns: { ...ROW, key: 'same', updated_at: made('now'), version: PLUMBING } },
  { table: 'approval_stage', columns: { ...ROW, chain_id: points('approval_chain'), position: 'same', holder_kind: 'same', holder_key: 'same', enabled: 'same' } },
  // The programme and course lists, then programmes and courses (spec 0047).
  {
    table: 'qualification',
    columns: { ...ROW, key: 'same', abbreviation: 'same', name: 'same', family: 'same', award: 'same', regulators: 'same-json', offered: 'same', sort_order: 'same', ...STAMPS },
  },
  { table: 'qualification_level', columns: { ...ROW, qualification_id: points('qualification'), position: 'same', label: 'same' } },
  { table: 'entry_mode', columns: { ...LIST, families: 'same-json' } },
  { table: 'course_level', columns: LIST },
  { table: 'course_tag', columns: LIST },
  { table: 'teaching_subject', columns: { ...LIST, code: 'same', unit_id: points('org_unit') } },
  {
    table: 'programme',
    columns: {
      ...ROW,
      code: 'same',
      name: 'same',
      description: FREE,
      qualification_id: points('qualification'),
      study_mode: 'same',
      owner_id: points('org_unit'),
      normal_semesters: 'same',
      min_semesters: 'same',
      max_semesters: 'same',
      graduation_units: 'same',
      first_session: 'same',
      status: 'same',
      code_locked_at: HISTORY,
      creation_key: PLUMBING,
      ...STAMPS,
    },
  },
  { table: 'programme_entry_route', columns: { ...ROW, programme_id: points('programme'), entry_mode_id: points('entry_mode'), entry_level: 'same', duration_semesters: 'same' } },
  {
    table: 'programme_option',
    columns: {
      ...ROW,
      programme_id: points('programme'),
      name: 'same',
      code: 'same',
      first_subject_id: points('teaching_subject'),
      second_subject_id: points('teaching_subject'),
      double_major: 'same',
      sort_order: 'same',
      status: 'same',
      created_at: WHEN,
      updated_at: made('now'),
    },
  },
  { table: 'programme_participant', columns: { ...ROW, programme_id: points('programme'), unit_id: points('org_unit') } },
  { table: 'programme_progression', columns: { ...ROW, from_programme_id: points('programme'), to_programme_id: points('programme'), conditions: FREE } },
  {
    table: 'course',
    columns: {
      ...ROW,
      code: 'same',
      title: 'same',
      description: FREE,
      credit_units: 'same',
      level_id: points('course_level'),
      usual_semester: 'same',
      owner_id: points('org_unit'),
      status: 'same',
      code_locked_at: HISTORY,
      creation_key: PLUMBING,
      ...STAMPS,
    },
  },
  { table: 'course_tag_link', columns: { ...ROW, course_id: points('course'), tag_id: points('course_tag') } },
  { table: 'course_contact_hours', columns: { ...ROW, course_id: points('course'), component: 'same', hours: 'same', per: 'same' } },
  // The calendar's types (spec 0049): a window type names its period type by key.
  { table: 'calendar_period_type', columns: LIST },
  { table: 'calendar_window_type', columns: { ...LIST, needs_period: 'same' } },
  // Settings (spec 0007): a key the registry has, its value checked again, and none that's sensitive.
  { table: 'setting', only: `scope_key = 'INSTITUTION'`, columns: { ...ROW, key: 'same', scope_key: 'same', value: 'same-json', updated_by: WHO, created_at: WHEN, updated_at: made('now'), version: PLUMBING } },
];

/**
 * The `records` step: read the same way, then written by the steps the database insists on (Q10): a draft, its review
 * and its publication; a proposal and its decision; a session scheduled, then active.
 */
export const RECORD_TABLES: readonly CopiedTable[] = [
  {
    table: 'course_equivalence',
    only: `status = 'APPROVED'`,
    columns: { ...ROW, status: made('proposed, then approved'), one_way: 'same', applies_from: 'same', ends_from: 'same', creation_key: PLUMBING, ...STAMPS },
  },
  { table: 'course_equivalence_course', columns: { ...ROW, equivalence_id: points('course_equivalence'), course_id: points('course'), side: 'same' } },
  { table: 'course_equivalence_programme', columns: { ...ROW, equivalence_id: points('course_equivalence'), programme_id: points('programme') } },
  {
    table: 'curriculum_version',
    only: `status = 'PUBLISHED'`,
    columns: {
      ...ROW,
      programme_id: points('programme'),
      label: 'same',
      cohort: 'same',
      edition: FREE,
      notes: FREE,
      copied_from_id: HISTORY,
      status: made('through its review'),
      submitted_at: made('now'),
      published_at: made('now'),
      created_by_id: made('a made-up member of staff'),
      creation_key: PLUMBING,
      ...STAMPS,
    },
  },
  {
    table: 'curriculum_group',
    columns: {
      ...ROW,
      version_id: points('curriculum_version'),
      key: 'same',
      name: 'same',
      level: 'same',
      semester: 'same',
      period_type: 'same',
      min_courses: 'same',
      max_courses: 'same',
      min_units: 'same',
      max_units: 'same',
      option_ids: points('programme_option'),
      sort_order: 'same',
    },
  },
  {
    table: 'curriculum_entry',
    columns: {
      ...ROW,
      version_id: points('curriculum_version'),
      course_id: points('course'),
      level: 'same',
      semester: 'same',
      period_type: 'same',
      kind: 'same',
      group_key: 'same',
      option_ids: points('programme_option'),
      sort_order: 'same',
      published_code: made('the sandbox’s course, as publishing does'),
      published_title: made('the sandbox’s course, as publishing does'),
      published_units: made('the sandbox’s course, as publishing does'),
    },
  },
  { table: 'curriculum_rule', columns: { ...ROW, version_id: points('curriculum_version'), course_id: points('course'), kind: 'same', condition: points('course') } },
  {
    table: 'curriculum_requirement',
    columns: {
      ...ROW,
      version_id: points('curriculum_version'),
      kind: 'same',
      level: 'same',
      semester: 'same',
      period_type: 'same',
      duration_amount: 'same',
      duration_per: 'same',
      course_id: points('course'),
      conditions: FREE,
      sort_order: 'same',
    },
  },
  {
    table: 'academic_session',
    only: `status IN ('DRAFT', 'SCHEDULED', 'ACTIVE')`,
    reads: ['status'],
    columns: {
      ...ROW,
      name: 'same',
      start_day: 'same',
      end_day: 'same',
      status: made('moved to the same one, a step at a time'),
      scheduled_at: made('now'),
      activated_at: made('now'),
      activated_by_id: made('a made-up member of staff'),
      completed_at: HISTORY,
      archived_at: HISTORY,
      created_by_id: made('a made-up member of staff'),
      creation_key: PLUMBING,
      ...STAMPS,
    },
  },
  {
    table: 'academic_period',
    reads: ['status'],
    columns: {
      ...ROW,
      session_id: points('academic_session'),
      type_key: 'same',
      number: 'same',
      name: 'same',
      start_day: 'same',
      end_day: 'same',
      status: made('moved to the same one, a step at a time'),
      started_at: made('now'),
      ...STAMPS,
    },
  },
  {
    table: 'calendar_window',
    columns: {
      ...ROW,
      session_id: points('academic_session'),
      period_id: points('academic_period'),
      type_key: 'same',
      opens_at: 'same',
      closes_at: 'same',
      created_by_id: made('a made-up member of staff'),
      creation_key: PLUMBING,
      ...STAMPS,
    },
  },
];

/** Tables the sandbox has its own rows in, none of them read from the institution: what makes them. */
export const MADE_TABLES: Readonly<Record<string, string>> = {
  org_unit_code: 'each copied unit’s code, reserved for it',
  org_unit_change: 'each copied unit’s first entry',
  programme_code: 'each copied programme’s code, reserved for it',
  programme_change: 'each copied programme’s first entry',
  course_change: 'each copied course’s first entry',
  institution_profile: 'the institution type’s profile, as provisioning records it',
  user_account: 'the made-up staff; later, the real people who practise',
  staff_profile: 'the made-up staff',
  staff_number: 'the made-up staff',
  staff_unit: 'the made-up staff',
  staff_change: 'the made-up staff',
  appointment: 'the made-up staff, one in each office',
  appointment_change: 'the made-up staff, one in each office',
  role_assignment: 'what each office gives its holder',
  governance_membership: 'the made-up staff, on each committee',
  curriculum_submission: 'the copy’s own review',
  curriculum_decision: 'the copy’s own review',
  course_equivalence_decision: 'the copy’s own decision',
  audit_event: 'what was done in the sandbox',
};

/** Tables never read, and why (Q7). */
export const LEFT_TABLES: Readonly<Record<string, string>> = {
  account_hold: 'people',
  accreditation_record: 'real regulators’ decisions',
  calendar_window_change: 'history',
  calendar_window_override: 'exceptions made for somebody, with their reasons',
  contact_change: 'people',
  curriculum_document: 'files',
  curriculum_regulator_decision: 'real regulators’ decisions',
  data_export: 'plumbing',
  file_object: 'files',
  import_job: 'imports',
  import_mapping: 'imports',
  import_row: 'imports',
  integration_connection: 'payment connections',
  integration_secret: 'payment connections',
  letterhead_version: 'the letterhead',
  messaging_identity: 'the sender ID and reply address',
  mfa_challenge: 'people',
  mfa_factor: 'people',
  notice_dismissal: 'people',
  one_time_token: 'people',
  outbox_event: 'emails',
  recovery_code: 'people',
  rollover_operation: 'history',
  rollover_run: 'history',
  sequence: 'plumbing',
  session: 'people',
  staff_email_change: 'people',
};
