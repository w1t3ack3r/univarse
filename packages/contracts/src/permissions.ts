// Permission catalog — docs/08-security.md §4. Keys: <module>.<resource>.<action>.
// Flags drive enforcement: `privileged` ⇒ MFA required (docs/08 §3.2), `stepUp` ⇒ recent re-auth,
// `sensitiveData` ⇒ access is individually audited.

export interface PermissionDef {
  readonly description: string;
  readonly privileged?: boolean;
  readonly stepUp?: boolean;
  readonly sensitiveData?: boolean;
}

export const PERMISSIONS = {
  'identity.user.view': { description: 'View user accounts in scope' },
  'identity.user.manage': { description: 'Create, disable and update user accounts', privileged: true },
  'identity.user.contact.manage': { description: 'Correct a user’s email address (spec 0032)', privileged: true, stepUp: true },
  'identity.role.assign': { description: 'Grant or revoke roles', privileged: true, stepUp: true },
  'org.unit.view': { description: 'View the organisation structure' },
  'org.unit.manage': { description: 'Create and edit org units, and deactivate or reactivate one', privileged: true },
  // Spec 0042 Q12: moving, retyping and archiving move authority (T41), so they're split from editing.
  'org.unit.restructure': { description: 'Move, retype, archive or reactivate an archived org unit, and change a locked code', privileged: true, stepUp: true },
  'org.unit_type.manage': { description: 'Edit the institution’s unit types and what each may contain', privileged: true, stepUp: true },
  // Spec 0049 Q21: the academic calendar. Everyone reads it; the Registry sets it. Step-up is per action (activating,
  // starting a semester, and changing a window or an override once it has opened: Q6, Q10, Q11).
  'calendar.view': { description: 'See the academic calendar: sessions, periods, windows and which window applies' },
  'calendar.manage': { description: 'Set the academic calendar: sessions, periods, windows, overrides and their types', privileged: true },
  // Spec 0049 Q20: the session rollover; confirming it and confirming the activation need step-up.
  'calendar.rollover.run': { description: 'Run the session rollover: prepare the next session from the active one, check it and activate it', privileged: true },
  'settings.tenant.view': { description: 'View institution settings and who changed them' },
  'settings.tenant.manage': { description: 'Change institution settings', privileged: true, stepUp: true },
  'settings.registration.manage': {
    description: 'Change course registration settings (registration keys only; spec 0007 D3)',
    privileged: true,
    stepUp: true,
  },
  // Spec 0050 Q14, Q23: one permission per boundary. Whoever sets the letterhead or the email's name can't touch gateway keys.
  'settings.integration.manage': { description: 'Connect the institution’s payment providers, and replace or remove their keys', privileged: true, stepUp: true },
  'settings.branding.manage': { description: 'Set how the institution’s messages and documents look and are signed', privileged: true, stepUp: true },
  'settings.product.manage': { description: 'Enable or disable products within the plan', privileged: true, stepUp: true },
  'audit.event.view': { description: 'View the audit log', privileged: true, sensitiveData: true },
  // Spec 0038 Q1, Q7, Q8: the institution's full export, requested and downloaded by its IT Admins.
  'data.export.request': { description: 'Request and download the institution’s full export', privileged: true, stepUp: true, sensitiveData: true },
  // Spec 0010 D2: own files only in this slice; every role holds them (EVERY_ROLE_PERMISSIONS).
  'files.file.upload': { description: 'Upload your own documents' },
  'files.file.read': { description: 'See and download your own documents', sensitiveData: true },
  'files.file.delete': { description: 'Delete your own documents' },
  // Spec 0044 Q18: staff, one permission per boundary. Step-up on the manage permission is per action (invites, status
  // changes into or out of SUSPENDED or SEPARATED, staff-number corrections), so it isn't a flag here.
  'staff.profile.view': { description: 'See staff in scope: names, units, rank, offices, and whether in service' },
  'staff.profile.manage': { description: 'Create and edit staff, their units, contact details and statuses, and invite them', privileged: true },
  'staff.appointment.manage': { description: 'Appoint staff to offices, and end, extend or cancel appointments', privileged: true, stepUp: true },
  'staff.catalogue.manage': { description: 'Edit the staff catalogues and offices', privileged: true, stepUp: true },
  'governance.body.manage': { description: 'Edit governance bodies and their members', privileged: true, stepUp: true },
  // Spec 0047 Q23: the catalogue, one permission per boundary. Reading isn't limited by scope (Q24). Step-up on
  // programme.manage is per action (a new owner, a status, a locked code), so it isn't a flag here.
  'catalogue.programme.view': { description: 'See every programme, with its history' },
  'catalogue.programme.manage': { description: 'Set up and change programmes in scope: their owners, entry routes, options and statuses', privileged: true },
  'catalogue.accreditation.view': { description: 'See accreditation records in scope' },
  'catalogue.accreditation.manage': { description: 'Record a regulator’s decision, and void one entered by mistake', privileged: true, stepUp: true },
  'catalogue.course.view': { description: 'See every course, with its history and approved equivalences' },
  'catalogue.course.manage': { description: 'Add, change, retire and bring back courses in scope', privileged: true },
  'catalogue.equivalence.propose': { description: 'Propose that courses stand for one another, or that an equivalence ends' },
  'catalogue.equivalence.approve': { description: 'Decide a proposed course equivalence, never one’s own', privileged: true, stepUp: true },
  'catalogue.settings.manage': { description: 'Edit the qualifications, entry modes, course levels, course tags and teaching subjects', privileged: true, stepUp: true },
  // Spec 0048 Q21 (Academics): curricula. Reading published ones isn't limited by scope (Q22). Deciding, publishing and the
  // chain come with PR B.
  'curriculum.version.view': { description: 'See published curricula, and the drafts and reviews in scope' },
  'curriculum.version.prepare': { description: 'Create, edit, copy, import and submit curricula for programmes in scope' },
  // Spec 0048 PR B: deciding needs the permission and the stage's office or body (Q17); publishing and the chain are the Registry's.
  'curriculum.version.decide': { description: 'Decide a stage of a curriculum’s review that you hold, never one you submitted', privileged: true, stepUp: true },
  'curriculum.version.publish': { description: 'Publish an approved curriculum, locking its course codes', privileged: true, stepUp: true },
  'curriculum.regulator.record': { description: 'Record a regulator’s decision on a curriculum', privileged: true },
  'curriculum.chain.manage': { description: 'Change the institution’s curriculum approval chain', privileged: true, stepUp: true },
} as const satisfies Record<string, PermissionDef>;

