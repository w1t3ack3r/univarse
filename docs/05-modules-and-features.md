# 05 — Modules & Features

The functional spec, per module. Each feature has a **phase** ([18-roadmap.md](18-roadmap.md)) and a priority:
**M** = must for GA · **S** = should for GA · **L** = later.
Acceptance criteria (AC) are written so they can become tests directly.

Surfaces: **C** = platform console · **A** = `/apply` · **St** = `/student` · **W** = `/staff` workspace · **P** = public (`/verify`, landing).

---

## 0. Shared capabilities (every module)

| Feature | Pri | AC |
|---------|-----|----|
| Bulk import (CSV/XLSX) with template download, async validation, **preview**, row-level error report, commit | M | Invalid rows never commit. Re-uploading the same file is idempotent. Imports of 50k rows finish in < 5 min. **Built in P2-S2** ([spec 0043](specs/0043-import-framework.md)): the engine and the org-units importer; the template is UniVarse's own workbook for the institution, recognised on upload so it needs no mapping, and a sheet of the institution's own is matched on the screens' "bridge"; the batched commit, value maps and the 50k-row test came with S3's staff importer ([spec 0044](specs/0044-staff.md) PR B: 50,000 staff rows read and checked in about 21 s locally) |
| Export (CSV/XLSX/PDF) as an async job for large data sets | M | Export is authorised by the same permission as viewing. Exports are audited |
| Saved filters, server-side pagination, search | M | |
| Printable views (A4 print CSS) for slips, dockets, receipts, broadsheets | M | |
| Activity/audit timeline on key records (student, score sheet, invoice) | M | |

## 1. Platform console (C) — `[PHASE 1]`

