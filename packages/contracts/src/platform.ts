// Spec 0028: the platform API's request and response shapes (the console's sign-in, account and staff). Strict: an
// unknown field is refused. Not part of the tenant API's OpenAPI document: the platform API serves the console only.
import { z } from 'zod';
import { Cursor, Page, PageLimit } from './api/pagination.js';
import { BrandColour, LogoBase64 } from './branding.js';
import { IMPORT_FAILURES } from './imports.js';
import { NIGERIAN_STATES } from './nigerian-states.js';

/** A staff email: trimmed and lower-cased before it is used or stored. */
const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const password = z.string().min(1).max(256);
const code = z.string().regex(/^\d{6}$/, 'a 6-digit code');
const recoveryCode = z.string().trim().min(10).max(16);
const role = z.enum(['OWNER', 'SUPER_ADMIN', 'SUPPORT', 'FINANCE', 'READ_ONLY']);
const displayName = z.string().trim().min(2).max(80);

/** A second factor: a TOTP code or a recovery code, exactly one. */
const secondFactor = z.union([z.strictObject({ code }), z.strictObject({ recoveryCode })]);

/** What the console shows next after an identity step. */
export const PlatformNext = z.enum(['mfa', 'enrol', 'recovery-codes', 'home']);
export type PlatformNext = z.infer<typeof PlatformNext>;

export const PlatformMember = z.strictObject({
  id: z.uuid(),
  email: z.string(),
  /** Spec 0032 Q11: the address has been proven. Unproven is why someone may be getting no mail. */
  emailVerified: z.boolean(),
  displayName: z.string(),
  role,
  isActive: z.boolean(),
  mfaEnrolled: z.boolean(),
  lastLoginAt: z.iso.datetime().nullable(),
});
export type PlatformMember = z.infer<typeof PlatformMember>;

/** Spec 0031 Q2: the audit viewer's query. Strict: any other parameter is a 400. No free text over metadata. */
const tenantType = z.enum(['UNIVERSITY', 'POLYTECHNIC', 'COLLEGE_OF_EDUCATION']);
const tenantOwnership = z.enum(['FEDERAL', 'STATE', 'PRIVATE']);
/** Spec 0036 T2: where an institution's data lives, a pool or a dedicated database (the create request's `level`). */
const tenantTier = z.enum(['POOLED', 'DEDICATED']);
const tenantStatus = z.enum(['REQUESTED', 'PROVISIONING', 'ONBOARDING', 'ACTIVE', 'SUSPENDED', 'OFFBOARDING', 'ARCHIVED', 'PURGED']);
const tenantSummary = z.strictObject({
  id: z.uuid(),
  slug: z.string(),
  legalName: z.string(),
  shortName: z.string(),
  type: tenantType,
  ownership: tenantOwnership,
  status: tenantStatus,
  tier: tenantTier,
  /** Spec 0037 Q12. */
  releaseRing: z.enum(['PILOT', 'GENERAL']),
});
const nullableTrimmed = (max: number, pattern?: RegExp) => {
  const text = pattern ? z.string().trim().min(1).max(max).regex(pattern) : z.string().trim().min(1).max(max);
  return text.nullable();
};

const auditQuery = z.strictObject({
  cursor: Cursor.optional(),
  limit: PageLimit.optional(),
  /** One action, exactly. */
  action: z.string().regex(/^[a-z][a-z0-9_.]{1,120}$/).optional(),
  /** A group of actions: `platform.auth`, `crypto`. */
  actionGroup: z.string().regex(/^[a-z][a-z0-9_.]{0,80}$/).optional(),
  actorId: z.uuid().optional(),
  tenantId: z.uuid().optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});

const auditRow = z.strictObject({
  id: z.uuid(),
  seq: z.string(),
  occurredAt: z.iso.datetime(),
  action: z.string(),
  /** Spec 0031 Q4: a member, a member no longer on the platform (an id with no name), or the system. */
  actor: z.strictObject({ id: z.uuid().nullable(), name: z.string().nullable() }),
  tenant: z.strictObject({ id: z.uuid(), slug: z.string().nullable() }).nullable(),
  ip: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
});

const verificationRun = z.strictObject({
  id: z.uuid(),
  trigger: z.enum(['MEMBER', 'SCHEDULE']),
  startedBy: z.strictObject({ id: z.uuid(), name: z.string().nullable() }).nullable(),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  status: z.enum(['RUNNING', 'PASSED', 'FAILED', 'ERROR']),
  rowsChecked: z.string(),
  headSeq: z.string().nullable(),
  brokenAtSeq: z.string().nullable(),
  reason: z.string().nullable(),
});

const securityLevelCounts = z.strictObject({ act: z.number().int(), watch: z.number().int(), note: z.number().int() });
const institution = z.strictObject({ id: z.uuid(), slug: z.string().nullable(), name: z.string().nullable() });
/** Spec 0039 Q3, Q12: a shard's kind and state, as the console shows them. */
const shardKind = z.enum(['POOL', 'DEDICATED']);
const shardStatus = z.enum(['READY', 'ACTIVE', 'MAINTENANCE', 'RETIRED']);
/** Spec 0039 Q8: a migration run's fixed error codes (never a message). */
const migrationRunError = z.enum(['unreachable', 'no_credentials', 'migrate_failed', 'rls_failed', 'unexpected']);
/** Spec 0039 Q11: a health check's fixed error codes. */
const shardHealthError = z.enum(['unreachable', 'timeout', 'no_credentials', 'unexpected']);
const shardRef = z.strictObject({ id: z.uuid(), name: z.string() });
/** Spec 0039 Q12: the Shards page's warnings, each with what it needs to be said in plain words. */
const shardWarning = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('maintenance'), shard: z.string(), errorCode: migrationRunError.nullable(), since: z.iso.datetime() }),
  z.strictObject({ type: z.literal('unreachable'), shard: z.string(), errorCode: shardHealthError.nullable(), lastSuccessAt: z.iso.datetime().nullable() }),
  z.strictObject({ type: z.literal('unchecked'), shard: z.string(), checkedAt: z.iso.datetime().nullable() }),
  z.strictObject({ type: z.literal('ready_low'), ready: z.number().int(), minimum: z.number().int() }),
  z.strictObject({ type: z.literal('pool_nearly_full'), shard: z.string(), held: z.number().int(), capacity: z.number().int() }),
]);

