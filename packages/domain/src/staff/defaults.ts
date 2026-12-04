// Spec 0044 (P2-S3): the staff defaults every institution starts from, by STABLE KEY, never by a display title (the
// owner's third review: two offices may share a title, "Provost", never a key). The projection (packages/db) and the
// migration's SQL apply these; the institution edits its copy afterwards. Nothing here branches on the tenant or its type.

/** Q5: what a status does. The class is what code reads; the status's name is the institution's. */
export type StatusClass = 'IN_SERVICE' | 'AWAY' | 'SUSPENDED' | 'SEPARATED';

/** Q5: the class of each status in spec 0041's appendix, by key. A status the institution adds chooses its class. */
export const STATUS_CLASS_BY_KEY: Readonly<Record<string, StatusClass>> = Object.freeze({
  active: 'IN_SERVICE',
  on_probation: 'IN_SERVICE',
  confirmed: 'IN_SERVICE',
  on_leave: 'AWAY',
  on_study_leave: 'AWAY',
  on_sabbatical: 'AWAY',
  on_secondment: 'AWAY',
  on_maternity_paternity_leave: 'AWAY',
  on_medical_leave: 'AWAY',
  // Pre-retirement leave: the person is still in service, away (the owner checks this against the pilot).
  on_retirement: 'AWAY',
  on_suspension: 'SUSPENDED',
  retired: 'SEPARATED',
  resigned: 'SEPARATED',
  terminated: 'SEPARATED',
  deceased: 'SEPARATED',
});

/** Q5: a final status changes only as a correction of a mistaken record. */
export const FINAL_STATUS_KEYS: ReadonlySet<string> = new Set(['deceased']);

/** A status the profile doesn't know (an institution's own, added before S3) is treated as in service. */
export const statusClassFor = (key: string): StatusClass => STATUS_CLASS_BY_KEY[key] ?? 'IN_SERVICE';

/** Q11, Q15: each office's defaults, by key. Programme offices aren't projected until S4 (Q1). */
export interface OfficeDefaults {
  readonly singleHolder: boolean;
  /** Unit type keys it may be held in; empty for an institution office. */
  readonly unitTypes: readonly string[];
  /** The role it grants, by key, or null. */
  readonly role: string | null;
}

export const OFFICE_DEFAULTS: Readonly<Record<string, OfficeDefaults>> = Object.freeze({
  // Q15: the Vice-Chancellor, the Rector, and a college of education's Provost are all `institution_head`.
  institution_head: { singleHolder: true, unitTypes: [], role: 'MANAGEMENT_VIEWER' },
  deputy_institution_head: { singleHolder: false, unitTypes: [], role: 'MANAGEMENT_VIEWER' },
  registrar: { singleHolder: true, unitTypes: [], role: 'REGISTRAR' },
  bursar: { singleHolder: true, unitTypes: [], role: 'BURSAR' },
  librarian: { singleHolder: true, unitTypes: [], role: 'LIBRARIAN' },
  // The head of a college within a university: a unit office, with Deans' authority.
  college_provost: { singleHolder: true, unitTypes: ['college'], role: 'DEAN' },
  dean: { singleHolder: true, unitTypes: ['faculty', 'school'], role: 'DEAN' },
  deputy_dean: { singleHolder: false, unitTypes: ['faculty', 'school'], role: 'DEAN' },
  department_head: { singleHolder: true, unitTypes: ['department', 'academic_unit'], role: 'HOD' },
  deputy_department_head: { singleHolder: false, unitTypes: ['department', 'academic_unit'], role: 'HOD' },
  examination_officer: { singleHolder: false, unitTypes: ['department', 'academic_unit'], role: null },
  director: { singleHolder: true, unitTypes: ['directorate', 'administrative_department', 'institute', 'centre'], role: null },
  siwes_coordinator: { singleHolder: false, unitTypes: ['department', 'faculty', 'school'], role: null },
  teaching_practice_coordinator: { singleHolder: false, unitTypes: ['department', 'faculty', 'school'], role: null },
});

/** An office the profile names but these defaults don't: many holders, any unit type, no role. */
export const officeDefaultsFor = (key: string): OfficeDefaults => OFFICE_DEFAULTS[key] ?? { singleHolder: false, unitTypes: [], role: null };

/** Q14: the scopes a role may be granted at. `PROGRAMME` and the rest join as data when their slices come. */
export type GrantScope = 'INSTITUTION' | 'ORG_UNIT' | 'PROGRAMME' | 'COHORT' | 'COURSE_OFFERING' | 'HOSTEL';
/** A unit type's kind, as the tree has it (spec 0042 Q1). */
export type UnitKindKey = 'ACADEMIC' | 'ADMINISTRATIVE' | 'RESEARCH';

export interface RoleGrantDefaults {
  readonly grantableAt: readonly GrantScope[];
  /** Q16: false when the role comes only through an appointment. */
  readonly directGrant: boolean;
  /** Q16: the unit kinds it may be granted on; empty means any. */
  readonly unitKinds: readonly UnitKindKey[];
}

const institutionOnly: RoleGrantDefaults = { grantableAt: ['INSTITUTION'], directGrant: true, unitKinds: [] };
const either: RoleGrantDefaults = { grantableAt: ['INSTITUTION', 'ORG_UNIT'], directGrant: true, unitKinds: [] };

/** Q14, Q16: the system roles' grant rules, by key. */
export const ROLE_GRANT_DEFAULTS: Readonly<Record<string, RoleGrantDefaults>> = Object.freeze({
  INSTITUTION_ADMIN: institutionOnly,
  REGISTRAR: institutionOnly,
  BURSAR: institutionOnly,
  LIBRARIAN: institutionOnly,
  MANAGEMENT_VIEWER: institutionOnly,
  ADMISSIONS_OFFICER: institutionOnly,
  BURSARY_OFFICER: institutionOnly,
  EXAMS_RECORDS_OFFICER: institutionOnly,
  HELPDESK_AGENT: institutionOnly,
  DEAN: { grantableAt: ['ORG_UNIT'], directGrant: false, unitKinds: [] },
  HOD: { grantableAt: ['ORG_UNIT'], directGrant: false, unitKinds: [] },
  LECTURER: { grantableAt: ['ORG_UNIT'], directGrant: true, unitKinds: ['ACADEMIC', 'RESEARCH'] },
  LEVEL_ADVISER: { grantableAt: ['ORG_UNIT'], directGrant: true, unitKinds: ['ACADEMIC', 'RESEARCH'] },
  STUDENT_AFFAIRS_OFFICER: either,
  HOSTEL_OFFICER: either,
  CLEARANCE_OFFICER: either,
  // Their own phases grant them, at the institution; the staff routes never do (Q14).
  STUDENT: institutionOnly,
  APPLICANT: institutionOnly,
});

/** Roles the staff routes never grant (Q14): their own phases do. */
export const NOT_STAFF_ROLES: ReadonlySet<string> = new Set(['STUDENT', 'APPLICANT']);

/** A role the defaults don't know (an institution's own, later): at the institution only, directly. */
export const roleGrantDefaultsFor = (key: string): RoleGrantDefaults => ROLE_GRANT_DEFAULTS[key] ?? institutionOnly;