export type Permission = keyof typeof PERMISSIONS;

export const isPermission = (p: string): p is Permission => Object.hasOwn(PERMISSIONS, p);

/** Granted to every seeded role, on top of its own list (spec 0010 D2: everyone manages their own files; spec 0049 Q21: everyone reads the calendar). */
export const EVERY_ROLE_PERMISSIONS: readonly Permission[] = ['files.file.upload', 'files.file.read', 'files.file.delete', 'calendar.view'];

/**
 * The system roles every institution starts with (docs/03 §2), as [key, name]: the seed and provisioning's seed step
 * (spec 0034 Q5) create the same ones. Permissions are attached as modules land.
 */
export const SYSTEM_ROLES: readonly (readonly [key: string, name: string])[] = [
  ['INSTITUTION_ADMIN', 'Institution Administrator'],
  ['REGISTRAR', 'Registrar'],
  ['EXAMS_RECORDS_OFFICER', 'Exams & Records Officer'],
  ['ADMISSIONS_OFFICER', 'Admissions Officer'],
  ['BURSAR', 'Bursar'],
  ['BURSARY_OFFICER', 'Bursary Officer'],
  ['DEAN', 'Dean'],
  ['HOD', 'Head of Department'],
  ['LEVEL_ADVISER', 'Level Adviser'],
  ['PROGRAMME_COORDINATOR', 'Programme Coordinator'],
  ['LECTURER', 'Lecturer'],
  ['STUDENT_AFFAIRS_OFFICER', 'Student Affairs Officer'],
  ['HOSTEL_OFFICER', 'Hostel Officer'],
  ['LIBRARIAN', 'Librarian'],
  ['CLEARANCE_OFFICER', 'Clearance Officer'],
  ['MANAGEMENT_VIEWER', 'Management (read-only)'],
  ['HELPDESK_AGENT', 'Helpdesk Agent'],
  ['STUDENT', 'Student'],
  ['APPLICANT', 'Applicant'],
];