/** Spec 0034. */
const provisioningStepKey = z.enum(['place', 'key', 'seed', 'template', 'copy', 'people', 'records', 'host', 'products', 'invite', 'done']);
const provisioningError = z.enum(['no_shard', 'shard_unavailable', 'key_unavailable', 'invite_unreadable', 'state_conflict', 'database', 'unexpected', 'institution_closed']);
const provisioningView = z.strictObject({
  jobId: z.uuid(),
  tenantId: z.uuid(),
  template: z.string(),
  status: z.enum(['QUEUED', 'RUNNING', 'FAILED', 'DONE']),
  /** Q7: the IT Admin's address as the console may show it. */
  invite: z.string(),
  steps: z.array(
    z.strictObject({
      step: provisioningStepKey,
      status: z.enum(['PENDING', 'RUNNING', 'DONE', 'FAILED']),
      attempts: z.number().int(),
      errorCode: provisioningError.nullable(),
      startedAt: z.iso.datetime().nullable(),
      finishedAt: z.iso.datetime().nullable(),
    }),
  ),
  error: z.strictObject({ step: provisioningStepKey, code: provisioningError }).nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
});
const goLiveItem = z.enum(['admin_ready', 'products', 'branding', 'regulatory', 'dpa']);

const reviewedMember = z.strictObject({
  id: z.uuid(),
  displayName: z.string(),
  role,
  isActive: z.boolean(),
  mfaEnrolled: z.boolean(),
  lastLoginAt: z.iso.datetime().nullable(),
});

