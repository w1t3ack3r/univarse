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
  // Still in service, away; the person's appointments go on. Retired is SEPARATED (the owner, 2026-12-06).
  pre_retirement_leave: 'AWAY',
  // The same status under `@2`'s ambiguous name, which institutions provisioned before `@3` keep.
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

/** Q11, Q15: each office's defaults, by key. A programme office's are below. */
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
  // D1 (the owner, 2026-12-06): a deputy assists, and acts for the head only as an acting cover, whose appointment is to
  // the head's own office and grants its role for those dates. An institution may still give its deputies a role.
  deputy_dean: { singleHolder: false, unitTypes: ['faculty', 'school'], role: null },
  department_head: { singleHolder: true, unitTypes: ['department', 'academic_unit'], role: 'HOD' },
  deputy_department_head: { singleHolder: false, unitTypes: ['department', 'academic_unit'], role: null },
  examination_officer: { singleHolder: false, unitTypes: ['department', 'academic_unit'], role: null },
  director: { singleHolder: true, unitTypes: ['directorate', 'administrative_department', 'institute', 'centre'], role: null },
  siwes_coordinator: { singleHolder: false, unitTypes: ['department', 'faculty', 'school'], role: null },
  teaching_practice_coordinator: { singleHolder: false, unitTypes: ['department', 'faculty', 'school'], role: null },
});

/**
 * Spec 0047 Q26: the offices held on a programme, by key. Only these are projected: Level Coordinator and Course Adviser
 * wait for Phase 4, which brings the COHORT scope (on a whole programme they'd gain every level's students, T41).
 */
export const PROGRAMME_OFFICE_DEFAULTS: Readonly<Record<string, { readonly singleHolder: boolean; readonly role: string | null }>> = Object.freeze({
  programme_coordinator: { singleHolder: true, role: 'PROGRAMME_COORDINATOR' },
});

/** An office the profile names but these defaults don't: many holders, any unit type, no role. */
export const officeDefaultsFor = (key: string): OfficeDefaults => OFFICE_DEFAULTS[key] ?? { singleHolder: false, unitTypes: [], role: null };

/** Q14: the scopes a role may be granted at (the `ScopeType` values). Each system role's list is seeded data, in
 * `@univarse/contracts` (SYSTEM_ROLE_GRANT_RULES); the rules here read a role's own list. */
export type GrantScope = 'INSTITUTION' | 'ORG_UNIT' | 'PROGRAMME' | 'COHORT' | 'COURSE_OFFERING' | 'HOSTEL';
/** A unit type's kind, as the tree has it (spec 0042 Q1). */
export type UnitKindKey = 'ACADEMIC' | 'ADMINISTRATIVE' | 'RESEARCH';

/** Roles the staff routes never grant (Q14): their own phases do. */
export const NOT_STAFF_ROLES: ReadonlySet<string> = new Set(['STUDENT', 'APPLICANT']);