| Feature | Pri | Notes / AC |
|---------|-----|-----------|
| Platform staff auth: password + **mandatory** TOTP/WebAuthn, IP allowlist, session list/revoke | M | Login without MFA is impossible. Console host is unreachable from non-allowlisted IPs (edge rule) |
| Tenant registry: create, edit profile, branding (logo, colors), type/ownership | M | |
| **Provisioning** job: shard placement, seed roles/settings/grading scheme, subdomain + TLS, first institution admin invite | M | Idempotent. Resumable from the failed step. Every step is logged. Built in [spec 0034](specs/0034-provisioning.md): eight steps in the worker; the IT Admin's details sealed for the worker only; a computed go-live checklist gates ONBOARDING → ACTIVE |
| Custom domain onboarding (TXT verification → on-demand TLS) | S | Unverified domains never get certificates |
| Lifecycle: suspend (reason) / resume / offboard (60-day export window, warning emails at 45/30/14/7/1 days) / archive / purge | M | Suspended tenant: all tenant logins get 423 with a message. Purge needs 2 platform staff (two-person rule). Suspend and resume built in [spec 0037](specs/0037-approvals-suspension-notices.md) PR B: one person with step-up and a fixed reason; every session ends; the address shows "temporarily unavailable" in the institution's name and colours. Offboarding built in [spec 0038](specs/0038-offboarding-and-purge.md) PR A: a 60-day window with a closing banner, warnings to IT Admins at 60/45/30/14/7/1 days, the archive on the last day (410, "account has closed"), one 14-day extension. The export built in PR B (below). The purge built in PR C: a `tenant.purge` approval by two people, then `pnpm stack:purge` on the host (keys, rows, files, platform records, certificate of deletion), resumable, solo only with nobody else to approve. The stack's test clock (PR D, `pnpm stack:clock archive`) archives early an institution leaving that never went live, so the whole path can be checked without waiting 60 days |
| Tenant data export (full, for portability/offboarding) | M | Built in [spec 0038](specs/0038-offboarding-and-purge.md) PR B ([ADR-037](19-decision-log.md#adr-037--the-institutions-export-is-an-aes-256-zip-written-by-zipjs-streamed-into-its-own-bucket)): an IT Admin asks in the workspace (step-up; one at a time, one a day) and gets a passphrase once; the worker builds an AES-256 ZIP of every table (JSON Lines, no secret) and every clean file, with a manifest of counts and SHA-256s; downloaded only in the workspace, with step-up, audited, for 7 days. No link works anywhere else; the platform sees the state and counts only |
| Shard management & pool → dedicated promotion | S | |
| Migrations runner dashboard (per shard status) | M | |
| Plans, subscriptions, platform invoices, usage (active students) ([spec 0030](specs/0030-institution-billing.md)) | M | Billed **per semester, in arrears**, for the active students and products used, from a versioned price book (two-person approval, effective only from a session's start). The count holds numbers only; the institution sees the list behind it and the running bill. Invoices are immutable (corrections by credit note). Unpaid after a grace period: a billing hold on new admissions and registrations, never on sign-in, results or records |
| **Product entitlements per tenant** (ADR-020) + feature flags | M | Disabling a product makes its routes 404 and skips its jobs for that tenant, server-side. Changes are audited |
| Platform announcements, incident and maintenance notices **to IT Admins** (in-app banner + email) | M | Targeted per tenant or all. Delivery is logged. Built in [spec 0037](specs/0037-approvals-suspension-notices.md) PR C: announcements, maintenance and release notes, plain text, never changed once published; maintenance shows to everyone (on the sign-in page too), the rest to IT Admins; email per IT Admin through each institution's outbox; the delivery log counts emails and dismissals. Incidents come with PR D |
| **IT Admin ↔ UniVarse support channel**: tenant tickets with SLA timers, two-way messages, attachments | M | Only IT Admins (and roles they delegate) can raise platform tickets. Every message is logged on both sides |
| Platform health overview (links to Grafana), per-tenant usage | S | |
| **Support access ("break-glass")**: time-boxed, reason-logged, tenant-visible read-only access | S | Access expires in ≤ 4h. Tenant admin is notified. Every action is audited as `platform:{user}` |
| **Institution templates** (university, polytechnic, college of education): grading scheme, session structure, carry-over rules and default roles seeded in one choice | M | The regulatory profile proposes the template. Provisioning applies it; settings stay editable after ([spec 0025](specs/0025-phase-1-control-plane.md) E13, S5). From P2-S0 each template (`@2`) carries its **institution-type profile**, which provisioning assigns as a snapshot in the institution's own database; a worker pass assigns one to institutions already live, and the console shows each institution's assignment ([spec 0041](specs/0041-institution-profiles.md)) |
| Adoption and health per institution: active users by role, sign-ins, products in use, storage, failed jobs, errors | S | Aggregates only, written by a tenant-side job; never a person's data (E14, S11) |
| **Messaging delivery per institution:** SMS and email sent, delivered, failed; spend or credits; sender-ID approval; the email domain's SPF and DKIM | M | Counts and statuses only (E15, Phase 3) |
| **Integration status per institution:** payments (Paystack, Remita), JAMB CAPS, result and identity checks where integrated | M | Connected, last success, recent failures, webhook health. Credentials are the institution's, write-only; the console never sees them (E16, Phase 3) |
| **Training sandbox per institution:** its configuration in a tenant of its own, with made-up data | S | Never a copy of real data. "Staff trained in the sandbox" is on the go-live checklist (E17, Phase 2). **Built** in [spec 0051](specs/0051-training-sandbox-and-import-monitor.md) PR B: making it, the copy, the made-up staff, following its institution, closing and purging. Practising in it, its limits and the console's screens come with PR C, and it isn't released without them |
| Release rings and release notes: a pilot ring first, then the rest; notes to IT Admins | S | Per-tenant flags on the entitlements; the console shows each institution's ring (E18, S6). Rings built in [spec 0037](specs/0037-approvals-suspension-notices.md) PR C (PILOT or GENERAL; notices can target one). Flags wait for their first feature (Q12) |
| Incident records (timeline, updates, follow-up) and their status shown to affected institutions | M | Linked to the incident register. The public status page waits for hosting (E19, S6). Built in [spec 0037](specs/0037-approvals-suspension-notices.md) PR D: an append-only timeline (public text and staff-only notes), the banner at the affected institutions, the 72-hour clock, the follow-up, and open incidents in the inbox |
| Contracts, renewals and key contacts per institution; the onboarding pipeline (prospect → signed → provisioning → live) | S | UniVarse's own business records, not tenant data (E20, S10) |
| Import monitor: each bulk import's progress and error counts | S | Never the imported rows (E21, Phase 2). **Built** in [spec 0051](specs/0051-training-sandbox-and-import-monitor.md) PR A: the Imports page, a section on each institution's page, and an inbox item for one that failed or stopped moving. Reading only |
| Peak-load planning and per-institution rate limits and abuse blocks | S | With the peak-days calendar (E22, S11) |
| Verification monitor: public certificate and transcript verifications, and suspicious patterns | S | Counts and patterns per institution (E23, Phase 6) |
| Data requests register (NDPA): requests an institution asks UniVarse to help with, and their deadlines | S | The institution, as controller, decides `[VERIFY with counsel]` (E24, S11) |
| Console inbox: approvals waiting, SLA timers near breach, failed provisioning, security alerts | S | (E25, S6) |
| Global search: institutions by name, short code or subdomain; later tickets and runs | S | (E26, S4) |
| Help centre: articles and guides for institutions' users, linked from tickets | S | (E27, S9) |

## 2. Identity & access (W, St, A) — `[PHASE 0]`

| Feature | Pri | AC |
|---------|-----|----|
| Login by email / matric no. / staff no. / application no. + password | M | Generic error messages. Progressive delays and lockout ([08](08-security.md)) |
| **Account activation** for imported users via OTP to email/phone on record (no default passwords) | M | Imported users can't log in until activated |
| Password reset (email/SMS OTP), breached-password check | M | |
| MFA (TOTP) enrolment. **Required** for roles with approval/finance/admin permissions | M | Role assignment that requires MFA forces enrolment at next login |
| WebAuthn/passkeys | L | |
| Session management (list/revoke own sessions; admin revoke user sessions) | M | |
| Roles & permission catalog. Custom roles | M | |
| Role assignments with scope and validity dates (acting HOD, tenure) | M | Assignment outside validity has no effect. Changes invalidate the permission cache immediately |
| Step-up re-authentication for sensitive actions | M | |
| User directory & profile (photo) | M | |
| **Changing an email address** ([spec 0032](specs/0032-contact-details.md)): by the person, or corrected by an administrator; phone numbers follow with SMS | M | A step-up and a code to the new address. The old address is told and can undo it for 72 hours. Other sessions end. An administrator can't complete one without the person's password. The screen never reveals whether an address is taken |
| Delegation (HOD delegates approval while away) | S | Implemented as a time-bound role assignment with reason |

## 3. Institution setup (W: institution admin) — `[PHASE 2]`

Planned in [spec 0040](specs/0040-phase-2-institution-setup.md), for universities, polytechnics and colleges of education on one core (institution-type profiles, ADR-039).

| Feature | Pri | AC |
|---------|-----|----|
| Org tree: configurable unit types and names (college, faculty, school, institute, centre, department, directorate, division, unit, section), create, edit, child units, search by name or code, expand and collapse | M | Each institution's types and words ("School" or "Faculty") come from its profile and stay editable; each type says which it may contain ([spec 0042](specs/0042-org-tree.md) Q1–Q3). **Built:** the Structure page draws the tree as the institution's organisation chart, with a panel for each unit's details, history and changes, search, "show archived" and "as at"; a unit types page. A changed rule never moves a unit |
| Re-parent by drag-and-drop **and** an accessible "Move unit" action | M | A unit can't become its own ancestor. Moves are audited with their effective date and reason, need step-up, and need the permission on both the unit and its new parent (spec 0042 Q11, Q13) |
| Archive instead of delete; effective-dated history; the tree "as at a date" | M | No unit is ever deleted; archiving is leaf first, and an inactive or archived unit takes no new child. A change takes effect today or on an earlier day, never a later one (spec 0042 Q5–Q7) |
| Unit codes locked once used in an issued identifier | M | A code is unique among every code the institution has used, and optional until assigned. Once locked, a change is dated and the old code stays reserved for ever; issued matric numbers never change (spec 0042 Q8, Q9) |
| Unit details: leadership (through appointments), programmes, staff, students | M | |
| Staff profiles: category, cadre, rank, grade (catalogues per institution, seeded by type), employment type and status | M | Rank, office and governance membership are separate. **PR A built (P2-S3, [spec 0044](specs/0044-staff.md)):** the model and its API: profiles with effective-dated history and joint units, the status table with account holds, catalogues and offices editable by the institution. With Q14's unit-only Lecturer, Dean and HOD, `/auth/me` gained `unitPermissions` (the workspace's navigation shows scoped pages for a unit grant) and the file routes take the permission held at any scope |
| Offices and appointments (HOD, Dean, Provost, Director, coordinators), with dates and acting appointments | M | An appointment grants its office's role scoped to its unit or programme, for its dates only. Audited, step-up. **PR A built:** appointments, acting covers and vacancies, their grants kept in line on every change, and direct grants with their scope rules (spec 0044 Q11–Q16) |
| Governance bodies (Council, Senate or Academic Board, Faculty Boards, committees) and their membership | M | Bodies, not tree levels. Approval chains name them. **PR A built** (spec 0044 Q17) |
| Staff import & profiles, role assignment in bulk | M | Through the import framework. Imported staff are `PENDING_ACTIVATION` and invited; no passwords imported. **The staff importer is built** (spec 0044 PR B): value maps on the bridge, suggested only for ranks; full names split, a guessed split confirmed by the person; one person per staff number, the first row's unit primary and the others joint; offices placed at the row's unit or the nearest ancestor that allows them; a batched commit of whole people, re-checking the committer before each batch; nothing emailed; PR A's invitations are by person or by unit, step-up, once per account per 24 hours (Q9). **The screens are built** (PR C): Staff (the desk of what waits, the roll with search, filters and bulk invite), a staff member's page, Offices as lanes of terms, acting covers and vacancies, governance bodies, email changes to approve, Staff settings; the Structure page's unit shows its Leadership and Staff; "Import staff" with values to match and names to confirm |
| Generic import framework (upload → validate → preview → commit) | M | Idempotent, resumable, audited; each row's errors shown before commit; no values in logs; spreadsheets written are safe against formula injection. **Built in P2-S2** ([spec 0043](specs/0043-import-framework.md)): messy sheets read as kept (title rows, merges down a column, none markers, hidden sheets), columns mapped once and the mapping kept, the org tree in a list or levels layout; an import never changes an existing record |
| Settings UI for every `[CONFIG]` key, grouped, with defaults and help text | M | Changes are audited, and need step-up. Built in [spec 0050](specs/0050-settings-integrations-branding.md) PR A: the Settings page draws each registered key from its description, shows storage and its limit, and links to the pages that hold the rest. A key is registered with the code that reads it ([04 §21](04-business-rules.md)) |
| Integrations: payment gateways (keys encrypted, test/live), SMS sender ID, email from-address | M | Secrets are never shown back after save (write-only). **Built** in [spec 0050](specs/0050-settings-integrations-branding.md) PR B, on two pages under Settings: Payment connections (Paystack, Remita, Flutterwave and Credo, test details only until Bursary's adapters) and Email and SMS (the name on emails, a reply address confirmed by code, a sender ID as a request). UniVarse still sends from its own address |
| Branding: logo, colors, institution letterhead for documents | M | **Built** in [spec 0050](specs/0050-settings-integrations-branding.md) PR C, on one page under Settings: the colour and logo (as the console sets them), and the letterhead, previewed to scale and published in versions that never change. Documents carry it from Phase 3 |
| Setup checklist: what an institution still has to set up | M | **Built** in spec 0050 PR C (Q22): computed from what's there, never ticked, and it blocks nothing. A page under Settings, and a card on Home until it's complete |
| **Product enablement** by the IT Admin within the institution's plan | M | Only products in the plan can be enabled. Enabling or disabling is audited and takes effect on the next request |
| **IT Admin guardrails** ([01 §5.4](01-product-brief.md)) | M | Tests prove IT Admins can't read secrets, edit/disable audit, weaken platform security baselines (e.g. MFA for privileged roles) or reach other tenants |
| Setup checklist/wizard (go-live readiness) | S | |
| Accreditation records (NUC, NBTE, NCCE): decision, reference, dates, review dates | S | **The API is built** (P2-S4 PR A, [spec 0047](specs/0047-programmes-and-courses.md) Q14): a record is never edited, only voided; the standing is worked out for the day. Basic records; full accreditation management later. Internal and regulatory approval are separate |

## 4. Curriculum — `[PHASE 2]`

| Feature | Pri | AC |
|---------|-----|----|
| Qualifications per institution (B.Sc. … Ph.D.; ND, HND, NID; NCE, B.Ed., PGDE), with their level labels | M | A dual-mandate college holds NCE and degree qualifications side by side. Never every qualification for every institution. **The API is built** (P2-S4 PR A, [spec 0047](specs/0047-programmes-and-courses.md) Q3, Q4), with the entry modes, course levels, course tags and teaching subjects |
| Programmes (qualification, primary owning department and participating ones, coordinator, normal/minimum/maximum duration, entry modes, min units, study mode, status, effective session) | M | Durations are per programme, never assumed. HND admission is its own entry route. **The API is built** (PR A, Q5 to Q11): dated history and "as at"; the coordinator is an appointment (Q26). **The importer is built** (PR C, Q28): in batches, up to 2,000 rows. **The screens are built** (PR D1): the desk first (accreditation ending, active with none recorded), then the searchable list; a programme's page with its ladder of levels and entry routes, ND → HND links apart from it, accreditation, the coordinator and the history; adding a programme; Academic settings; the programme import's bridge and values to match |
| Programme options and NCE subject combinations | M | Only an NCE programme takes combinations, built from the teaching subjects. **The API is built** (PR A, Q12) |
| ND → HND progression relationship | M | A formal link with its own conditions; never an automatic promotion. **The API is built** (PR A, Q13) |
| Course catalog (import): code, title, units, level, owning department, tags, contact hours by component, status | M | Course code unique per tenant. Classifications are tags, not one category. **The API is built** (P2-S4 PR B, [spec 0047](specs/0047-programmes-and-courses.md) Q15 to Q18). **The importer is built** (PR C, Q28): one sheet at a time, in batches, up to 20,000 rows; a struck-through row is a retired course only if the person says so. Contact hours aren't imported. **The screens are built** (PR D2): the list with search and filters; a course's page with its facts, contact hours, equivalences and history, editing, retiring and bringing it back; adding a course; the course import's bridge, values to match, struck-through question and "Import another sheet from this file"; the unit page lists its programmes and courses |
| Course equivalences (one-to-one, one-to-many, many-to-one), approved, dated, with a reason | M | Explicit decisions only; never inferred from names. Proposed by one person and decided by another. **The API is built** (PR B, Q19, Q20). **The screens are built** (PR D2): the lists (yours to decide, waiting, approved, ended, turned down), proposing one, and an equivalence's page with its two sides, its terms and who proposed and decided it; what waits for the person's decision is on the desk |
| Curriculum versions per programme and admission cohort: levels × periods, items, elective groups with rules, prerequisite rules | M | An approved version is read-only. Edits create a new draft version. Students stay on their cohort's version. **The API is built** ([spec 0048](specs/0048-curricula.md) PR A, Q3 to Q15): drafts, their contents, copies and what changed, the checks before submission, and the version for a cohort. **PR B:** the institution's approval chain, submitting and withdrawing, each stage's decision, publishing, regulators' decisions and the curriculum desk. **PR C:** the curriculum importer (`curriculum.versions`): one sheet, in the pilot's four layouts, to one draft. **PR D1, the screens:** a programme's Curricula, a version's page (levels × periods, electives, prerequisites, requirements, the checks, what changed) and editing a draft one period at a time. **PR D2b:** importing a curriculum from its programme's page: the sheet's columns matched, then the asterisk, the catalogue's units and the elective bounds answered beside the rows, and the draft made. **PR D2a:** the review on a version's page (the trail, submitting, each stage's decision with its scanned documents, publishing, regulators' decisions), the curriculum desk on Programmes, and the approval chain on Academic settings |
| SIWES, Teaching Practice, project and practical requirements in a curriculum | M | Configuration only; the operations (placements, logbooks, assessments) are later phases |
| Curriculum approval through a configurable chain (HOD → Dean → Senate or Academic Board), with return, rejection, resubmission, history and documents | M | Every decision recorded with its approver. External approval (NUC/NBTE/NCCE) recorded separately. A submitter can't approve their own |
| Curriculum compliance view (CCMAS, NBTE, NCCE) | L | Records the edition it checked against |

## 5. Academic calendar — `[PHASE 2]`

| Feature | Pri | AC |
|---------|-----|----|
| Sessions (`DRAFT` → `SCHEDULED` → `ACTIVE` → `COMPLETED` → `ARCHIVED`), semesters and special periods (SIWES, industrial attachment), activation | M | Only one active session and semester; the active semester is in the active session. Activation is audited. **Built** ([spec 0049](specs/0049-calendar-and-rollover.md) PR A: the API; the screens are PR C) |
| Windows (registration, late reg, add/drop, fee payment, score entry, examination, hostel, clearance, graduation processing, SIWES application and assessment, project submission) with scope overrides | M | Window checks use server time in `Africa/Lagos`. Precedence programme > department > school/faculty > institution. Overrides are audited. **Built** (spec 0049 PR A, with each window's change history) |
| The window that applies to a given student | M | Shown to administrators, with which override decided it. **Built for a programme** (spec 0049 Q13): on a window's panel and as a programme's "This session's windows" (PR C1); Phase 4 asks it with a student's programme |
| Session rollover wizard | M | Dry-run preview first. Idempotent and resumable. Phase 2 creates the next session, its periods and windows, validates programmes and curricula, and activates; promotion, carry-forward and duration flags join when student records and results exist (spec 0040 Q6). **The orchestrator and its three operations are built** (spec 0049 PR B: the API and the worker), **and the wizard** (PR C2: a dry run drawn as the new session's ribbon, confirmed, followed, reviewed and activated) |
| Public academic calendar page | S | Deferred to Phase 3's public pages (spec 0049 Q1) |

## 6. Admissions (A, W) — `[PHASE 3]`

| Feature | Pri | AC |
|---------|-----|----|
| Admission cycles with configurable form (fields, required documents) per entry mode | M | |
| Applicant portal: account, biodata, JAMB details, O'level sittings, DE qualifications, uploads, form fee payment, submission, status tracking, printable acknowledgement | M | Can't submit without the form fee paid. Uploads are virus-scanned |
| Import JAMB candidate list (CSV from CAPS) and UTME scores | M | Matches by JAMB reg no. Mismatches are reported |
| Import Post-UTME/CBT scores | M | |
| O'level verification workflow (manual; optional provider integration) | M | |
| Aggregate computation & **merit lists** per programme with quotas | M | Deterministic ranking given the same inputs. Explainable per candidate |
| Admission decisions, CAPS recommendation export, CAPS status re-import | M | |
| Offers, admission letters (PDF with QR), acceptance + acceptance fee | M | |
| Document screening/verification (online + physical desk) | M | |
| **Enrolment**: create student, matric number, student role, fee invoice | M | Exactly-once per accepted, verified applicant |
| Supplementary admissions & change of programme | S | |
| Admission analytics (applicants per programme, cut-offs, quota fill) | S | |

## 7. Student records (W, St) — `[PHASE 4]`

| Feature | Pri | AC |
|---------|-----|----|
| Student profile (biodata, programme, level, status, standing, documents) | M | Sensitive fields visible only with `records.student.view_sensitive` |
| Historical student import (legacy students + legacy results) | M | Legacy results are imported as `CourseResult` with source=`LEGACY_IMPORT` and approvals recorded |
| Status changes (deferment, suspension, rustication, withdrawal, reinstatement) with reasons & documents | M | |
| Programme transfer with course crediting | S | |
| Biodata change requests (name change with evidence) | S | Approved changes are audited. Old values are kept |
| Student ID card data export / printing | L | |

## 8. Bursary / finance (W, St, A) — `[PHASE 3]`

| Feature | Pri | AC |
|---------|-----|----|
| Fee items & fee schedules with rule matching, instalments, approval | M | Rule overlap detected at approval |
| Invoice generation (bulk at session start; on-demand for applicants, transcripts, hostel) | M | |
| Pay online: Paystack / Flutterwave / Remita (RRR), payment status page, retry | M | Payment is credited only after verification/webhook. Double callbacks never double-credit |
| Student account statement (ledger), printable | M | |
| Receipts with QR verification | M | |
| Manual payment recording (bank teller) with evidence and approval | S | Requester ≠ approver |
| Waivers & scholarships | M | |
| Refunds | S | |
| Daily reconciliation with gateway reports; exceptions queue | M | |
| Reports: collections by fee item/programme/date, outstanding debtors, TSA revenue codes | M | |

## 9. Course registration (St, W) — `[PHASE 4]`

| Feature | Pri | AC |
|---------|-----|----|
| Offerings generated from curricula each semester. Lecturer allocation by HOD | M | |
| Student registration: pre-populated compulsory + carryovers, elective selection, live unit counter, rule validation, submit | M | All rules in [04 §5](04-business-rules.md) enforced **server-side** |
| Adviser approval queue (bulk approve, return with comment) | M | |
| Printable course registration form (with QR) | M | |
| Add/drop during window | M | |
| Late registration with automatic penalty | S | |
| Class lists per offering (export) | M | |

## 10. Examinations (W, St) — `[PHASE 5]`

| Feature | Pri | AC |
|---------|-----|----|
| Venues & capacities | M | |
| Exam timetable builder (drag-and-drop), conflict detection (student clash, venue capacity, invigilator double-booking), auto-suggest | M | Save is blocked on hard conflicts. Warnings shown for soft ones |
| Invigilator assignment & workload view | S | |
| Eligibility (registration approved, fee threshold, attendance ≥ 75% `[CONFIG]` if attendance enabled) | M | |
| Exam docket (PDF + QR) | M | Only for eligible students |
| Student & staff timetable views, ICS export | S | |
| Malpractice cases | S | |
| Attendance capture | L | |

## 11. Results (W, St) — `[PHASE 5]`

| Feature | Pri | AC |
|---------|-----|----|
| Assessment schemes per offering | M | |
| Score entry grid (keyboard-friendly, autosave drafts, offline-tolerant) + CSV upload with preview | M | Validation per component max. Optimistic locking prevents lost updates |
| Submit → HOD → Faculty → Senate → Publish workflow with comments, bulk actions | M | SoD enforced. Every transition is audited with a snapshot hash |
| Broadsheet (department/level/semester) and mastersheet views + PDF/XLSX export | M | Numbers match the engine exactly (property + fixture tests) |
| Result statistics per course (distribution, pass rate, mean) shown to approvers | M | |
| Publication with staggered notifications | M | |
| Student result view: per semester, GPA/CGPA, standing, outstanding courses, printable statement of result | M | Student sees only `PUBLISHED` (or provisional if enabled) |
| Result amendments with approvals | M | |
| Standing computation & probation/withdrawal recommendations list | M | |
| Legacy result import | M | |

## 12. Clearance, graduation, transcripts, NYSC (St, W, P) — `[PHASE 6]`

| Feature | Pri | AC |
|---------|-----|----|
| Clearance templates & cases; officer queues per unit; auto-checks (bursary, hostel) | M | |
| Degree audit per student & per class | M | Every failed rule is explained |
| Graduation list: generate eligible candidates, faculty approval, Senate approval, class of degree | M | Approved list sets `GRADUATED` status |
| Transcript requests: type, destination, fee, tracking | M | |
| Transcript generation (PDF, letterhead, signatures, QR, hash) | M | Regenerating produces identical content for the same data |
| Public verification portal (`/verify/{code}`): shows minimal details and a valid/revoked status | M | Rate-limited. No enumeration. Shows only what the document shows |
| Certificates data / printing | S | |
| NYSC mobilisation list export in the required format | M | `[VERIFY]` format with NYSC each cycle |

## 13. Hostel (St, W) — `[PHASE 7]`

| Feature | Pri | AC |
|---------|-----|----|
| Hostels/rooms/bed spaces setup and import | M | |
| Allocation rounds with eligibility & priority rules | M | |
| Student application & auto/manual allocation, hold with expiry, payment confirmation | M | No double allocation under concurrency (tested) |
| Check-in / check-out, damages → clearance | S | |
| Occupancy reports | S | |

## 14. Communications (all) — `[PHASE 7]` (basic notifications from Phase 0)

| Feature | Pri | AC |
|---------|-----|----|
| Template-based email/SMS with tenant branding | M | |
| In-app notifications center | M | |
| Announcements with audience targeting (roles, faculties, levels) and scheduling | M | Rich text sanitized server-side |
| Notification preferences (non-critical only) | S | |
| SMS cost tracking per tenant | S | |

## 15. Helpdesk (St, W) — `[PHASE 7]`

| Feature | Pri | AC |
|---------|-----|----|
| Tickets by category routed to units. **Technical issues route to the institution's IT Admin** ([01 §5.3](01-product-brief.md)) | M | End users can't open platform tickets directly |
| SLA, assignment, canned responses, attachments | S | |
| **Escalation by the IT Admin to UniVarse** (creates a linked platform ticket; replies sync back) | M | The link and every message are logged on both sides |

## 16. Reporting & analytics (W, C) — `[PHASE 7]`

| Feature | Pri | AC |
|---------|-----|----|
| Role-aware dashboards (management, dean, HOD, bursary, admissions) | M | Data scoped to the viewer's scopes |
| Standard reports: enrolment by programme/level/sex/state, results statistics, graduation outcomes, revenue | M | |
| NUC-style statistical returns export | S | `[VERIFY]` current templates |
| Scheduled report emails | L | |

## 17. Audit & compliance (W, C) — `[PHASE 0]` onward

| Feature | Pri | AC |
|---------|-----|----|
| Audit log viewer with filters, export | M | Only for `audit.view` holders. Viewing the audit log is itself audited |
| Audit hash-chain verification tool | M | Detects any modified/deleted row |
| Data subject request handling (access export, rectification) | M | [16](16-compliance-ndpa.md) |
| Retention jobs per data class | M | |

## 18. Teaching & Learning (St, W) — `[PHASE 4b]`

A product of its own ([01 §5.1](01-product-brief.md)). It can be enabled without Assessment, and vice versa. Class lists come from `registration` (events/contract), never by reading its tables.

| Feature | Pri | AC |
|---------|-----|----|
| **Course space** per course offering: overview, schedule, lecturers, enrolled students (from the approved registration) | M | Membership follows registration add/drop within minutes (event-driven). Dropped students lose access |
| Materials: files (virus-scanned), links, embeddable content, ordered by week/topic, visible from a date | M | Files are served via short-lived presigned URLs, only to members. Downloads are logged for sensitive materials |
| Course announcements (email/SMS/in-app via `comms`) | M | |
| **Live lecture engagement** ([PHASE 4b], `realtime` role): QR / short-code **attendance check-in**, **live polls**, moderated **Q&A** | M | Attendance codes rotate every ≤ 30 s and are bound to the live session (anti-sharing). 500 concurrent participants: poll/Q&A round-trip p95 ≤ 1 s. Falls back to HTTP polling if WebSocket is unavailable |
| Attendance records feed exam eligibility (docs/04 §5 attendance rule) | S | |
| **Assignments**: instructions, due date, late policy, file/text submissions, plagiarism-check hook (`[VERIFY]` provider later) | M | Submissions are immutable once submitted (resubmission creates a new version while the window is open). Server time decides lateness |
| Marking: rubric or score, feedback, release of marks | M | Released assignment marks can feed a score-sheet CA component (same contract as CA tests). Changes after release are audited |
| Discussion forum per course | L | |
| **UniVarse Live** (ADR-022, `[PHASE 4c]`): our own live lectures on a self-hosted LiveKit SFU. Join from the course page, registration-based access, lecturer publishes and students request to speak, presence-based attendance, our polls/Q&A in the call, recordings saved as materials. **Audio + slides by default**, video optional, low-data mode | S | Join tokens are minted only for registered members and expire in ≤ 10 min. Every join/leave/role change/recording is audited. Load test: 300 participants per room on constrained bandwidth. Egress cost tracked per tenant |
| Practicals: online and blended lab practicals, simulations, vendor and 3D labs | **Deferred** | Off the roadmap since 2026-11-11: a future consideration, not planned ([spec 0029](specs/0029-practicals.md) keeps the research); [01 §5.5](01-product-brief.md) |

## 19. Assessment — CA CBT (St, W) — `[PHASE 4b]`

Continuous assessment only. **Examinations are out of scope** (deferred; [01 §5.5](01-product-brief.md)). Scores reach `results` only through the `assessment.ca_scores_released` event, mapped to an `AssessmentScheme` CA component.

| Feature | Pri | AC |
|---------|-----|----|
| **Question bank** per course: MCQ (single/multiple), true/false, numeric (tolerance), short text, essay; tags, difficulty, versioning | M | Editing a question used in a published test creates a new version. Past attempts keep the version they saw |
| **CA test definition**: window, duration, attempts (default 1), pool rules (N from tag/difficulty), shuffle questions and options, show-results policy, accommodations (extra time per student) | M | Publishing **pre-generates** each candidate's paper (seeded), so start-time load is a read, not a computation |
| Eligibility: registered for the offering (and optional fee/attendance gates) | M | Ineligible students see why. Gates are `[CONFIG]` |
| **Taking a test**: server-authoritative timer, autosave per answer, **resume after disconnect** with the remaining time, auto-submit at time-out | M | No answer acknowledged by the server is ever lost (crash/reconnect tests). Answers are idempotent (`attemptId` + `questionId` + revision). Submission is exactly-once |
| **Integrity logging** (not automatic punishment): device/IP changes, focus loss / tab switches, paste events, abnormal answer timing, concurrent sessions | M | Events are recorded in an append-only attempt log and summarised for the lecturer. **No automatic penalties.** Humans decide, and decisions are audited |
| Anti-impersonation: one active session per attempt, optional photo check at start (lecturer compares to the profile photo) | S | A second device taking over the attempt is logged and requires lecturer unlock |
| **Marking**: objective items auto-marked at submit. Essays/short text manually marked with a rubric. Regrade on answer-key correction | M | A key correction re-marks all affected attempts, with old and new scores audited |
| **Release to results**: lecturer releases CA scores → `assessment.ca_scores_released` → score-sheet CA component | M | Only while the score sheet is editable (`DRAFT`/`RETURNED`). Released scores are versioned. Changes after release follow the amendment path |
| Item analysis (difficulty, discrimination, distractor stats) | S | |
| Peak load: **2,000 candidates starting within 60 s** | M | Load test is a release gate: zero lost answers, start p95 ≤ 2 s, error rate < 0.1%, and other products' p95 within SLO (ADR-020) |
| CBT for examinations, venue lockdown browser | **Deferred** | The engine is built exam-capable (sessions, venues, integrity logs) |