/** Spec 0037 Q2, Q3 (E4): a two-person request, as the console shows it. */
const approvalKind = z.enum(['staff.make_owner', 'tenant.purge']);
/** Spec 0037 Q9, Q12: notices and rings. */
const noticeKind = z.enum(['ANNOUNCEMENT', 'MAINTENANCE', 'RELEASE_NOTE']);
const noticeAudience = z.enum(['ALL', 'TENANTS', 'RING']);
const releaseRing = z.enum(['PILOT', 'GENERAL']);
/** Spec 0050 A9: what the console may set, in GB (1 GB = 1024³ bytes). */
export const STORAGE_LIMIT_GB = { min: 1, max: 10_240 } as const;
export const BYTES_PER_GB = 1024 ** 3;
const noticeStatus = z.enum(['DRAFT', 'PUBLISHED', 'WITHDRAWN']);
const who = z.strictObject({ id: z.uuid(), name: z.string().nullable() });
const institutionRef = z.strictObject({ id: z.uuid(), slug: z.string(), name: z.string() });
/** A draft as written. Lengths and the window are the domain's rules (noticeProblems); a draft may be saved unfinished. */
const noticeDraft = z.strictObject({
  kind: noticeKind,
  title: z.string().max(200),
  body: z.string().max(4000),
  audience: noticeAudience,
  ring: releaseRing.nullable().optional(),
  tenantIds: z.array(z.uuid()).max(200).optional(),
  startsAt: z.iso.datetime({ offset: true }).nullable().optional(),
  endsAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
const noticeSummary = z.strictObject({
  id: z.uuid(),
  kind: noticeKind,
  title: z.string(),
  audience: noticeAudience,
  ring: releaseRing.nullable(),
  status: noticeStatus,
  /** Published and still showing (not withdrawn, not past its end). */
  live: z.boolean(),
  startsAt: z.iso.datetime().nullable(),
  endsAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  publishedAt: z.iso.datetime().nullable(),
  shownUntil: z.iso.datetime().nullable(),
  institutions: z.number().int(),
});
const noticeView = z.strictObject({
  ...noticeSummary.shape,
  body: z.string(),
  tenants: z.array(institutionRef),
  createdBy: who,
  publishedBy: who.nullable(),
  withdrawnBy: who.nullable(),
  withdrawnAt: z.iso.datetime().nullable(),
  version: z.number().int(),
  /** What stops a draft being published now, as field and problem codes. Empty once it may be. */
  problems: z.array(z.strictObject({ path: z.string(), code: z.string() })),
  /**
   * The institutions it reached, once published, with Q11's delivery log: counts only. `itAdmins` and `emailsQueued`
   * are null until the worker has fanned it out there.
   */
  deliveries: z.array(
    z.strictObject({
      tenant: institutionRef,
      withdrawnAt: z.iso.datetime().nullable(),
      itAdmins: z.number().int().nullable(),
      emailsQueued: z.number().int().nullable(),
      emailsSent: z.number().int(),
      emailsFailed: z.number().int(),
      bannersDismissed: z.number().int(),
      countedAt: z.iso.datetime().nullable(),
    }),
  ),
});

/** Spec 0038 Q2–Q6: an institution's departure. */
const offboardingReason = z.enum(['CONTRACT_ENDED', 'INSTITUTION_ASKED', 'REGULATOR_ORDER', 'OTHER']);
const offboardingView = z.strictObject({
  id: z.uuid(),
  reason: offboardingReason,
  /** Staff only. */
  note: z.string().nullable(),
  previousStatus: z.enum(['ACTIVE', 'ONBOARDING']),
  startedAt: z.iso.datetime(),
  startedBy: z.strictObject({ id: z.uuid(), name: z.string().nullable() }),
  firstEndsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  /** Whole days left, counted in Nigerian time: 1 on the last day, 0 once it's over. */
  daysLeft: z.number().int(),
  cancelledAt: z.iso.datetime().nullable(),
  cancelledBy: z.strictObject({ id: z.uuid(), name: z.string().nullable() }).nullable(),
  archivedAt: z.iso.datetime().nullable(),
  sessionsEndedAt: z.iso.datetime().nullable(),
  extendedAt: z.iso.datetime().nullable(),
  extendedBy: z.strictObject({ id: z.uuid(), name: z.string().nullable() }).nullable(),
  extensionReason: z.string().nullable(),
  /** Q4's warnings sent, oldest first: counts only. */
  warnings: z.array(z.strictObject({ round: z.number().int(), daysLeft: z.number().int(), itAdmins: z.number().int().nullable(), emailsQueued: z.number().int().nullable(), queuedAt: z.iso.datetime().nullable() })),
});

/** Spec 0038 Q8, Q-B7: one of an institution's exports as the platform knows it: state, dates and counts, never content. */
const exportMirrorView = z.strictObject({
  id: z.uuid(),
  state: z.enum(['REQUESTED', 'BUILDING', 'READY', 'FAILED', 'EXPIRED']),
  requestedAt: z.iso.datetime(),
  readyAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime().nullable(),
  failedAt: z.iso.datetime().nullable(),
  expiredAt: z.iso.datetime().nullable(),
  sizeBytes: z.number().int().nullable(),
  tables: z.number().int().nullable(),
  rows: z.number().int().nullable(),
  files: z.number().int().nullable(),
});

/** Spec 0037 Q6: the fixed list (packages/domain SUSPENSION_REASONS). Non-payment isn't a reason. */
const suspensionReason = z.enum(['SECURITY_INCIDENT', 'REGULATOR_ORDER', 'CONTRACT_ENDED', 'INSTITUTION_ASKED', 'OTHER']);
const suspensionView = z.strictObject({
  id: z.uuid(),
  reason: suspensionReason,
  /** Staff only: never shown at the institution. */
  note: z.string().nullable(),
  previousStatus: z.enum(['ACTIVE', 'ONBOARDING', 'OFFBOARDING']),
  suspendedAt: z.iso.datetime(),
  suspendedBy: z.strictObject({ id: z.uuid(), name: z.string().nullable() }),
  resumedAt: z.iso.datetime().nullable(),
  resumedBy: z.strictObject({ id: z.uuid(), name: z.string().nullable() }).nullable(),
  /** Q7: when the worker ended the institution's sessions, and how many; null while it's still to do. */
  sessionsEndedAt: z.iso.datetime().nullable(),
  sessionsEnded: z.number().int().nullable(),
});
const approvalStatus = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'EXECUTED', 'FAILED']);
const approvalFailure = z.enum(['subject_gone', 'subject_inactive', 'already_done', 'state_conflict', 'not_archived']);
const person = z.strictObject({ id: z.uuid(), name: z.string().nullable() });
const approvalView = z.strictObject({
  id: z.uuid(),
  kind: approvalKind,
  /** Exactly what will run. */
  payload: z.record(z.string(), z.unknown()),
  /** SHA-256 of the payload's canonical form: the approver sends this back (Q3). */
  payloadHash: z.string(),
  /** The member the payload names, who can't approve it. */
  subject: person.nullable(),
  reason: z.string(),
  /** A PENDING request past its expiry reads as EXPIRED. */
  status: approvalStatus,
  requestedBy: person,
  requestedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  decidedBy: person.nullable(),
  decidedAt: z.iso.datetime().nullable(),
  executedAt: z.iso.datetime().nullable(),
  failureCode: approvalFailure.nullable(),
  /** Whether the signed-in member may approve or reject it now, and may cancel it. */
  canDecide: z.boolean(),
  canCancel: z.boolean(),
});
/** Spec 0038 Q9–Q13, Q15: an archived institution's purge: its authorisation, its steps, and its certificate. */
const purgeView = z.strictObject({
  /** The latest `tenant.purge` approval's state, or null if none was asked for. */
  request: z
    .strictObject({
      approvalId: z.uuid(),
      status: approvalStatus,
      requestedBy: person,
      decidedBy: person.nullable(),
      /** When it was approved: the authorisation runs 7 days from here. */
      authorisedAt: z.iso.datetime().nullable(),
      authorisationExpiresAt: z.iso.datetime().nullable(),
    })
    .nullable(),
  /** Whether a second member could approve a purge now (spec 0037 Q5); without one, the host's solo command (Q11). */
  secondPersonAvailable: z.boolean(),
  /** The host's purge, once begun. */
  run: z
    .strictObject({
      solo: z.boolean(),
      reason: z.string().nullable(),
      startedAt: z.iso.datetime(),
      keysDestroyedAt: z.iso.datetime().nullable(),
      rowsDeletedAt: z.iso.datetime().nullable(),
      objectsDeletedAt: z.iso.datetime().nullable(),
      platformDeletedAt: z.iso.datetime().nullable(),
      certificateAt: z.iso.datetime().nullable(),
      /** Q12: the certificate as written on the host (JSON), and its SHA-256. */
      certificate: z.record(z.string(), z.unknown()).nullable(),
      certificateSha256: z.string().nullable(),
    })
    .nullable(),
});