/** Default grants for seeded system roles. Tenants may extend roles later. */
export const SYSTEM_ROLE_PERMISSIONS: Readonly<Record<string, readonly Permission[]>> = {
  INSTITUTION_ADMIN: [
    'identity.user.view',
    'identity.user.manage',
    'identity.user.contact.manage',
    'identity.role.assign',
    'org.unit.view',
    'org.unit.manage',
    'org.unit.restructure',
    'org.unit_type.manage',
    'staff.profile.view',
    'staff.profile.manage',
    'staff.appointment.manage',
    'staff.catalogue.manage',
    'governance.body.manage',
    // Spec 0047 Q25: all but deciding an equivalence, which is an academic decision.
    'catalogue.programme.view',
    'catalogue.programme.manage',
    'catalogue.accreditation.view',
    'catalogue.accreditation.manage',
    'catalogue.course.view',
    'catalogue.course.manage',
    'catalogue.equivalence.propose',
    'catalogue.settings.manage',
    // Spec 0048 Q23: reads curricula, and manages the approval chain.
    'curriculum.version.view',
    'curriculum.chain.manage',
    'settings.tenant.view',
    'settings.tenant.manage',
    'settings.integration.manage',
    'settings.branding.manage',
    'settings.product.manage',
    'audit.event.view',
    'data.export.request',
  ],
  // Oversight of registration settings is by view + audit + role assignment, not by holding the manage
  // permission (spec 0007 ST5). The Registrar owns them.
  // Spec 0042 Q12: the Registrar manages the structure (the owner's guidance, §1.5).
  // Spec 0044 Q19: and the staff establishment and appointments; offices' roles and direct grants stay with the
  // institution's administrator (no identity.role.assign).
  REGISTRAR: [
    'identity.user.view',
    'org.unit.view',
    'org.unit.manage',
    'org.unit.restructure',
    'org.unit_type.manage',
    'staff.profile.view',
    'staff.profile.manage',
    'staff.appointment.manage',
    'staff.catalogue.manage',
    'governance.body.manage',
    // Spec 0047 Q25: the whole catalogue.
    'catalogue.programme.view',
    'catalogue.programme.manage',
    'catalogue.accreditation.view',
    'catalogue.accreditation.manage',
    'catalogue.course.view',
    'catalogue.course.manage',
    'catalogue.equivalence.propose',
    'catalogue.equivalence.approve',
    'catalogue.settings.manage',
    // Spec 0048 Q23: reads curricula, decides (as Senate's secretary), publishes, records the regulator and manages the chain.
    'curriculum.version.view',
    'curriculum.version.decide',
    'curriculum.version.publish',
    'curriculum.regulator.record',
    'curriculum.chain.manage',
    // Spec 0049 Q21: the academic calendar; Q20: its rollover.
    'calendar.manage',
    'calendar.rollover.run',
    'audit.event.view',
    'settings.tenant.view',
    'settings.registration.manage',
    // Spec 0050 Q23: the letterhead is the Registry's; the gateway keys aren't.
    'settings.branding.manage',
  ],
  // Spec 0044 Q19: a Dean's or HOD's scoped management stays deferred, by name, to S5 and S7.
  // Spec 0047 Q25: they read the catalogue, see their unit's accreditation, and propose equivalences.
  // Spec 0048 Q23: and they prepare their units' curricula, and decide the stages their offices hold.
  DEAN: ['org.unit.view', 'staff.profile.view', 'catalogue.programme.view', 'catalogue.course.view', 'catalogue.accreditation.view', 'catalogue.equivalence.propose', 'curriculum.version.view', 'curriculum.version.prepare', 'curriculum.version.decide'],
  HOD: ['org.unit.view', 'staff.profile.view', 'catalogue.programme.view', 'catalogue.course.view', 'catalogue.accreditation.view', 'catalogue.equivalence.propose', 'curriculum.version.view', 'curriculum.version.prepare', 'curriculum.version.decide'],
  // Spec 0047 Q26: held on one programme, through the office. It reaches no unit, staff member or course (Q22).
  // Spec 0048 Q23: and prepares their programme's curriculum.
  PROGRAMME_COORDINATOR: ['catalogue.programme.view', 'catalogue.course.view', 'catalogue.accreditation.view', 'curriculum.version.view', 'curriculum.version.prepare'],
  LECTURER: ['org.unit.view', 'catalogue.programme.view', 'catalogue.course.view', 'curriculum.version.view'],
  // Spec 0042 Q12: read-only, with the structure's history. Spec 0044 Q19: and the staff, at the institution.
  MANAGEMENT_VIEWER: ['org.unit.view', 'staff.profile.view', 'catalogue.programme.view', 'catalogue.course.view', 'catalogue.accreditation.view', 'curriculum.version.view'],
};

