# 03 — Domain Model

Entities per bounded context, their key fields, invariants and lifecycles. This is the **logical** model. Physical conventions (naming, IDs, audit columns, RLS) are in [07-data-and-database.md](07-data-and-database.md).

> Every tenant entity implicitly has `id (uuidv7)`, `tenant_id`, `created_at`, `updated_at`, `created_by`, `updated_by` and, where mutable and concurrency-sensitive, `version` (optimistic lock). These aren't repeated below.

---

## 1. Platform (platform DB)

| Entity | Key fields | Notes |
|--------|-----------|-------|
| `Tenant` | slug, legalName, shortName, type (`UNIVERSITY`/`POLYTECHNIC`/`COLLEGE_OF_EDUCATION`), ownership (`FEDERAL`/`STATE`/`PRIVATE`), status, tier (`POOLED`/`DEDICATED`), shardId, region, suspendedReason, offboardingStartedAt, purgeAfter | slug is immutable and becomes the subdomain |
| `Tenant.kind`, `Tenant.sandboxOf` | `INSTITUTION` or `SANDBOX`; a sandbox's institution | [Spec 0051](specs/0051-training-sandbox-and-import-monitor.md) Q2, ADR-044. Set when it's created and **never changed**, by any role (a trigger). One open sandbox per institution, at `<slug>-training`; no institution may take an address that ends that way. A sandbox goes `REQUESTED → PROVISIONING → ACTIVE` (nothing to go live with), follows its institution's suspension and archive, and is `ARCHIVED` when it's closed |
| `TenantSandbox` | a sandbox's own record: what was copied (counts per table) and when, who closed it and when, and when the worker had ended its sessions | Spec 0051 Q19. Each written once. Only when its sessions have ended may it be purged |
| `Tenant.storageLimitBytes` | the most its files may take up; 1 GB unless changed | [Spec 0050](specs/0050-settings-integrations-branding.md) Q7. Part of the plan: only UniVarse changes it, in the console. The institution sees it with its use (`GET /storage`) |
| `TenantDomain` | tenantId, hostname, kind (`SUBDOMAIN`/`CUSTOM`), verificationToken, verifiedAt, tlsStatus | Custom domains are verified by a DNS TXT record |
| `Tenant.template` | the template it was provisioned from, as `polytechnic@3` | [Spec 0034](specs/0034-provisioning.md) Q6. Null for the seed's institutions. Each later setting gets a default per template. From [spec 0041](specs/0041-institution-profiles.md) (P2-S0) the templates are `@2`, each with its institution-type profile; `@3` (2026-12-06) renames one employment status, for new institutions only |
| `TenantRegulatoryProfile` | tenantId, operatingStatus, state, regulatorReference, jambCode, version | [Spec 0033](specs/0033-tenant-registry.md) Q7. The regulator isn't stored: it follows the tenant's type |
| `TenantBranding` | tenantId, primaryColor, logo, logoMime, logoSha256 | [Spec 0033](specs/0033-tenant-registry.md) Q9, Q10. In the platform database, because the console holds no tenant credentials. Public by nature. The institution changes its own too ([spec 0050](specs/0050-settings-integrations-branding.md) Q17): the last save wins, on either side |
| `LetterheadVersion` | status (`DRAFT`/`PUBLISHED`), number, motto, address lines, phones, email, website; once published also the registered name, colour, its own copy of the logo, the template's number, and who published it and when | [spec 0050](specs/0050-settings-integrations-branding.md) Q18, in the tenant's database. One draft at most. Published: numbered 1, 2, 3 with no gaps, and never changed or deleted, by the database |
| `DbServer` | name, region, maxConnections, reservedConnections, secretRef | [Spec 0039](specs/0039-shards-and-migrations.md) Q2: a PostgreSQL server and its connection budget. `secretRef` is the prefix of its URL templates' variable names (`<prefix>_APP_URL`, `<prefix>_MIGRATOR_URL`), never a URL |
| `Shard` | name, kind (`POOL`/`DEDICATED`), secretRef, region, server, database, capacity, poolSize, status (`READY`/`ACTIVE`/`MAINTENANCE`/`RETIRED`), statusChangedAt | Spec 0039 Q3: the connection string lives in the environment, not the DB. A dedicated database's name is `univarse_t_` and 12 lower-case letters or digits. `isActive` is retired, unused until a later release drops it. **Placement** (Q7, PR C): an institution goes only onto an `ACTIVE` shard with room (a pool up to its `capacity` of institutions not purged; a dedicated database one, ever), and its `tier` is the shard's kind, both held by the `tenant_place` trigger for the runtime roles. A `READY` database becomes `ACTIVE` only when the console's create request claims it (`claim_ready_shard()`) |
| `MigrationRun` | jobId, commit, shard (none for the platform), database, status (`RUNNING`/`SUCCEEDED`/`FAILED`), startedAt, finishedAt, applied, lastMigration, errorCode | Spec 0039 Q8: one database's run per migrate job. It ends once (a trigger) and is never deleted; its error is a fixed code (`unreachable`, `no_credentials`, `migrate_failed`, `rls_failed`, `unexpected`), never a message |
| `ShardHealth` | shard, checkedAt, ok, latencyMs, lastSuccessAt, errorCode | Spec 0039 Q11: the worker's last check of a shard (`SELECT 1` and its latency), once a minute, a shard in maintenance included. Its error is a fixed code (`unreachable`, `timeout`, `no_credentials`, `unexpected`). The console reads it: it has no tenant credential |
| `PriceBook`, `Plan`, `Subscription`, `BillingContract`, `BillableCount`, `PlatformInvoice`, `PlatformCreditNote`, `PlatformPayment`, `BillingHold` | a price book's version, effectiveFrom (a session's start), rates per product and bundle in kobo, volume bands, minimum fee; a subscription's tenant, plan and products; a count's tenant, semester, product and number (no names); an invoice's lines, price-book version, VAT and total in kobo | Platform revenue only ([spec 0030](specs/0030-institution-billing.md)): billed per semester in arrears. Invoices, credit notes and payments are **append-only**; a correction is a credit note. A billing hold blocks new admission cycles and registrations only, never sign-in or records |
| `PlatformUser`, `PlatformSession`, `PlatformMfaFactor`, `PlatformRecoveryCode`, `PlatformMfaChallenge`, `PlatformOneTimeCode`, `PlatformKnownDevice`, `PlatformMailOutbox` | email, role (`OWNER`/`SUPER_ADMIN`/`SUPPORT`/`FINANCE`/`READ_ONLY`), active, lockout; a session's state (enrolment-only, step-up time); the TOTP secret under the console's own Transit key ([spec 0028](specs/0028-console-identity.md)) | Never stored in tenant DBs. Only the platform API reads them |
| `PlatformAuditVerification`, `PlatformSecurityEventRollup`, `PlatformAccessReview` | [Spec 0031](specs/0031-seeing-what-happened.md): a run of the audit chain's verification, with the head it saw; security events as per-minute counts, with no person, address or detail; and one attested access review a month, kept as it was attested. |
| `ProvisioningJob`, `ProvisioningStep` | a job's tenant (one each), template and version, the products to entitle, status (`QUEUED`/`RUNNING`/`FAILED`/`DONE`), who asked and their idempotency key, the sealed invite and its masked address, the failed step and its fixed code; a step's status, attempts and fixed error code | [Spec 0034](specs/0034-provisioning.md). The system of record: BullMQ only schedules. Each of the eight steps is idempotent, and a resumed job starts at the first step not done. The invite is sealed for the worker only and wiped by the invite step |
| `TenantProfileAssignment` | tenantId, template and version, the content hash (SHA-256 of the profile's canonical JSON), source (`PROVISIONING`/`SEED`/`BACKFILL`), status (`PENDING`/`ASSIGNED`/`FAILED`), a fixed error code, assignedAt | [Spec 0041](specs/0041-institution-profiles.md) Q6. Exactly which profile an institution was given: one row per institution and version, `ASSIGNED` only once its snapshot (`InstitutionProfile`, §3) has committed with the same hash. What was assigned never changes, and an `ASSIGNED` row never changes (a trigger). The worker writes it; the seed only asks (`PENDING`, `SEED`); the console reads it |
| `TenantDpa`, `TenantOnboarding` | the DPA's version, date signed and reference, who recorded it; when the institution's first administrator was ready (activated, with an authenticator); for a training sandbox, how many real people have signed in and when an administrator and anyone else first had: counts and dates, never who (spec 0051) | [Spec 0034](specs/0034-provisioning.md) Q9, Q10: two items of the go-live checklist. No personal data. S11 extends the DPA record into the NDPA registers |
| `PlatformApproval` | the kind, the payload (ids and choices) and its SHA-256, the member it names, the reason, the status (`PENDING`/`APPROVED`/`REJECTED`/`EXPIRED`/`CANCELLED`/`EXECUTED`/`FAILED`), who asked and who decided, when it expires, a fixed failure code | [Spec 0037](specs/0037-approvals-suspension-notices.md) (E4). One engine for every two-person action. The approver isn't the requester or the person named, sends back the hash they were shown, and decides once before the expiry; the stored payload runs in the approval's own transaction. The payload never changes and the status moves forward once (a trigger, for every role). A `PENDING` request past its expiry reads as `EXPIRED` |
| `PlatformTenantSuspension` | the institution, the reason (a fixed list: a security incident, a regulator's order, the contract ended, the institution asked, other), a staff-only note, the status it had, who suspended it and when, who resumed it and when, when the worker ended its sessions and how many | [Spec 0037](specs/0037-approvals-suspension-notices.md) Q6, Q7. One person suspends, with step-up; the tenant goes `SUSPENDED` and every request there is 423. The row is the worker's job: it ends every session at the institution and records that; a resume waits for it and returns the status it had. The record never changes, a resume and the session ending are each written once (a trigger), and one is open per institution |
| `PlatformTenantOffboarding` | the institution, the reason (the contract ended, the institution asked, a regulator's order, other), a staff-only note, the status it had, who started it and when, the window's first and current end, a cancellation, the archive, the archive's session ending, one extension with its reason | [Spec 0038](specs/0038-offboarding-and-purge.md) Q2–Q6. One open per institution. Starting sets the tenant `OFFBOARDING`; the worker archives it after the last day (Nigerian time) and ends its sessions; a cancel within the window returns the status it had; an archive gets 14 more days, once. The record never changes (a trigger) |
| `PlatformOffboardingWarning` | the offboarding, the round (the first window or the extension), the days left (60, 45, 30, 14, 7, 1; or 14, 7, 1), how many IT Admins were found and emailed, when | Spec 0038 Q4. Once per round and day; written before its emails, which name it, so a retry sends none twice. Counts only (ADR-035) |
| `PlatformTenantExport` | the institution's export id and the institution, its state, when it was asked for, ready, failed and deleted, its size, and its counts of tables, rows and files | [Spec 0038](specs/0038-offboarding-and-purge.md) Q-B7. The platform's mirror of `DataExport`, written by the worker only; never the passphrase, the archive's key or its content. The console reads it |
| `PlatformTenantImport` | the institution's import id and the institution, its importer, its state, when it started, last changed and ended, its counts (rows, to create, created, already there, skipped, in error), its batches and how many are written, and the fixed code it failed with | [Spec 0043](specs/0043-import-framework.md) Q16, [spec 0051](specs/0051-training-sandbox-and-import-monitor.md) Q22. The worker's copy; the console only reads it. Never a row, a value or the file's name. `changedAt` is the import's own time (an ended one's is when it ended); `updatedAt` is when it was copied |
| `PlatformTenantPurge` | the institution, the `tenant.purge` approval it used (or solo, with the owner's reason; `sandbox` when one person was enough because it's a training sandbox, which the database checks), when it began, then each step's time and facts: the shred ledger's op (keys), rows per tenant table, objects per bucket, platform rows per table, and the certificate with its SHA-256 | [Spec 0038](specs/0038-offboarding-and-purge.md) Q9–Q13. One per institution; an approval used once. Written only by the host's purge job (the migrator); each step once and only after the one before it (a check and a trigger); who authorised it never changes. The tenant keeps `purgedAt` and the certificate's hash as its tombstone |
| `PlatformNotice` | the kind (`ANNOUNCEMENT`/`MAINTENANCE`/`RELEASE_NOTE`), the title and body (plain text), the audience (every institution, chosen ones, or a release ring), a maintenance window, the status (`DRAFT`/`PUBLISHED`/`WITHDRAWN`), who wrote, published and withdrew it, until when it shows | [Spec 0037](specs/0037-approvals-suspension-notices.md) Q9. A draft may be edited; publishing checks it again and fixes it for good (a trigger): a correction is a new notice. Shown only as text (T34) |
| `PlatformNoticeDelivery` | the notice and one institution it reached, when it was withdrawn there, and the delivery log's counts: IT Admins found, emails queued, sent and failed, banners dismissed | Spec 0037 Q9–Q11. Written once, when the notice is published (its audience never moves); its arrival and withdrawal reach the tenant API's cache. Counts only: no address, name or user id (ADR-035) |
| `NoticeDismissal` (tenant) | the person, the notice, when | Spec 0037 Q10. A person hid a banner for themselves; never changed or removed |
| `DataExport` (tenant) | who asked and when, the **state** (`REQUESTED` → `BUILDING` → `READY` → `EXPIRED`, or `FAILED`), the passphrase sealed under the institution's key while it's needed, the build's lease and attempts, then the archive's key, size, SHA-256 and counts, when it's kept until | [Spec 0038](specs/0038-offboarding-and-purge.md) Q7, Q8. One open per institution, one a day (a failed one doesn't count). Its steps only go forward and who asked never changes (a trigger); the passphrase is wiped once the archive is sealed or the export fails; never deleted by the app (a purge removes the institution) |
| `PlatformIncident` | the title, severity (SEV1 to SEV4), whom it affects (every institution or chosen ones), the status (`INVESTIGATING`/`IDENTIFIED`/`MONITORING`/`RESOLVED`), whether personal data may be involved (yes, no, not yet known), when it started, when we became aware, when it was resolved, and the staff-only follow-up | [Spec 0037](specs/0037-approvals-suspension-notices.md) Q13. Its opening never changes; resolved is final (a recurrence is a new incident), but for the follow-up. When personal data may be involved, the 72-hour clock runs from awareness (docs/16 §8) |
| `PlatformIncidentUpdate` | the incident, its status, severity and personal-data flag then, the public text, an optional internal note, who posted it and when | Spec 0037 Q13. The timeline: append-only for every role (a trigger). The public text goes to the affected institutions; the internal note never leaves the console (the tenant API's role can't read it) |
| `PlatformIncidentTenant` | the incident and one institution it affects | Spec 0037 Q14. Decided when it's opened; each update moves it forward, so the institution's banner changes at once |
| `MigrationRun` | shardId, status, log | Resumable, idempotent (S8) |
| `TenantProduct` | tenantId, product, entitled, enabled, updatedBy | Product suite (ADR-020, [spec 0003](specs/0003-product-entitlements.md)). Active = entitled AND enabled. `core` is always active. The platform writes `entitled` and the institution's IT Admin switches `enabled`. A DB CHECK enforces enabled ⇒ entitled |
| `TenantDataKey` | tenantId, version, status (`ACTIVE`/`RETIRED`/`DESTROYED`), kekId, wrappedDek | Envelope encryption ([spec 0006](specs/0006-envelope-encryption.md)). At most one ACTIVE per tenant. Never deleted; destroying erases the wrap (crypto-shredding). Changes are platform-audited |
| `KeyReencryption` | tenantId (one row), reason (`ROTATION`/`LEGACY_V1`), requestedAt, completedAt, rowsReencrypted, leaseUntil | A tenant's pending key sweep ([spec 0006](specs/0006-envelope-encryption.md) E7, E9), claimed by the worker under a lease. Re-requested in place |
| `KeyDestruction` | op (the host protocol's operation id), tenantId, kind (`TENANT`/`RETIRED`), versions, reason, destroyedAt, auditSeq | One row per accepted key destruction, written in its own transaction with its platform audit event ([spec 0020](specs/0020-local-backups-and-shred-ledger.md) D8, D14). The database's evidence that a destruction committed; a repeat of the op is a no-op. Append-only |
| `TenantFeature` | tenantId, flag, enabled | |
| `PlatformAnnouncement`, `PlatformTicket`, `PlatformTicketMessage` | | Tenant admins ↔ UniVarse support |
| `PlatformAuditEvent` | actor, action, tenantId?, metadata, ip, prevHash, hash | Hash-chained |

**Contact change** (`platform_contact_change`, [spec 0032](specs/0032-contact-details.md)): one change of a member's address. `PENDING` → `CONFIRMED` → optionally `UNDONE`, or `REPLACED` by a newer request. Kind `SELF`, `ADMIN` or `COMMAND`. The row stays; its addresses and codes are blanked (Q12). `platform_user.email_verified_at` says the address is proven, and `password_reset_required` that an undo has left the password unusable. Institutions' users have the same in `contact_change`, under forced RLS, with addresses in field encryption and keyed hashes to find them by; `user_account` has the same two columns.

## 2. Identity & access

| Entity | Key fields | Invariants |
|--------|-----------|-----------|
| `User` | email?, phone?, username (matric no./staff no./application no.), passwordHash (argon2id), status (`PENDING_ACTIVATION`/`ACTIVE`/`LOCKED`/`DISABLED`), displayName, lastLoginAt | Unique `(tenant_id, lower(email))` and `(tenant_id, username)` |
| `MfaFactor` | userId, type (`TOTP`/`WEBAUTHN`/`RECOVERY_CODES`), secretEnc, label, lastUsedAt | Secrets encrypted with envelope encryption |
| `Session` | idHash, userId, createdAt, lastSeenAt, idleExpiresAt, absoluteExpiresAt, mfaAt, ip, userAgent, revokedAt | Stored hashed |
| `Role` | key, name, isSystem, permissions[], grantableAt[] (the scopes it may be granted at), directGrant, grantableUnitKinds[] ([spec 0044](specs/0044-staff.md) Q14, Q16) | System roles are seeded. Tenants may create custom roles from the permission catalog |
| `RoleAssignment` | userId, roleId, scopeType (`INSTITUTION`/`ORG_UNIT`/`PROGRAMME`/`COHORT`/`COURSE_OFFERING`/`HOSTEL`), scopeId, validFrom, validTo, grantedBy, reason | Temporal (acting HOD, tenure). Granting is audited and needs step-up. `scopeId` is null exactly when the scope is `INSTITUTION` (a database CHECK, [spec 0018](specs/0018-policy-service.md)) |
| `ActivationToken`, `PasswordResetToken` | tokenHash, userId, channel, expiresAt, usedAt | Single-use, ≤ 30 min |
| `LoginAttempt` | username, ip, success, reason | For lockout and threat detection |

**System roles** (seed): `INSTITUTION_ADMIN`, `REGISTRAR`, `EXAMS_RECORDS_OFFICER`, `ADMISSIONS_OFFICER`, `BURSAR`, `BURSARY_OFFICER`, `DEAN`, `HOD`, `PROGRAMME_COORDINATOR`, `LEVEL_ADVISER`, `LECTURER`, `STUDENT_AFFAIRS_OFFICER`, `HOSTEL_OFFICER`, `LIBRARIAN`, `CLEARANCE_OFFICER`, `MANAGEMENT_VIEWER`, `HELPDESK_AGENT`, `STUDENT`, `APPLICANT`.

## 3. Organization

Planned in [spec 0040](specs/0040-phase-2-institution-setup.md) (Phase 2), from the owner's guidance documents. `OrgUnit` and its root exist today; the rest is built slice by slice. Rank, office and governance membership are separate things: a Chief Lecturer (rank) may be HOD (office) and sit on the Academic Board (membership).

| Entity | Key fields | Notes |
|--------|-----------|-------|
| `InstitutionProfile` | template and version, content hash, the profile (`jsonb`: unit types and their hierarchy rules; qualifications with their family, award type, level labels and regulators; the semesters a session holds; staff categories, cadres and ranks, employment types and statuses; offices; governance bodies with their kind and function; approval chains; period and window types; regulators), source, assignedAt | **Built in P2-S0** ([spec 0041](specs/0041-institution-profiles.md) Q4, ADR-039). The snapshot of the institution-type profile the institution was assigned, in its own database: **append-only**, one row per template version. Each later slice projects its part into its own editable tables (S1 the unit types, S3 the staff catalogues, …), in SQL for institutions already live; the institution's edits live there, never here. Keys are stable lower-case `snake_case` with each type's own names (Q3). No code branches on the type (a lint rule, Q10) |
| `UnitType` (`org_unit_type`) | key (never changes), name (the institution's own word: "School" or "Faculty"), kind (`ACADEMIC`/`ADMINISTRATIVE`/`RESEARCH`, never changes), sortOrder, status (`ACTIVE`/`ARCHIVED`), version; its rules (`UnitTypeRule`: the types it may contain) | **Built in P2-S1** ([spec 0042](specs/0042-org-tree.md) Q1, Q2). Projected from the institution's profile snapshot once (by migration for institutions live before, at the profile's assignment for new ones; Q-A4: only into an institution with none), then the institution's own: renamed, extended, archived, never deleted. A changed rule applies to new placements and moves only |
| `OrgUnit` | code? (unique among every code ever used; optional until assigned), name, description?, typeId (null exactly for the root), parentId, path (materialised), state (`ACTIVE`/`INACTIVE`/`ARCHIVED`), codeLockedAt?, version | **Built in P2-S1** (spec 0042 Q3–Q11). One parent (except the root); never its own ancestor; a child's type is one its parent's may contain (the root takes every type); an inactive or archived unit takes no new child; archiving is leaf first; **never deleted** (Q5). The root is the institution: no type, not moved or archived, shown with the institution's legal name (Q-A1). The `path` gives the `ORG_UNIT` scope (Q13). A code used in an issued identifier is locked (Q9): changed with a date, never corrected, the old one reserved for ever. The old `kind`, `type` and `status` columns stay, written with values the earlier images read, until the contract release (Q16) |
| `OrgUnitCode` | code, unitId | Every code the institution has used. A correction releases the old one; a locked unit's stay for ever (Q8, Q9) |
| `OrgUnitChange` | unitId, kind (`CREATED`/`RENAMED`/`DESCRIBED`/`RETYPED`/`MOVED`/`CODE_CHANGED`/`CODE_CORRECTED`/`DEACTIVATED`/`ARCHIVED`/`REACTIVATED`), the unit's state after it (code, name, description, typeId, parentId, state), effectiveFrom (a date, today or earlier), actorId, reason | **Built in P2-S1** (Q6, Q7). Append-only. "As at a date" is each unit's last change effective on or before it |
| `StaffProfile` | userId, staffNumber, title?, surname, firstName, otherNames?, categoryId?, cadreId?, rankId?, gradeId?, employmentTypeId?, statusId, primaryUnitId, lastInvitedAt?, version | **Built in P2-S3 PR A** ([spec 0044](specs/0044-staff.md) Q4–Q8): its account is made with it, `PENDING_ACTIVATION`, no password, the staff number as username; a corrected number is never reused (`StaffNumber`). Its fields' history is `StaffChange` (field, before, after, effectiveOn, recordedAt, actor, reason), read "as at" a day; its units are `StaffUnit` rows (one open primary, joint ones beside it, each with its start and a write-once end). The cached columns are each field as at today. | Employment type (permanent, contract, part-time, adjunct, visiting, …) and status (active, on leave, retired, …) are separate (spec 0040 Q7) |
| `StaffCategory`, `StaffCadre`, `StaffRank`, `StaffGrade` | per-institution catalogues seeded by the profile: a cadre's ranks in order | **Built in P2-S3 PR A**, with `EmploymentType` and `EmploymentStatus` (each status with its class and finality, Q5). Projected from the profile once, group by group, only into an institution with none of a group; keys never change; archived, never deleted.  E.g. lecturer cadre: … Senior Lecturer → Associate Professor/Reader → Professor (university); … Principal Lecturer → Chief Lecturer (polytechnic) `[VERIFY]` per the institution's Scheme of Service |
| `Office` | key, name (HOD, Dean, Provost, Director, Programme Coordinator, Level Coordinator…), the role it grants, its scope kind (unit or programme) | An office is authority, not a rank. **Built in P2-S3 PR A** (Q11, Q15): scope `INSTITUTION` or `UNIT` (fixed once made), single holder or not, the unit types it's held in (`OfficeUnitType`), its role set by key defaults (never by title) and changed only by someone who may grant roles; no office grants a role that grants roles. **An office held on a programme** (P2-S4, [spec 0047](specs/0047-programmes-and-courses.md) Q26) is stored as a `UNIT` office with `onProgramme` and no unit types, so the release before can still read it. Programme Coordinator is the only one; Level Coordinator and Course Adviser wait for Phase 4's `COHORT` |
| `Appointment` | staffId, officeId, scopeId (unit or programme), from, to?, acting?, by, reason | Grants the office's role for its dates, scoped (an appointment as HOD → `ORG_UNIT` on that department). Ends on its date (T41). Audited, step-up. **Built in P2-S3 PR A** (Q12, Q13): startsOn, endsOn?, endedAt? (ended "now"), cancelledAt?, acting, coversAppointmentId?; its changes are `AppointmentChange` (made, ended, extended, cancelled, with both times). Its grant rows (`role_assignment.appointment_id`) are brought in line with its periods by one function on every change; a row is never rewritten, only revoked once with `revoked_at` (recorded) and `revoked_effective_at` (from when). **On a programme** (P2-S4): `programmeId` in place of the unit, its grant at `PROGRAMME` on that programme; closing the programme ends it |
| `GovernanceBody`, `GovernanceMembership` | Governing Council, Senate or Academic Board, Faculty Board, committees; a member's position (chair, secretary, member) and dates | Decision-making bodies, not levels of the tree. Approval chains name them (Q5). **Built in P2-S3 PR A** (spec 0044 Q17): a body's kind, function and scope (a unit board's memberships name their unit); a membership's end is written once. A membership grants nothing |
| `AccountHold` | userId, reason (`EMPLOYMENT_SUSPENDED`/`EMPLOYMENT_SEPARATED`/`ADMINISTRATIVE`), effectiveOn?, placedAt/By, restoreTo, liftedAt/By?, liftReason? | **Built in P2-S3 PR A** (spec 0044 Q5): an account is `DISABLED` while any hold is unlifted; the first hold records the status to restore and later ones inherit it, so a `LOCKED` account comes back `LOCKED`. No new account status |
| `StaffEmailChange` | staffId, newEmail, state (`HELD`/`APPROVED`/`REJECTED`), requestedBy/At, decidedBy/At | **Built in P2-S3 PR A** (spec 0044 Q10): an unactivated account bearing authority changes its email only when a second person approves |

## 4. Curriculum

Qualifications, programmes, accreditation, courses and equivalences are Core's `catalogue` module ([ADR-041](19-decision-log.md)); curricula are Academics'. **All of them are built** (P2-S4, [spec 0047](specs/0047-programmes-and-courses.md): programmes and accreditation in PR A, courses and equivalences in PR B).

| Entity | Key fields | Invariants |
|--------|-----------|-----------|
| `Qualification` | key (`bsc`, `beng`, `msc`, `phd`, `nd`, `hnd`, `nid`, `nce`, `bed`, `pgde`…), abbreviation, name, family, award, level labels in order (`QualificationLevel`), regulators, offered, version | **Built** (Q3): projected from the profile once, only into an institution with none, then its own to edit. Its family and award are fixed once a programme uses it (a trigger); turning one on needs a reason. Per institution, from its profile. A dual-mandate college holds NCE and degree qualifications side by side (spec 0040 Q8). Rules are chosen by the qualification, never by the tenant (Q10) |
| `EntryMode`, `CourseLevel`, `CourseTag`, `TeachingSubject` | key (never changes), name, sortOrder, status, version; an entry mode's families; a teaching subject's code and unit | **Built** (Q4, Q12, Q16): the institution's own lists, the first three seeded from its qualifications' families, never its type. Archived, never deleted. HND Admission is for HNDs only, and Direct Entry never for one |
| `Programme` | code?, name, description?, qualificationId, studyMode (`FULL_TIME`/`PART_TIME`/`SANDWICH`/`DISTANCE`), ownerId, normal, minimum and maximum semesters, graduationUnits?, firstSession?, status (`PLANNED`/`ACTIVE`/`PHASING_OUT`/`CLOSED`), codeLockedAt?, version | **Built** (Q5 to Q10). One award, in one discipline, studied one way: two that aren't closed can't share all three. One owner, an academic or research unit (a faculty may own one), and optional participants with no authority (`ProgrammeParticipant`). Durations per programme, never assumed. **Never deleted** |
| `ProgrammeCode` | code, programmeId | Every programme code the institution has used (Q6), as `OrgUnitCode` |
| `ProgrammeEntryRoute` | programmeId, entryModeId, entryLevel, durationSemesters | **Built** (Q9): where a mode enters, and how long is left from there. Who qualifies is Phase 3's |
| `ProgrammeOption` | programmeId, name? and code?, or firstSubjectId, secondSubjectId? and doubleMajor; sortOrder, status | **Built** (Q12): an NCE programme takes only subject combinations, every other only named options. Archived, never deleted |
| `ProgrammeProgression` | fromProgrammeId (ND), toProgrammeId (HND), conditions? | **Built** (Q13): a formal link whose conditions staff read; it admits and promotes no one |
| `ProgrammeChange` | programmeId, kinds[], the programme's state after it (its parts included), effectiveFrom (today or earlier), actorId, reason? | **Built** (Q11). Append-only, in date order. "As at a date" is the last change effective on or before it |
| `AccreditationRecord` | programmeId? (none: the institution itself), regulator (`nuc`/`nbte`/`ncce`), decision (`APPROVED_TO_RUN`/`FULL`/`INTERIM`/`DENIED`/`WITHDRAWN` `[VERIFY]`), decidedOn, reference?, validFrom?, validTo?, reviewOn?; voided at, by and why | **Built** (Q14, T47): never edited, voided once (a trigger). **No accreditation status is stored:** the standing is worked out for a day. Full accreditation management later. External approval is never internal approval |
| `Course` | code (`CSC 201`), title, description?, creditUnits (0 to 60), levelId?, usualSemester?, ownerId, tags (`CourseTagLink`), contact hours by component, per week or per semester (`CourseContactHours`: theory, tutorial, practical, workshop, laboratory, studio, fieldwork), status (`ACTIVE`/`RETIRED`), codeLockedAt?, version | **Built** (Q15 to Q18). Unique `(tenant, code)`, retired ones included, and stored in one form. The code is locked once a record depends on it (a trigger). The owner is any active unit but the root, an administrative one too. Tags, not one category, and never core or elective: that's the curriculum's, since one course is core in one programme and elective in another (Q16). Unit changes only affect **future** offerings. **Never deleted** |
| `CourseChange` | courseId, kinds[], the course's state after it (its tags and hours included), effectiveFrom, actorId, reason? | **Built** (Q18). Append-only, as `ProgrammeChange` |
| `CourseEquivalence` | the courses on each side (`CourseEquivalenceCourse`: `PASSED` or `COUNTS_AS`), oneWay, appliesFrom (session), endsFrom?, the programmes it's limited to (`CourseEquivalenceProgramme`), status (`PROPOSED` → `APPROVED`, `REJECTED` or `WITHDRAWN`), version | **Built** (Q19, Q20). An explicit, approved decision; never inferred from similar names (T45). One side is a single course. Its terms never change once proposed, and it ends once (triggers) |
| `CourseEquivalenceDecision` | equivalenceId, kind (`APPROVAL`/`END`), endsFrom?, reason, proposedBy/At; status, decidedBy/At, the academic body, its date and reference, or the rejection's reason | **Built** (Q20). What was asked for and what became of it. The proposer never decides (a check); one waits at a time; a decision is made once |
| `CurriculumVersion` | programmeId, label (`2025.1`, unique per programme), cohort (`2025/2026`, the first it applies to), edition?, notes?, copiedFromId?, status (`DRAFT`/`IN_REVIEW`/`RETURNED`/`REJECTED`/`APPROVED`/`PUBLISHED`), submittedAt?, publishedAt?, version | **Built** ([spec 0048](specs/0048-curricula.md) PR A, Q3 to Q7). Applies from its cohort until a newer version is published (Q4); one published version per programme and cohort. Its contents change only while it's a draft or returned, and a published one never changes (database triggers, T40); a change is a new draft copied from it. Only a draft never submitted is deleted. Students are pinned to their cohort's version (Phase 4) |
| `CurriculumEntry` | versionId, courseId, level (its position in the qualification's labels), period (semester 1 to 3, or a special period's type), kind (`COMPULSORY`/`REQUIRED`/`ELECTIVE`), groupKey?, optionIds, and on publishing the course's code, title and units | **Built** (Q8 to Q10). A course once per version; an elective, and only an elective, is in a group. Units are the catalogue's, kept when published |
| `CurriculumGroup` | versionId, key, name, level, period, min/max courses, min/max units (at least one), optionIds | **Built** (Q11, Q12). A course every student takes is compulsory, never a mandatory pick in a group |
| `CurriculumRule` | versionId, courseId (one of the version's), kind (`PREREQUISITE`/`COREQUISITE`), condition (passed; taken; one of; units passed; a level completed; `ALL`/`ANY`, three deep) | **Built** (Q13). One of each kind per course; no prerequisite cycles. Evaluated by a pure function in `packages/domain` |
| `CurriculumRequirement` | versionId, kind (`SIWES`/`TEACHING_PRACTICE`/`PROJECT`/`PRACTICAL`), level, period, duration (weeks or months, as stated)?, courseId?, conditions? | **Built** (Q14). Configuration only in Phase 2; the operations come later |
| `ApprovalChain`, `ApprovalStage` | key (`curriculum`), version; stages: position, holderKind (`OFFICE`/`BODY`), holderKey, enabled | **Built** ([spec 0048](specs/0048-curricula.md) PR B, Q16). Projected from the institution's profile; 1 to 8 stages, a holder once, at least one on. Changing it applies to later submissions only |
| `CurriculumSubmission` | versionId, number, submittedBy, submittedAt, stages (the chain as it was), stage (where it waits), status (`OPEN`/`APPROVED`/`RETURNED`/`REJECTED`/`WITHDRAWN`), closedAt? | **Built** (Q17, Q18). One open per version. A returned version's next submission starts again at the first stage |
| `CurriculumDecision` | submissionId, stage, kind (`APPROVED`/`RETURNED`/`REJECTED`), decidedBy, decidedAt, comment?, bodyDecidedOn?, bodyReference? | **Built**, append-only. The database refuses a decision by the submitter, a second stage by one person, and any stage but the waiting one (T48). Documents come with PR D2 (B1) |
| `CurriculumRegulatorDecision` | versionId, regulator, outcome (`APPROVED`/`APPROVED_WITH_CONDITIONS`/`NOT_APPROVED`), decidedOn, reference?, conditions?, recordedBy, recordedAt | **Built**, append-only (Q20). Never a stage: internal approval never stands in for it, nor it for internal approval |
| `CurriculumDocument` | versionId, decisionId? or regulatorDecisionId? (exactly one), fileId, position (0 to 4) | **Built** ([spec 0048](specs/0048-curricula.md) PR D2a), append-only. A file is linked once; its parent belongs to the same version (a trigger). The file is held by the files module: hidden from its uploader's Documents and never deleted while held. Read only by the version's detailed readers (D2a.4). |

## 5. Academic calendar

| Entity | Key fields | Invariants |
|--------|-----------|-----------|
| `AcademicSession` | name (`2025/2026`), startDay, endDay, status (`DRAFT`/`SCHEDULED`/`ACTIVE`/`COMPLETED`/`ARCHIVED`), scheduledAt, activatedAt (and by), completedAt, archivedAt | At most one `ACTIVE` per tenant; sessions don't overlap; the name is fixed once scheduled; moves only forward; only a draft is deleted (all held by the database, spec 0049 Q3) |
| `CalendarPeriodType`, `CalendarWindowType` | key, name, status, sort order; a window type's `needsPeriod` (a special period type, fixed once added) | Projected from the profile (spec 0049 Q8); `semester` is every institution's and is never archived |
| `AcademicPeriod` | sessionId, typeKey (`semester` or a special period type), number? (a semester's, 1 to 3), name, startDay, endDay, status (`SCHEDULED`/`ACTIVE`/`COMPLETED`, a semester's only) | At most one `ACTIVE` semester per tenant, inside the active session. Special periods (a SIWES period) aren't forced into a semester. Later sections' `semesterId` is a period of kind `SEMESTER` |
| `CalendarWindow` | typeKey (the institution's window type: course registration, fee payment, score entry, SIWES application…), sessionId, periodId?, opensAt, closesAt. Its state (upcoming, open, closed) is computed from the server's clock, never stored (spec 0049 Q9). One per type and period, or per session without a period; an opened one is kept (closed, not deleted) | Stored UTC; defined, displayed and judged in `Africa/Lagos` on server time only (T44) |
| `CalendarWindowOverride` | windowId, unitId or programmeId, opensAt, closesAt, reason, by | One per window and scope. Precedence: the programme's, then the nearest unit's above its owner (department, then school or faculty, up the tree), then the window (spec 0049 Q12). Overrides only their own window. Which window applies is computed and shown with what decided |
| `CalendarWindowChange` | windowId, overrideId?, kind (`CREATED`/`CHANGED`/`CLOSED`/`DELETED`/`OVERRIDE_SET`/`OVERRIDE_REMOVED`), the scope, old and new times, reason?, by, at | Append-only (spec 0049 Q10): a window's history, kept after it's deleted |
| `RolloverRun` | source session (the active one, or none), target name and session, the dry run's report and its digest, status (`DRY_RUN`/`CONFIRMED`/`RUNNING`/`AWAITING_ACTIVATION`/`DONE`/`PARTIAL`/`FAILED`/`CANCELLED`), the creation and confirmation keys, who started, confirmed and confirmed the activation (and when), whose authority it runs with, failure and the operation that failed, the worker's lease | Dry run first; confirmed with step-up and the digest shown; one open run per institution; paused before activation, which needs its own stepped-up confirmation; resumable without repeating done operations; moves only forward; every step audited ([spec 0049](specs/0049-calendar-and-rollover.md) Q15–Q19, B1–B11) |
| `RolloverOperation` | run, key (`prepare`, `check`, `activate`), place, status (`PENDING`/`DONE`/`FAILED`), result (counts, dates and names), failure, doneAt | Registered with a place (Phase 4 adds student operations between check and activate); each runs in its own transaction; done is final |

## 6. Admissions

| Entity | Key fields |
|--------|-----------|
| `AdmissionCycle` | sessionId, name, entryModes[], formFeeItemId, status (`DRAFT`/`OPEN`/`SCREENING`/`OFFERS`/`CLOSED`), aggregateFormula (config), quotaPolicy (config) |
| `Applicant` | userId, surname, firstName, otherNames, dob, sex, stateOfOrigin, lga, nationality, phone, email, photoFileId |
| `Application` | cycleId, applicantId, applicationNumber, entryMode, jambRegNumber, utmeScore, utmeSubjects[], firstChoiceProgrammeId, secondChoiceProgrammeId?, status, submittedAt |
| `OlevelSitting` / `OlevelGrade` | examBody (`WAEC`/`NECO`/`NABTEB`/`GCE`), examYear, examNumber, scratchCardRef?, subjects+grades, verificationStatus |
| `DirectEntryQualification` | type (`A_LEVEL`/`ND`/`NCE`/`IJMB`/`JUPEB`/`DEGREE`), institution, grade/CGPA, fileId |
| `ScreeningScore` | applicationId, component (`POST_UTME`/`INTERVIEW`/`OLEVEL_POINTS`), score, source (`IMPORT`/`MANUAL`) |
| `MeritList`, `MeritListEntry` | cycleId, programmeId, quotaCategory (`MERIT`/`CATCHMENT`/`ELDS`/`DISCRETIONARY`), rank, aggregate, decision |
| `AdmissionOffer` | applicationId, programmeId, entryLevel, status, offeredAt, acceptBy, acceptedAt, capsStatus |
| `DocumentVerification` | applicationId, documentType, fileId, status, officerId, comment |

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> SUBMITTED: submit (form fee paid)
  SUBMITTED --> SCREENING: cycle enters screening
  SCREENING --> RECOMMENDED: on merit list
  SCREENING --> NOT_ADMITTED
  RECOMMENDED --> OFFERED: offer issued (CAPS approved)
  OFFERED --> ACCEPTED: acceptance fee paid
  OFFERED --> DECLINED
  OFFERED --> LAPSED: acceptBy passed
  ACCEPTED --> VERIFIED: documents verified (physical/online screening)
  VERIFIED --> ENROLLED: student record + matric no. created
  ACCEPTED --> REVOKED: verification failed / fraud
  VERIFIED --> REVOKED
```

## 7. Student records

| Entity | Key fields | Invariants |
|--------|-----------|-----------|
| `Student` | userId, matricNumber, applicationId?, programmeId, curriculumVersionId, gradingSchemeId, cohortSessionId, entryMode, entryLevel, currentLevel, status, academicStanding, expectedGraduationSessionId, isSpillover | matricNumber unique per tenant and **immutable** except by audited correction. gradingSchemeId is pinned at enrolment |
| `StudentPersonal` | studentId, dob, sex, stateOfOrigin, lga, address, nextOfKin, disability?, ninEnc?, bloodGroup? | Restricted access (sensitive) |
| `StudentStatusChange` | studentId, from, to, reason, effectiveFrom, effectiveTo?, approvedBy, documentFileId | Append-only history |
| `ProgrammeTransfer` | studentId, fromProgrammeId, toProgrammeId, creditedCourses[], status, approvals | |

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: enrolled
  ACTIVE --> DEFERRED
  DEFERRED --> ACTIVE
  ACTIVE --> SUSPENDED
  SUSPENDED --> ACTIVE
  ACTIVE --> RUSTICATED
  RUSTICATED --> ACTIVE: period served
  ACTIVE --> WITHDRAWN: academic / voluntary
  ACTIVE --> EXPELLED
  ACTIVE --> GRADUATED: on approved graduation list
  ACTIVE --> DECEASED
  WITHDRAWN --> ACTIVE: reinstated by Senate
```

## 8. Finance

| Entity | Key fields | Invariants |
|--------|-----------|-----------|
| `FeeItem` | code, name, category (`TUITION`/`ACCEPTANCE`/`APPLICATION`/`SUNDRY`/`HOSTEL`/`TRANSCRIPT`/`PENALTY`/`OTHER`), revenueCode (TSA/GL), isRefundable | |
| `FeeSchedule` | sessionId, name, status (`DRAFT`/`APPROVED`), rules[] (criteria → items+amounts), installmentPlan | Approved schedules are immutable. Changes create a new version |
| `Invoice` | number, payerType (`STUDENT`/`APPLICANT`/`EXTERNAL`), payerId, sessionId, purpose, lines[], totalKobo, paidKobo, status, dueAt | `paidKobo ≤ totalKobo` unless there's an overpayment credit. Lines are immutable once issued |
| `LedgerEntry` | accountId (per payer), type (`CHARGE`/`PAYMENT`/`WAIVER`/`REFUND`/`ADJUSTMENT`/`REVERSAL`), amountKobo (signed), invoiceId?, paymentId?, memo | **Append-only.** Balance = Σ amount. Corrections are reversal entries |
| `PaymentTransaction` | invoiceId, gateway, merchantReference (ours), gatewayReference (RRR/Paystack ref), amountKobo, channel, status (`INITIATED`/`PENDING`/`SUCCEEDED`/`FAILED`/`ABANDONED`/`REVERSED`), verifiedAt, rawPayloadHash | Unique `(gateway, gatewayReference)`. Only a server-side verification or signed webhook moves it to `SUCCEEDED` |
| `Receipt` | number (sequential per tenant), paymentTransactionId, verificationCode, fileId | |
| `Waiver` / `Scholarship` | payerId, feeItemId?, percent/amountKobo, reason, status, requestedBy, approvedBy | Requester ≠ approver |
| `Refund` | paymentTransactionId, amountKobo, status, approvals, externalRef | |
| `IntegrationConnection` / `IntegrationSecret` | provider, mode (`TEST`/`LIVE`), public values; each secret in its own encrypted row | Core's `integrations` module, not finance's own table ([spec 0050](specs/0050-settings-integrations-branding.md) Q8). The tenant owns the gateway account. Write-only (Q11). Built in PR B: one row per provider, kept when it's removed (its secrets deleted, its public values cleared) so its version keeps counting; `TEST` only until Phase 3, held by the database |
| `MessagingIdentity` | senderId with its state (`REQUESTED`), emailName (`SHORT`/`LEGAL`), replyTo and when it was confirmed, a pending reply address and its code's hash | One per institution (spec 0050 Q15, Q16). No name chosen: emails say UniVarse. Applied when an email is sent, never to UniVarse's own notices |
| `ReconciliationRun` / `ReconciliationItem` | gateway, window, matched, missingLocal, missingRemote, amountMismatch | |

```mermaid
stateDiagram-v2
  [*] --> ISSUED
  ISSUED --> PART_PAID: payment < balance
  ISSUED --> PAID: payment = balance
  PART_PAID --> PAID
  ISSUED --> VOID: cancelled (no payments)
  PAID --> REFUNDED: full refund
  PAID --> PART_PAID: reversal/chargeback
```

## 9. Course registration

| Entity | Key fields | Invariants |
|--------|-----------|-----------|
| `CourseOffering` | courseId, semesterId, capacity?, status (`PLANNED`/`OPEN`/`CLOSED`), assessmentSchemeId | Unique `(courseId, semesterId)` (sections optional later) |
| `CourseOfferingStaff` | offeringId, staffId, role (`COORDINATOR`/`LECTURER`/`EXAMINER`) | Grants `COURSE_OFFERING` scope implicitly |
| `CourseRegistration` | studentId, semesterId, level, status (`DRAFT`/`SUBMITTED`/`APPROVED`/`RETURNED`), totalUnits, submittedAt, approvedBy/At | One per student per semester |
| `CourseRegistrationItem` | registrationId, offeringId, attemptType (`FRESH`/`CARRYOVER`/`REPEAT`/`ELECTIVE`/`AUDIT`), status (`ACTIVE`/`DROPPED`) | A student can't hold two active items for the same course in a semester |
| `AddDropRequest` | registrationId, add[], drop[], status, approvals | Only inside the ADD_DROP window |

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> SUBMITTED: validates rules + fee threshold met
  SUBMITTED --> APPROVED: level adviser
  SUBMITTED --> RETURNED: adviser comment
  RETURNED --> SUBMITTED
  APPROVED --> SUBMITTED: approved add/drop reopens
```

## 10. Examinations

| Entity | Key fields |
|--------|-----------|
| `ExamPeriod` | semesterId, name, startDate, endDate, status |
| `Venue` | code, name, type (`HALL`/`LAB`/`CLASSROOM`/`CBT_CENTRE`), capacity, examCapacity, location |
| `ExamSlot` | examPeriodId, offeringId, startsAt, endsAt, status |
| `ExamSlotVenue` | slotId, venueId, allocatedSeats |
| `InvigilatorAssignment` | slotId, venueId, staffId, role (`CHIEF`/`INVIGILATOR`) |
| `ClassAttendance` (optional) | offeringId, studentId, sessionsHeld, sessionsAttended | For the eligibility rule |
| `ExamEligibility` | registrationItemId, eligible, reasons[] (`FEES`/`ATTENDANCE`/`NOT_APPROVED`) |
| `ExamDocket` | studentId, semesterId, verificationCode, fileId |
| `MalpracticeCase` | studentId, offeringId, description, evidenceFileIds, status, decision, sanction |

Invariants: no student has two overlapping exam slots, venue seats ≥ candidates, and no invigilator is double-booked (checked on save; the timetable UI shows conflicts).

## 11. Results

| Entity | Key fields | Invariants |
|--------|-----------|-----------|
| `GradingScheme` | name, bands[] ({minScore, maxScore, grade, gradePoint, isPass}), passMark, effectiveFromCohortSessionId, status | Immutable once used. New rules mean a new scheme |
| `AssessmentScheme` | components[] ({key: `CA1`, label, maxScore}), examMaxScore | Σ max = 100 |
| `ScoreSheet` | offeringId, status, currentStage, version, submittedBy/At, lockedAt, checksum | One per offering. Editable only in `DRAFT`/`RETURNED` |
| `ScoreEntry` | scoreSheetId, studentId, registrationItemId, components (json), examScore, total, grade, gradePoint, remark (`ABS`/`INC`/`MAL`/`SICK`/null) | Scores within component max. total = Σ components (+ rounding rule) |
| `ScoreSheetEvent` | scoreSheetId, fromStatus, toStatus, action (`SUBMIT`/`APPROVE`/`RETURN`/`PUBLISH`), actorId, comment, snapshotHash | Append-only. snapshotHash = hash of all entries at that moment |
| `CourseResult` | studentId, courseId, offeringId, semesterId, sessionId, creditUnits, score, grade, gradePoint, attemptNumber, attemptType, remark, publishedAt, sourceScoreSheetVersion | **Immutable.** Changes only via `ResultAmendment` |
| `SemesterResult` | studentId, semesterId, tcu, tcp, gpa, cumulativeTcu, cumulativeTcp, cgpa, outstandingCourses[], standing, computedAt, engineVersion | Recomputed from `CourseResult` by the domain engine |
| `ResultAmendment` | courseResultId, oldValues, newValues, reason, evidenceFileId, status, approvals[] | Must pass the same approval stages as the original |
| `ResultRemarkCode` | code, label, gradeTreatment (`AS_F`/`EXCLUDE`/`PENDING`) | `[CONFIG]` |

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> SUBMITTED: lecturer submits (locks entries)
  SUBMITTED --> HOD_APPROVED: HOD / dept board
  SUBMITTED --> RETURNED
  HOD_APPROVED --> FACULTY_APPROVED: Dean / faculty board
  HOD_APPROVED --> RETURNED
  FACULTY_APPROVED --> SENATE_APPROVED: Registry records Senate decision
  FACULTY_APPROVED --> RETURNED
  SENATE_APPROVED --> PUBLISHED: publication (creates CourseResult rows)
  RETURNED --> SUBMITTED: corrected + resubmitted
```
The stages are `[CONFIG]` per tenant (`results.approvalStages`). Some institutions publish provisionally after the faculty stage. `RETURNED` always goes back to the lecturer, with a mandatory comment.

## 12. Graduation, clearance and transcripts

| Entity | Key fields |
|--------|-----------|
| `ClearanceTemplate` | purpose (`GRADUATION`/`WITHDRAWAL`/`TRANSFER`/`SESSION_END`), steps[] ({unit, order, dependsOn[], autoCheck?}) |
| `ClearanceCase` | studentId, templateId, status (`OPEN`/`IN_PROGRESS`/`CLEARED`/`BLOCKED`) |
| `ClearanceStep` | caseId, unit (`DEPARTMENT`/`FACULTY`/`LIBRARY`/`BURSARY`/`HOSTEL`/`SPORTS`/`STUDENT_AFFAIRS`/`MEDICAL`/`ALUMNI`), status (`PENDING`/`CLEARED`/`REJECTED`), officerId, comment, autoResult | Auto-checks: bursary → ledger balance ≤ 0, hostel → no open allocation/damages, library → integration or manual |
| `DegreeAudit` | studentId, curriculumVersionId, satisfied, missingCourses[], unitsEarned, finalCgpa, proposedClass, computedAt |
| `GraduationList` | sessionId, orgUnitId (faculty), status (`DRAFT`/`FACULTY_APPROVED`/`SENATE_APPROVED`), entries[] |
| `GraduationListEntry` | studentId, finalCgpa, degreeClass, awardTitle, graduationDate, notes |
| `TranscriptRequest` | requesterStudentId, type (`STUDENT_COPY`/`OFFICIAL`), destination (institution/email/address), deliveryMethod (`EMAIL_PDF`/`COURIER`/`PICKUP`), invoiceId, status, trackingRef |
| `IssuedDocument` | type (`TRANSCRIPT`/`CERTIFICATE`/`RECEIPT`/`DOCKET`/`ADMISSION_LETTER`/`STATEMENT_OF_RESULT`), subjectId, fileId, sha256, verificationCode, issuedAt, revokedAt | Public verification by code |
| `NyscList`, `NyscListEntry` | sessionId, batch, entries with the required NYSC fields `[VERIFY]` format |

```mermaid
stateDiagram-v2
  [*] --> REQUESTED
  REQUESTED --> PAID: invoice paid
  PAID --> PROCESSING: registry picks up
  PROCESSING --> ISSUED: generated + signed
  ISSUED --> DISPATCHED: courier / email sent
  DISPATCHED --> DELIVERED
  PROCESSING --> ON_HOLD: clearance/fees issue
  ON_HOLD --> PROCESSING
```

## 13. Hostel

| Entity | Key fields |
|--------|-----------|
| `Hostel` | name, sex (`MALE`/`FEMALE`/`MIXED`), location, status |
| `Room` | hostelId, block, number, capacity, type, isReserved |
| `BedSpace` | roomId, label, status (`AVAILABLE`/`HELD`/`OCCUPIED`/`OUT_OF_SERVICE`) |
| `AllocationRound` | sessionId, eligibilityRules (config), priorityRules (config), window |
| `HostelApplication` | studentId, roundId, preferences[], status |
| `HostelAllocation` | studentId, bedSpaceId, sessionId, status (`HELD`/`CONFIRMED`/`EXPIRED`/`VACATED`), holdExpiresAt, invoiceId, checkInAt, checkOutAt, damages[] |

Invariant: a bed space has at most one `HELD`/`CONFIRMED` allocation per session (enforced with a partial unique index).

## 14. Communications, helpdesk, files, audit, settings

| Entity | Key fields |
|--------|-----------|
| `MessageTemplate` | key, channel, subject, body (Handlebars/MJML), locale, version |
| `Notification` | userId, type, title, body, link, readAt |
| `OutboundMessage` | channel (`EMAIL`/`SMS`), to, templateKey, status, provider, providerRef, attempts, costKobo |
| `Announcement` | title, body (sanitized), audience (rules: roles/org units/levels), publishAt, expiresAt |
| `Ticket`, `TicketMessage` | category, priority, status, assigneeId, requesterId, sla |
| `FileObject` | originalName (sanitised), mime (declared), detectedType, sizeBytes, sha256 (of the clean bytes), **state** (`PENDING_UPLOAD` → `UPLOADED` → `SCANNING` → `CLEAN` / `INFECTED` / `REJECTED` / `SCAN_FAILED`; `ABANDONED`; `DELETED`, [spec 0010](specs/0010-file-uploads.md)), scanSignature, scanAttempts, lease (token, until), quarantineKey, cleanKey (unique per lease), reservedBytes (quota, released exactly once), uploadedById (owner), classification. `scanStatus` is kept and mapped until a later contract release |
| `ImportJob` | importer (`org.units`, `staff.profiles`, `catalogue.programmes`, `catalogue.courses`), fileId, fileSha256, state (`READING` → `MAPPING` → `VALIDATING` (the template filled in skips `MAPPING`) → `PREVIEW_READY` → `COMMITTING` → `DONE`; or `FAILED`, `CANCELLED`, `EXPIRED`; a commit may go back to `PREVIEW_READY`), sheets, mapping, counts (rows, toCreate, existing, skipped, errors), takesEffect, committedBy/At, createdCount, failure and commitProblem (codes), expiresAt, purgeAfter; for a batched commit ([spec 0044](specs/0044-staff.md) Q24) batches, batchesDone and tally (what it created, by kind); held (values not mapped, names not confirmed, struck-through rows not answered for) and valueSummary (each mapped catalogue field's values) | **Built in P2-S2** ([spec 0043](specs/0043-import-framework.md)): steps only go forward (a trigger); one commit per importer per institution at a time; never deleted by the app. A batched commit may be cancelled (spec 0044) |
| `ImportRow` | importId, sheet, n (the row's own number), cells (as read), struck (the columns struck through in the file, [spec 0047](specs/0047-programmes-and-courses.md) Q28), outcome (`CREATE`/`EXISTS`/`SKIPPED`/`ERROR`), notes (error and warning codes), preview, createdIds; batch and doneAt (its group's batch, and when it was written); proposal and confirmed (a name split to confirm, and the one confirmed) | **Built in P2-S2**: the cells and `struck` never change once read; deleted 30 days after the import ends (Q14). Its done mark is written once (spec 0044 Q24) |
| `ImportMapping` | importer, name, signature (the header row's), mapping, savedBy/At | **Built in P2-S2** (Q6): applied to a new file whose headers match |
| `AuditEvent` | actorType, actorId, action, entityType, entityId, before?, after?, reason?, ip, userAgent, requestId, prevHash, hash, occurredAt | Append-only, hash-chained per tenant |
| `OutboxEvent` | type, payload, occurredAt, publishedAt, attempts |
| `Setting` | key, scopeKey (`INSTITUTION` today), value (jsonb; NULL = reset to the registry default), version, updatedBy; effectiveFrom arrives with the first effective-dated key. Keys exist only in the registry (`packages/contracts`, [spec 0007](specs/0007-settings.md)); read through `SettingsReader` only. Each key also describes how it's shown (group, help, kind), so its screen needs no page of its own ([spec 0050](specs/0050-settings-integrations-branding.md) Q3) |
| `Sequence` | name (`receipt`, `invoice`, `matric:{programme}:{year}`), nextValue | Incremented with `UPDATE … RETURNING` inside the business transaction |

## 15. Core relationships (academic spine)

```mermaid
erDiagram
  ORG_UNIT ||--o{ ORG_UNIT : parent
  ORG_UNIT ||--o{ PROGRAMME : offers
  PROGRAMME ||--o{ CURRICULUM_VERSION : has
  CURRICULUM_VERSION ||--o{ CURRICULUM_ITEM : lists
  COURSE ||--o{ CURRICULUM_ITEM : in
  COURSE ||--o{ COURSE_OFFERING : offered_as
  SEMESTER ||--o{ COURSE_OFFERING : during
  ACADEMIC_SESSION ||--|{ SEMESTER : contains
  STUDENT }o--|| PROGRAMME : enrolled_in
  STUDENT }o--|| CURRICULUM_VERSION : pinned_to
  STUDENT }o--|| GRADING_SCHEME : pinned_to
  STUDENT ||--o{ COURSE_REGISTRATION : per_semester
  COURSE_REGISTRATION ||--|{ COURSE_REGISTRATION_ITEM : includes
  COURSE_OFFERING ||--o{ COURSE_REGISTRATION_ITEM : registered
  COURSE_OFFERING ||--|| SCORE_SHEET : graded_by
  SCORE_SHEET ||--|{ SCORE_ENTRY : contains
  SCORE_ENTRY ||--|| COURSE_REGISTRATION_ITEM : for
  STUDENT ||--o{ COURSE_RESULT : earns
  STUDENT ||--o{ SEMESTER_RESULT : summarised
  STUDENT ||--o{ INVOICE : billed
  INVOICE ||--o{ PAYMENT_TRANSACTION : settled_by
  STUDENT ||--o{ LEDGER_ENTRY : account
```

## 16. Domain events (outbox) — initial catalog

| Event | Producer | Typical consumers |
|-------|----------|-------------------|
| `admissions.offer_accepted` | admissions | finance (acceptance invoice), comms |
| `admissions.applicant_enrolled` | admissions | records (create student), identity (student role), comms |
| `finance.payment_succeeded` | finance | registration (unlock), hostel (confirm), graduation (transcript), comms |
| `finance.invoice_issued` | finance | comms |
| `registration.submitted` / `.approved` / `.returned` | registration | comms, exams (eligibility) |
| `results.scoresheet_status_changed` | results | comms (next approver), audit |
| `results.published` | results | comms (fan-out, staggered), reporting, cache invalidation |
| `results.amended` | results | results (recompute GPA), comms, reporting |
| `records.student_status_changed` | records | identity (access), finance, registration |
| `graduation.list_approved` | graduation | records (GRADUATED), comms |
| `identity.role_assigned` / `.revoked` | identity | audit, session invalidation |

Event payloads carry IDs and minimal data, never full personal records. Schemas are versioned in `packages/contracts/events`.

## 17. Teaching & Learning (product: Teaching & Learning)

| Entity | Key fields | Invariants |
|--------|-----------|-----------|
| `CourseSpace` | offeringId, title, visibility, status | One per course offering. Membership is **derived** from approved registrations (event-driven), never edited by hand |
| `CourseMaterial` | spaceId, kind (`FILE`/`LINK`/`EMBED`), fileId?, url?, week/topic, visibleFrom, order | Files only via `files` (scanned, presigned). Embeds are sandboxed |
| `LiveSession` | spaceId, startsAt, endsAt, status, attendanceCodeSeed | Attendance codes derive from the seed and rotate every ≤ 30 s |
| `AttendanceRecord` | liveSessionId, studentId, checkedInAt, method (`CODE`/`QR`/`MANUAL`), ip | One per student per session. Manual entries need a lecturer and a reason |
| `Poll`, `PollResponse` | sessionId, question, options · pollId, studentId, choice | One response per student per poll |
| `QaQuestion` | sessionId, authorId, text, status (`PENDING`/`APPROVED`/`ANSWERED`/`HIDDEN`), upvotes | Moderation actions are audited |
| `Assignment` | spaceId, title, instructions, opensAt, dueAt, latePolicy, maxScore, caComponentKey? | `caComponentKey` links released marks to a score-sheet CA component |
| `Submission` | assignmentId, studentId, version, fileIds[], text?, submittedAt, late | Immutable per version. The latest version inside the window counts |
| `SubmissionMark` | submissionId, score, rubric (json), feedback, markedBy, releasedAt | Changes after release are audited |

## 18. Assessment — CA CBT (product: Assessment)

| Entity | Key fields | Invariants |
|--------|-----------|-----------|
| `QuestionBank` | courseId, name | Per course |
| `Question` | bankId, version, type (`MCQ_SINGLE`/`MCQ_MULTI`/`TRUE_FALSE`/`NUMERIC`/`SHORT_TEXT`/`ESSAY`), stem, options (json), answerKey (json, **never sent to clients**), tolerance?, tags[], difficulty, marks | Edits create a new version. Versions used in attempts are immutable |
| `CaTest` | offeringId, title, opensAt, closesAt, durationMin, attemptsAllowed, poolRules (json), shuffle, resultsPolicy, caComponentKey, status (`DRAFT`/`PUBLISHED`/`CLOSED`/`RELEASED`) | Publishing freezes the rules and pre-generates papers |
| `GeneratedPaper` | testId, studentId, seed, questionRefs[] (questionId + version + option order) | One per eligible candidate per attempt slot. Deterministic from the seed |
| `TestAttempt` | paperId, studentId, startedAt, deadlineAt (server), submittedAt?, status (`IN_PROGRESS`/`SUBMITTED`/`AUTO_SUBMITTED`/`INVALIDATED`), activeSessionId, extraTimeMin | `deadlineAt` is computed by the server. Submission is exactly-once |
| `AttemptAnswer` | attemptId, questionRef, response (json), revision, savedAt | Idempotent upsert by (attempt, question, revision). Rejected after `deadlineAt` |
| `IntegrityEvent` | attemptId, type (`DEVICE_CHANGE`/`IP_CHANGE`/`FOCUS_LOST`/`PASTE`/`TIMING_ANOMALY`/`SESSION_TAKEOVER`), at, details (json) | **Append-only** (grants, like `audit_event`). No automatic penalty |
| `AttemptMark` | attemptId, autoScore, manualScore?, totalScore, markedBy?, keyVersion | Re-marking on key correction creates a new mark, with the old one kept and audited |
| `CaRelease` | testId, scoreSheetId, releasedBy, releasedAt, version | Emits `assessment.ca_scores_released`. Allowed only while the score sheet is `DRAFT`/`RETURNED` |

```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> PUBLISHED: publish (papers pre-generated)
  PUBLISHED --> CLOSED: window ends (attempts auto-submitted)
  CLOSED --> RELEASED: lecturer releases CA scores → results
  RELEASED --> RELEASED: key correction → re-mark → re-release (audited)
```

### Domain events added

| Event | Producer | Consumers |
|-------|----------|-----------|
| `registration.membership_changed` | registration | teaching (course-space membership), assessment (eligibility) |
| `teaching.assignment_marks_released` | teaching | results (CA component), comms |
| `assessment.ca_scores_released` | assessment | results (CA component), comms |
| `assessment.attempt_submitted` | assessment | comms (receipt), reporting |