const approvalRequest = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('staff.make_owner'), payload: z.strictObject({ memberId: z.uuid() }), reason: z.string().trim().min(3).max(500) }),
  /** Spec 0038 Q9: the slug is in the payload, so the hash the approver is shown names the institution (T36). */
  z.strictObject({ kind: z.literal('tenant.purge'), payload: z.strictObject({ tenantId: z.uuid(), slug: z.string().min(3).max(63) }), reason: z.string().trim().min(3).max(500) }),
]);

/** Spec 0037 Q15 (E25): one thing in the inbox. Computed when read; it leaves when its cause is resolved. */
/** Spec 0037 Q13, Q14: incidents. */
const incidentSeverity = z.enum(['SEV1', 'SEV2', 'SEV3', 'SEV4']);
const incidentStatus = z.enum(['INVESTIGATING', 'IDENTIFIED', 'MONITORING', 'RESOLVED']);
const personalData = z.enum(['YES', 'NO', 'UNKNOWN']);
const incidentSummary = z.strictObject({
  id: z.uuid(),
  title: z.string(),
  severity: incidentSeverity,
  status: incidentStatus,
  scope: z.enum(['ALL', 'TENANTS']),
  personalData,
  startedAt: z.iso.datetime(),
  awareAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable(),
  /** docs/16 §8: the 72-hour deadline from awareness when personal data may be involved; null otherwise. */
  breachDeadline: z.iso.datetime().nullable(),
  institutions: z.number().int(),
  lastUpdateAt: z.iso.datetime(),
});
const incidentView = z.strictObject({
  ...incidentSummary.shape,
  openedBy: z.strictObject({ id: z.uuid(), name: z.string().nullable() }),
  tenants: z.array(z.strictObject({ id: z.uuid(), slug: z.string(), name: z.string() })),
  /** Newest first. `internalNote` is staff only: no institution ever receives it. */
  updates: z.array(
    z.strictObject({
      id: z.uuid(),
      status: incidentStatus,
      severity: incidentSeverity,
      personalData,
      publicText: z.string(),
      internalNote: z.string().nullable(),
      postedBy: z.strictObject({ id: z.uuid(), name: z.string().nullable() }),
      createdAt: z.iso.datetime(),
    }),
  ),
  followup: z.strictObject({ what: z.string().nullable(), actions: z.string().nullable() }),
  version: z.number().int(),
});

/** Spec 0051 Q21 to Q23: an import as the console sees it, from the worker's copy. */
const importState = z.enum(['READING', 'MAPPING', 'VALIDATING', 'PREVIEW_READY', 'COMMITTING', 'DONE', 'FAILED', 'CANCELLED', 'EXPIRED']);
const importGroup = z.enum(['waiting', 'working', 'attention', 'finished']);
const importFailureCode = z.enum(IMPORT_FAILURES);
const inboxItem = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('offboarding_ending'), tenant: institution, endsAt: z.iso.datetime(), daysLeft: z.number().int() }),
  /** Spec 0038 Q15: a purge authorised and not yet run (or not yet finished) on the host. */
  z.strictObject({ type: z.literal('purge_waiting'), tenant: institution, authorisedAt: z.iso.datetime(), expiresAt: z.iso.datetime(), started: z.boolean() }),
  z.strictObject({ type: z.literal('incident_open'), incidentId: z.uuid(), title: z.string(), severity: incidentSeverity, status: incidentStatus, breachDeadline: z.iso.datetime().nullable(), lastUpdateAt: z.iso.datetime() }),
  z.strictObject({ type: z.literal('maintenance_soon'), noticeId: z.uuid(), title: z.string(), startsAt: z.iso.datetime(), institutions: z.number().int() }),
  z.strictObject({ type: z.literal('approval_waiting'), approvalId: z.uuid(), kind: approvalKind, requestedBy: person, expiresAt: z.iso.datetime() }),
  z.strictObject({ type: z.literal('approval_decided'), approvalId: z.uuid(), kind: approvalKind, status: approvalStatus, decidedAt: z.iso.datetime() }),
  z.strictObject({ type: z.literal('provisioning_failed'), tenant: institution, step: provisioningStepKey, code: provisioningError, failedAt: z.iso.datetime() }),
  z.strictObject({ type: z.literal('security_act'), event: z.string(), count: z.number().int(), lastSeenAt: z.iso.datetime(), tenant: institution.nullable() }),
  /** Spec 0039 Q12: a shard in maintenance (its last migration failed); its institutions answer 503. */
  z.strictObject({ type: z.literal('shard_maintenance'), shard: shardRef, errorCode: migrationRunError.nullable(), since: z.iso.datetime(), institutions: z.number().int() }),
  /** Spec 0039 Q12: fewer dedicated databases ready than the minimum. */
  z.strictObject({ type: z.literal('ready_low'), ready: z.number().int(), minimum: z.number().int() }),
  /** Spec 0051 Q23: an import that failed in the last 7 days (its code, if it has one), or one that stopped moving. */
  z.strictObject({ type: z.literal('import_attention'), importId: z.uuid(), tenant: institution, importer: z.string(), reason: z.enum(['failed', 'stuck']), failure: importFailureCode.nullable(), since: z.iso.datetime() }),
]);