/** Spec 0044 Q14: the scopes a role may be granted at (the `ScopeType` values). */
export type GrantScope = 'INSTITUTION' | 'ORG_UNIT' | 'PROGRAMME' | 'COHORT' | 'COURSE_OFFERING' | 'HOSTEL';
/** A unit type's kind (spec 0042 Q1). */
export type UnitKindKey = 'ACADEMIC' | 'ADMINISTRATIVE' | 'RESEARCH';

export interface RoleGrantRules {
  readonly grantableAt: readonly GrantScope[];
  /** Q16: false when the role comes only through an appointment. */
  readonly directGrant: boolean;
  /** Q16: the unit kinds a unit-scoped grant may be on; empty means any. */
  readonly grantableUnitKinds: readonly UnitKindKey[];
}

const INSTITUTION_ONLY: RoleGrantRules = { grantableAt: ['INSTITUTION'], directGrant: true, grantableUnitKinds: [] };
const EITHER: RoleGrantRules = { grantableAt: ['INSTITUTION', 'ORG_UNIT'], directGrant: true, grantableUnitKinds: [] };
const WHERE_TAUGHT: RoleGrantRules = { grantableAt: ['ORG_UNIT'], directGrant: true, grantableUnitKinds: ['ACADEMIC', 'RESEARCH'] };
const OFFICE_ONLY: RoleGrantRules = { grantableAt: ['ORG_UNIT'], directGrant: false, grantableUnitKinds: [] };
/** Spec 0047 Q26: on a programme, and only through its office. */
const PROGRAMME_OFFICE_ONLY: RoleGrantRules = { grantableAt: ['PROGRAMME'], directGrant: false, grantableUnitKinds: [] };

/**
 * Spec 0044 Q14, Q16: where each seeded system role may be granted, and whether directly. STUDENT and APPLICANT keep
 * the institution, which their own phases use; the staff routes never grant them. The tenant migrations
 * 20261204120000_staff and 20261208120000_catalogue say the same for institutions already live.
 */
export const SYSTEM_ROLE_GRANT_RULES: Readonly<Record<string, RoleGrantRules>> = {
  INSTITUTION_ADMIN: INSTITUTION_ONLY,
  REGISTRAR: INSTITUTION_ONLY,
  EXAMS_RECORDS_OFFICER: INSTITUTION_ONLY,
  ADMISSIONS_OFFICER: INSTITUTION_ONLY,
  BURSAR: INSTITUTION_ONLY,
  BURSARY_OFFICER: INSTITUTION_ONLY,
  DEAN: OFFICE_ONLY,
  HOD: OFFICE_ONLY,
  PROGRAMME_COORDINATOR: PROGRAMME_OFFICE_ONLY,
  LEVEL_ADVISER: WHERE_TAUGHT,
  LECTURER: WHERE_TAUGHT,
  STUDENT_AFFAIRS_OFFICER: EITHER,
  HOSTEL_OFFICER: EITHER,
  LIBRARIAN: INSTITUTION_ONLY,
  CLEARANCE_OFFICER: EITHER,
  MANAGEMENT_VIEWER: INSTITUTION_ONLY,
  HELPDESK_AGENT: INSTITUTION_ONLY,
  STUDENT: INSTITUTION_ONLY,
  APPLICANT: INSTITUTION_ONLY,
};
