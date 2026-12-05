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
  'settings.tenant.view': { description: 'View institution settings and who changed them' },
  'settings.tenant.manage': { description: 'Change institution settings', privileged: true, stepUp: true },
  'settings.registration.manage': {
    description: 'Change course registration settings (registration keys only; spec 0007 D3)',
    privileged: true,
    stepUp: true,
  },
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
} as const satisfies Record<string, PermissionDef>;

export type Permission = keyof typeof PERMISSIONS;

export const isPermission = (p: string): p is Permission => Object.hasOwn(PERMISSIONS, p);

/** Granted to every seeded role, on top of its own list (spec 0010 D2: everyone manages their own files). */
export const EVERY_ROLE_PERMISSIONS: readonly Permission[] = ['files.file.upload', 'files.file.read', 'files.file.delete'];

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
    'settings.tenant.view',
    'settings.tenant.manage',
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
    'audit.event.view',
    'settings.tenant.view',
    'settings.registration.manage',
  ],
  // Spec 0044 Q19: a Dean's or HOD's scoped management stays deferred, by name, to S5 and S7.
  DEAN: ['org.unit.view', 'staff.profile.view'],
  HOD: ['org.unit.view', 'staff.profile.view'],
  LECTURER: ['org.unit.view'],
  // Spec 0042 Q12: read-only, with the structure's history. Spec 0044 Q19: and the staff, at the institution.
  MANAGEMENT_VIEWER: ['org.unit.view', 'staff.profile.view'],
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

/**
 * Spec 0044 Q14, Q16: where each seeded system role may be granted, and whether directly. STUDENT and APPLICANT keep
 * the institution, which their own phases use; the staff routes never grant them. S4 adds PROGRAMME to a role's list
 * as data. The tenant migration 20261204120000_staff says the same for institutions already live.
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