/** Spec 0051 Q21, Q23. Strict: any other parameter is a 400. `group` and `state` may be given together. */
const importsQuery = z.strictObject({ cursor: Cursor.optional(), limit: PageLimit.optional(), importer: z.string().regex(/^[a-z][a-z0-9_]{1,30}(\.[a-z][a-z0-9_]{1,30})?$/).optional(), state: importState.optional(), group: importGroup.optional() });
const importsPage = z.strictObject({
  data: z.array(
    z.strictObject({
      id: z.uuid(),
      institution,
      importer: z.string(),
      state: importState,
      group: importGroup,
      /** The worker isn't serving this institution now (suspended, closed, or its database in maintenance). */
      paused: z.boolean(),
      failure: importFailureCode.nullable(),
      rows: z.number().int().nullable(),
      toCreate: z.number().int().nullable(),
      created: z.number().int().nullable(),
      existing: z.number().int().nullable(),
      skipped: z.number().int().nullable(),
      errors: z.number().int().nullable(),
      batches: z.number().int().nullable(),
      batchesDone: z.number().int(),
      startedAt: z.iso.datetime(),
      changedAt: z.iso.datetime(),
      endedAt: z.iso.datetime().nullable(),
    }),
  ),
  page: Page,
});

const adminUsername = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.string().regex(/^[A-Z0-9][A-Z0-9/._-]{2,39}$/, 'letters, digits and / . _ -, 3 to 40'));
const sandboxView = z.strictObject({
  id: z.uuid(),
  slug: z.string(),
  hostname: z.string().nullable(),
  status: tenantStatus,
  createdAt: z.iso.datetime(),
  /** How many rows of each table the copy wrote or made up; null until it has. */
  copied: z.record(z.string(), z.number().int()).nullable(),
  copiedAt: z.iso.datetime().nullable(),
  /** Counts and dates, never who (ADR-035). */
  peopleSignedIn: z.number().int(),
  adminSignedInAt: z.iso.datetime().nullable(),
  otherSignedInAt: z.iso.datetime().nullable(),
  provisioning: provisioningView,
});

export const PlatformOps = {
  activate: { body: z.strictObject({ email, code, password }), response: z.strictObject({ next: PlatformNext }) },
  login: { body: z.strictObject({ email, password }), response: z.strictObject({ next: PlatformNext }) },
  verifyMfa: { body: secondFactor, response: z.strictObject({ next: PlatformNext }) },
  requestPasswordReset: { body: z.strictObject({ email }) },
  confirmPasswordReset: { body: z.strictObject({ email, code, password }) },
  me: {
    response: z.strictObject({
      id: z.uuid(),
      email: z.string(),
      displayName: z.string(),
      role,
      /** What this session may do now: enrol (TOTP not yet set up), acknowledge (recovery codes shown), or everything. */
      state: z.enum(['enrol', 'recovery-codes', 'full']),
      permissions: z.array(z.string()),
    }),
  },
  beginEnrolment: { response: z.strictObject({ secret: z.string(), otpauthUri: z.string() }) },
  confirmEnrolment: { body: z.strictObject({ code }), response: z.strictObject({ recoveryCodes: z.array(z.string()) }) },
  stepUp: { body: secondFactor },
  regenerateRecoveryCodes: { response: z.strictObject({ recoveryCodes: z.array(z.string()) }) },
  sessions: {
    response: z.strictObject({
      data: z.array(
        z.strictObject({
          id: z.uuid(),
          current: z.boolean(),
          createdAt: z.iso.datetime(),
          lastSeenAt: z.iso.datetime(),
          ip: z.string().nullable(),
          userAgent: z.string().nullable(),
        }),
      ),
    }),
  },
  /** Spec 0032. The first answer is the same whatever the address (Q4). */
  contactChange: {
    pending: { response: z.strictObject({ pending: z.strictObject({ address: z.string(), expiresAt: z.iso.datetime() }).nullable() }) },
    request: { body: z.strictObject({ email }) },
    confirm: { body: z.strictObject({ code }) },
    confirmCorrection: { body: z.strictObject({ email, code, password }) },
    undo: { body: z.strictObject({ email, code: z.string().trim().min(10).max(16) }) },
    correct: { body: z.strictObject({ email, oldAddressWrong: z.boolean() }) },
  },
  staff: { response: z.strictObject({ data: z.array(PlatformMember) }) },
  invite: { body: z.strictObject({ email, displayName, role }), response: PlatformMember },
  changeRole: { body: z.strictObject({ role }), response: PlatformMember },
  /** Spec 0037. */
  approvals: { response: z.strictObject({ data: z.array(approvalView) }) },
  approval: { response: approvalView },
  requestApproval: { body: approvalRequest, response: approvalView },
  approve: { body: z.strictObject({ payloadHash: z.string().regex(/^[0-9a-f]{64}$/) }), response: approvalView },
  inbox: { response: z.strictObject({ items: z.array(inboxItem), count: z.number().int() }) },
  /** Spec 0039 Q12: the servers, the shards and what to watch. Never a connection string or a variable's name. */
  shards: {
    response: z.strictObject({
      servers: z.array(
        z.strictObject({
          id: z.uuid(),
          name: z.string(),
          region: z.string(),
          maxConnections: z.number().int(),
          reservedConnections: z.number().int(),
          platformPools: z.number().int(),
          shardPools: z.number().int(),
          left: z.number().int(),
          dedicatedRoom: z.number().int(),
        }),
      ),
      shards: z.array(
        z.strictObject({
          id: z.uuid(),
          name: z.string(),
          kind: shardKind,
          status: shardStatus,
          statusChangedAt: z.iso.datetime(),
          server: z.string(),
          database: z.string(),
          capacity: z.number().int(),
          poolSize: z.number().int(),
          institutions: z.number().int(),
          institution: institution.nullable(),
          lastRun: z
            .strictObject({
              status: z.enum(['RUNNING', 'SUCCEEDED', 'FAILED']),
              applied: z.number().int().nullable(),
              lastMigration: z.string().nullable(),
              errorCode: migrationRunError.nullable(),
              startedAt: z.iso.datetime(),
              finishedAt: z.iso.datetime().nullable(),
            })
            .nullable(),
          health: z
            .strictObject({ ok: z.boolean(), latencyMs: z.number().int().nullable(), errorCode: shardHealthError.nullable(), checkedAt: z.iso.datetime(), lastSuccessAt: z.iso.datetime().nullable() })
            .nullable(),
        }),
      ),
      ready: z.number().int(),
      minimumReady: z.number().int(),
      warnings: z.array(shardWarning),
    }),
  },
  /** Spec 0051 Q21: every institution's imports, newest first. `q` finds the institution by name or subdomain. */
  imports: { query: importsQuery.extend({ q: z.string().trim().min(2).max(80).optional(), sandboxes: z.enum(['true', 'false']).optional() }), response: importsPage },
  tenantImports: { query: importsQuery, response: importsPage },
  /** Spec 0033. Strict: any other parameter is a 400. The slug appears in no body, so nothing can change it. */
  tenants: {
    query: z.strictObject({ cursor: Cursor.optional(), limit: PageLimit.optional(), status: tenantStatus.optional(), type: tenantType.optional(), q: z.string().trim().min(2).max(80).optional() }),
    response: z.strictObject({ data: z.array(tenantSummary), page: Page }),
  },
  tenant: {
    response: z.strictObject({
      ...tenantSummary.shape,
      version: z.number().int(),
      suspendedReason: z.string().nullable(),
      createdAt: z.iso.datetime(),
      updatedAt: z.iso.datetime(),
      typeLocked: z.boolean(),
      shard: z.strictObject({ id: z.uuid(), name: z.string(), kind: shardKind, status: shardStatus, region: z.string() }),
      domains: z.array(z.strictObject({ hostname: z.string(), kind: z.enum(['SUBDOMAIN', 'CUSTOM']), verifiedAt: z.iso.datetime().nullable() })),
      products: z.array(z.strictObject({ product: z.string(), alwaysOn: z.boolean(), entitled: z.boolean(), enabled: z.boolean() })),
      /** Spec 0050 Q7: how much it may store. What it uses is in its own database, which the console can't read. */
      storageLimitBytes: z.number().int().min(0),
      keys: z.array(z.strictObject({ version: z.number().int(), status: z.enum(['ACTIVE', 'RETIRED', 'DESTROYED']), createdAt: z.iso.datetime(), retiredAt: z.iso.datetime().nullable(), destroyedAt: z.iso.datetime().nullable() })),
      regulatory: z.strictObject({
        regulator: z.enum(['NUC', 'NBTE', 'NCCE']),
        operatingStatus: z.enum(['UNKNOWN', 'APPROVED', 'PROVISIONAL_LICENCE', 'SUSPENDED_BY_REGULATOR']),
        state: z.string().nullable(),
        regulatorReference: z.string().nullable(),
        jambCode: z.string().nullable(),
        version: z.number().int(),
      }),
      branding: z.strictObject({ primaryColor: z.string().nullable(), textColor: z.string().nullable(), logoSha256: z.string().nullable() }),
      /** Spec 0034 Q6: the template it was provisioned from (`polytechnic@1`); null for the seed's. */
      template: z.string().nullable(),
      /**
       * Spec 0041 Q8: its institution-type profile's assignment (the latest version), or null before one is asked
       * for. An inspection view: the profile's content stays in the institution's own database.
       */
      profileAssignment: z
        .strictObject({
          template: z.enum(['university', 'polytechnic', 'college-of-education']),
          templateVersion: z.number().int().min(1),
          contentHash: z.string().regex(/^[0-9a-f]{64}$/),
          source: z.enum(['PROVISIONING', 'SEED', 'BACKFILL']),
          status: z.enum(['PENDING', 'ASSIGNED', 'FAILED']),
          errorCode: z.enum(['shard_unavailable', 'hash_mismatch', 'database', 'unexpected']).nullable(),
          assignedAt: z.iso.datetime().nullable(),
        })
        .nullable(),
      /** Spec 0037 Q6: its suspensions, newest first (the open one, if any, is first), at most 10. */
      suspensions: z.array(suspensionView),
      /** Spec 0038: its latest offboarding (open, archived or cancelled), or null. */
      offboarding: offboardingView.nullable(),
      /** Spec 0038 Q15: its purge, for an archived or purged institution; null otherwise. */
      purge: purgeView.nullable(),
      /** Spec 0038 Q15: its exports, newest first, at most 5 (mirrored by the worker). */
      exports: z.array(exportMirrorView),
      /** Spec 0037 Q11: the notices it got, newest first, at most 10. */
      notices: z.array(z.strictObject({ id: z.uuid(), kind: noticeKind, title: z.string(), publishedAt: z.iso.datetime(), live: z.boolean(), withdrawnAt: z.iso.datetime().nullable() })),
    }),
  },
  /** Spec 0037 Q6. The note is required for OTHER, 3 to 200 characters; checked by the domain's rule too. */
  suspend: { body: z.strictObject({ reason: suspensionReason, note: z.string().trim().max(200).optional() }) },
  /** Spec 0037 Q12. */
  ring: { body: z.strictObject({ ring: releaseRing }) },
  /** Spec 0038 Q2, Q6. The note is required for OTHER (the domain's rule too). */
  startOffboarding: { body: z.strictObject({ reason: offboardingReason, note: z.string().trim().max(200).optional() }) },
  extendOffboarding: { body: z.strictObject({ reason: z.string().trim().min(3).max(200) }) },
  /** Spec 0037 Q9. */
  notices: {
    query: z.strictObject({ status: noticeStatus.optional() }),
    response: z.strictObject({ data: z.array(noticeSummary) }),
  },
  notice: { response: noticeView },
  noticeDraft: { body: noticeDraft, response: noticeView },
  /** Spec 0037 Q13. */
  incidents: { query: z.strictObject({ open: z.enum(['true', 'false']).optional() }), response: z.strictObject({ data: z.array(incidentSummary) }) },
  incident: { response: incidentView },
  openIncident: {
    body: z.strictObject({
      title: z.string().max(200),
      severity: incidentSeverity,
      scope: z.enum(['ALL', 'TENANTS']),
      tenantIds: z.array(z.uuid()).max(200).optional(),
      personalData,
      startedAt: z.iso.datetime({ offset: true }),
      awareAt: z.iso.datetime({ offset: true }),
      publicText: z.string().max(2000),
      internalNote: z.string().max(4000).nullable().optional(),
    }),
    response: incidentView,
  },
  postIncidentUpdate: {
    body: z.strictObject({
      status: incidentStatus,
      severity: incidentSeverity,
      personalData,
      publicText: z.string().max(2000),
      internalNote: z.string().max(4000).nullable().optional(),
    }),
    response: incidentView,
  },
  incidentFollowup: {
    body: z.strictObject({ what: z.string().trim().max(4000).nullable(), actions: z.string().trim().max(4000).nullable() }),
    response: incidentView,
  },
  /** Spec 0034 Q5, Q13: creating starts a provisioning. The IT Admin's details go no further than the sealed invite. */
  createTenant: {
    body: z.strictObject({
      slug: z.string().trim().min(3).max(40),
      legalName: z.string().trim().min(3).max(200),
      shortName: z.string().trim().min(2).max(40),
      type: tenantType,
      ownership: tenantOwnership,
      template: z.enum(['university', 'polytechnic', 'college-of-education']),
      /** Spec 0039 Q7: a pool (the default) or a dedicated database, claimed at creation. */
      level: tenantTier.default('POOLED'),
      state: z.enum(NIGERIAN_STATES).nullable(),
      /** Entitled at step 6; core is always included. */
      products: z.array(z.string().regex(/^[a-z_]{2,40}$/)).max(20),
      admin: z.strictObject({
        displayName,
        email,
        username: adminUsername,
      }),
    }),
    response: z.strictObject({ tenantId: z.uuid(), jobId: z.uuid() }),
  },
  provisioning: { response: provisioningView },
  /**
   * Spec 0051 Q4, Q16, Q19: an institution's training sandbox. Creating one asks only for its administrator: everything
   * else is the institution's. Closing names the one being looked at, so a page left open can't close the next.
   */
  createSandbox: { body: z.strictObject({ admin: z.strictObject({ displayName, email, username: adminUsername }) }), response: z.strictObject({ tenantId: z.uuid(), jobId: z.uuid() }) },
  closeSandbox: { body: z.strictObject({ sandboxId: z.uuid() }) },
  sandbox: {
    response: z.strictObject({
      mayCreate: z.boolean(),
      current: sandboxView.nullable(),
      closed: z.array(z.strictObject({ id: z.uuid(), slug: z.string(), closedAt: z.iso.datetime().nullable(), closedBy: who.nullable(), sessionsEndedAt: z.iso.datetime().nullable(), purgedAt: z.iso.datetime().nullable() })),
    }),
  },
  goLive: {
    response: z.strictObject({
      status: tenantStatus,
      items: z.array(z.strictObject({ item: goLiveItem, passed: z.boolean() })),
      ready: z.boolean(),
      dpa: z.strictObject({ dpaVersion: z.string(), signedOn: z.iso.date(), reference: z.string(), recordedAt: z.iso.datetime(), version: z.number().int() }).nullable(),
    }),
  },
  /** Q10. `signedOn` can't be in the future; that is checked against the server's date. */
  tenantDpa: {
    body: z.strictObject({
      dpaVersion: z.string().trim().min(1).max(40),
      signedOn: z.iso.date(),
      reference: z.string().trim().min(3).max(200),
    }),
  },
  tenantProfile: { body: z.strictObject({ legalName: z.string().trim().min(3).max(200), shortName: z.string().trim().min(2).max(40), ownership: tenantOwnership, type: tenantType }) },
  tenantRegulatory: {
    body: z.strictObject({
      operatingStatus: z.enum(['UNKNOWN', 'APPROVED', 'PROVISIONAL_LICENCE', 'SUSPENDED_BY_REGULATOR']),
      state: z.enum(NIGERIAN_STATES).nullable(),
      regulatorReference: nullableTrimmed(120),
      jambCode: nullableTrimmed(16, /^[A-Za-z0-9]+$/),
    }),
  },
  tenantColor: { body: z.strictObject({ primaryColor: BrandColour.nullable() }) },
  /** Base64 of at most 256 KB; the bytes are judged in `packages/domain`. */
  tenantLogo: { body: z.strictObject({ base64: LogoBase64 }) },
  tenantProduct: {
    body: z.strictObject({
      entitled: z.boolean(),
      reason: z.string().trim().min(5).max(500),
      /** Revoking only: the institution's slug, typed (Q14). */
      confirmSlug: z.string().trim().max(63).optional(),
    }),
  },
  /** Spec 0050 Q7: whole GB, with a reason as a product has. */
  tenantStorage: {
    body: z.strictObject({ limitGb: z.number().int().min(STORAGE_LIMIT_GB.min).max(STORAGE_LIMIT_GB.max), reason: z.string().trim().min(5).max(500) }),
  },
  audit: { query: auditQuery, response: z.strictObject({ data: z.array(auditRow), page: Page }) },
  auditVerification: {
    response: z.strictObject({
      latest: verificationRun.nullable(),
      recent: z.array(verificationRun),
      /** The newest run that reached a verdict failed: the banner stays until a later run passes (Q6). */
      broken: z.boolean(),
    }),
  },
  startAuditVerification: { response: verificationRun },
  security: {
    query: z.strictObject({ window: z.enum(['24h', '7d', '30d']).optional(), tenantId: z.uuid().optional() }),
    response: z.strictObject({
      window: z.enum(['24h', '7d', '30d']),
      totals: securityLevelCounts,
      events: z.array(z.strictObject({ event: z.string(), level: z.enum(['act', 'watch', 'note']), count: z.number().int(), lastSeenAt: z.iso.datetime() })),
      institutions: z.array(z.strictObject({ institution, ...securityLevelCounts.shape })),
      series: z.array(z.strictObject({ at: z.iso.datetime(), ...securityLevelCounts.shape })),
    }),
  },
  accessReview: {
    response: z.strictObject({
      period: z.string(),
      status: z.enum(['done', 'due', 'overdue']),
      members: z.array(reviewedMember),
      /** What the page saw, sent back when attesting: a change since refuses it (Q15). */
      snapshotHash: z.string(),
      history: z.array(
        z.strictObject({
          id: z.uuid(),
          period: z.string(),
          reviewer: z.strictObject({ id: z.uuid(), name: z.string().nullable() }),
          attestedAt: z.iso.datetime(),
          members: z.number().int(),
          changesNeeded: z.number().int(),
        }),
      ),
    }),
  },
  attestAccessReview: {
    body: z.strictObject({
      snapshotHash: z.string().regex(/^[0-9a-f]{64}$/),
      decisions: z.array(z.strictObject({ memberId: z.uuid(), decision: z.enum(['keep', 'change']), note: z.string().trim().max(500).optional() })).max(500),
    }),
    response: z.strictObject({ period: z.string(), attestedAt: z.iso.datetime() }),
  },
} as const;

export type PlatformTenantList = z.infer<typeof PlatformOps.tenants.response>;
export type PlatformTenantDetail = z.infer<typeof PlatformOps.tenant.response>;
export type PlatformAuditLog = z.infer<typeof PlatformOps.audit.response>;
export type PlatformChainStatus = z.infer<typeof PlatformOps.auditVerification.response>;
export type PlatformSecuritySummary = z.infer<typeof PlatformOps.security.response>;
export type PlatformAccessReview = z.infer<typeof PlatformOps.accessReview.response>;
export type PlatformCreateTenant = z.infer<typeof PlatformOps.createTenant.body>;
export type PlatformProvisioning = z.infer<typeof PlatformOps.provisioning.response>;
/** Spec 0051 Q4, Q16. */
export type PlatformCreateSandbox = z.infer<typeof PlatformOps.createSandbox.body>;
export type PlatformSandbox = z.infer<typeof sandboxView>;
export type PlatformSandboxes = z.infer<typeof PlatformOps.sandbox.response>;
export type PlatformGoLive = z.infer<typeof PlatformOps.goLive.response>;
export type PlatformApproval = z.infer<typeof PlatformOps.approval.response>;
export type PlatformApprovalRequest = z.infer<typeof PlatformOps.requestApproval.body>;
export type PlatformInbox = z.infer<typeof PlatformOps.inbox.response>;
export type PlatformInboxItem = PlatformInbox['items'][number];
/** Spec 0051 Q21: the Imports page, and an institution's imports. */
export type PlatformImports = z.infer<typeof PlatformOps.imports.response>;
export type PlatformImport = PlatformImports['data'][number];
/** Spec 0039 Q12: the Shards page. */
export type PlatformShards = z.infer<typeof PlatformOps.shards.response>;
export type PlatformShardWarning = PlatformShards['warnings'][number];
export type PlatformSuspension = z.infer<typeof suspensionView>;
export type PlatformOffboarding = z.infer<typeof offboardingView>;
export type PlatformTenantExportView = z.infer<typeof exportMirrorView>;
export type PlatformPurgeView = z.infer<typeof purgeView>;
export type PlatformOffboardingReason = z.infer<typeof offboardingReason>;
export type PlatformNotice = z.infer<typeof noticeView>;
export type PlatformIncident = z.infer<typeof incidentView>;
export type PlatformIncidentSummary = z.infer<typeof incidentSummary>;
export type PlatformTenantSummary = z.infer<typeof tenantSummary>;
export type PlatformNoticeSummary = z.infer<typeof noticeSummary>;
export type PlatformNoticeDraft = z.infer<typeof noticeDraft>;
export type PlatformSuspensionReason = z.infer<typeof suspensionReason>;
