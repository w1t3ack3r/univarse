# Spec 0044: Phase 2's P2-S3, staff

**Status:** **Approved by the owner on 2026-12-04, as revision 3** (Q1 to Q28, the threat row T46). **PR A merged** ([#218](https://github.com/w1t3ack3r/univarse/pull/218), the model and the API; its 19 decisions approved by the owner on 2026-12-05). **PR B merged** ([#219](https://github.com/w1t3ack3r/univarse/pull/219), the staff importer; acceptance 12 to 17; its decisions B1 to B16 approved by the owner on 2026-12-05). **PR C merged** ([#220](https://github.com/w1t3ack3r/univarse/pull/220), the screens; C1 to C12 approved 2026-12-05, C13 on 2026-12-06). **Released as `0722cf7`, deployed, and criterion 19 passed on 2026-12-06.** The defaults were then checked against the pilot institution (D1 to D5, below). Revision 1 answered the owner's review of the first draft, revision 2 the six targeted findings on revision 1, and revision 3 the four remaining points on revision 2. The last three sections map each finding to its answer and its tests.
**Phase:** 2, slice **P2-S3** of [spec 0040](0040-phase-2-institution-setup.md) ("Staff").
**Builds on:**

- [spec 0040](0040-phase-2-institution-setup.md) (approved 2026-11-26):
  - Q7, the staff model in Phase 2;
  - Q13, one import framework;
  - Q14, scopes against the loaded resource;
  - T41 (authority widening through the structure) and T42 (a bulk import becoming the attack);
- [spec 0041](0041-institution-profiles.md) (done 2026-11-26): the profile snapshot holds each type's staff categories, cadres and ranks, employment types and statuses, offices and governance bodies (its appendix). **S3 projects that part** into the institution's own tables, as S1 did for unit types. It left one question to S3: which role each office grants;
- [spec 0042](0042-org-tree.md) (done 2026-11-30): the tree, effective dates, and the `ORG_UNIT` scope. It left the unit page's leadership and staff, and "a Dean's scoped management", to S3's appointments (its Q12, Q13 and out of scope);
- [spec 0043](0043-import-framework.md) (done 2026-12-04): the engine, the bridge and UniVarse's own template. It left three things to S3:
  - the batched commit and its 50,000-row speed test (Q-A4, its acceptance 5 and 9);
  - value maps on the bridge (Q-B4);
  - the scanner's limits for large files (Q-A2);
- **the owner's Phase 2 guidance documents (2026-11-26), kept locally:** the three structural baselines' parts on staff cadres and ranks, principal officers, academic offices, governance bodies, and how appointments and authority work (rank, office, unit and membership are separate things; leaving an office never takes a rank away; history is kept);
- **the owner's synthetic pilot set (2026-11-26), kept locally:** its staff list, an HR nominal roll of academic staff. It has:
  - two staff-number formats from two HR eras;
  - rank spellings that vary;
  - departments abbreviated;
  - emails missing or in capitals, and phones in two formats or missing;
  - one vacancy row, one blank row and a formula total row;
  - one joint appointment listed twice, under two departments;
  - an employment column holding a mix of terms;
  - an "admin role" column naming offices, one of them two offices in one cell;
- the existing identity model: `user_account` (username unique, email unique, status `PENDING_ACTIVATION`, `ACTIVE`, `LOCKED` or `DISABLED`), activation by a code sent to the account's email, `role_assignment` with `validFrom` and `validTo` (grants are loaded for each request, and only those in force count), and step-up;
- **the owner's reviews (2026-12-04):** of the first draft (six items and eight gaps, answered by revision 1), of revision 1 (six targeted findings, answered by revision 2), and of revision 2 (four remaining points, answered by revision 3).

## Why

S1 built the institution's structure; nobody holds a place in it yet. Every later product needs to know who the staff are and who has authority where:
- a curriculum goes to the HOD, then the Dean, then the Senate or Academic Board (S5);
- a lecturer is assigned to a course offering (Phase 4) and enters its scores (Phase 5);
- a department's results are approved by its HOD and its faculty's board.

Today the only way to have an account is to be the institution's first administrator, and the only grants are institution-wide. S3 gives the institution its staff: who they are, where they work, their rank, and the offices that give them authority over part of the structure for a term.

**S3 is where UniVarse moves from knowing the structure to knowing who may act within it.** It's the first slice to create accounts in bulk and to grant authority over part of the tree, so it carries most of T41's and T42's controls, and its authority model is what S5's approvals and the later results and examination workflows will rely on. The decisions below favour rules the database and the policy enforce over rules people must remember.

## What exists today

- **Accounts:** `user_account` has the login username (unique, upper-case), email (unique, lower-case), phone, display name and status. An account is `PENDING_ACTIVATION` until its holder activates it: they enter their username, a 6-digit code goes to the account's email, and they choose a password. Provisioning is the only thing that creates one, for the first administrator, and emails them. Nothing sets an account `DISABLED` today.
- **Roles and grants:**
  - the 18 system roles exist in every institution, among them `INSTITUTION_ADMIN`, `REGISTRAR`, `BURSAR`, `LIBRARIAN`, `DEAN`, `HOD`, `LECTURER` and `MANAGEMENT_VIEWER`. Only four hold permissions: `INSTITUTION_ADMIN` and `REGISTRAR` (identity, structure, settings, audit), and `DEAN`, `HOD`, `LECTURER` and `MANAGEMENT_VIEWER` (`org.unit.view`). The others, `BURSAR` and `LIBRARIAN` included, hold none until their products arrive;
  - `role_assignment` has role, scope type and id, `validFrom`, `validTo`, granted by, reason and revoked at. **No route grants or revokes a role;**
  - the policy counts a unit-scoped grant only where a route checks a unit. A permission checked at the institution (the unit types, for instance) is never satisfied by one.
- **The profile snapshot** (`institution_profile`) holds, per spec 0041's appendix:
  - **staff categories** (13), **employment types** (12) and **employment statuses** (15);
  - **cadres**, each in a category. Academic, administrative and secretarial cadres have ranks in order; other cadres have none yet;
  - **offices** with a scope (institution, unit or programme);
  - **governance bodies** with their kind (academic, administrative, assembly), function and scope (institution or unit).

  Nothing reads them yet. **There are no grades** in any profile.
- **The import framework** commits all at once. Its interface declares the batched mode; nothing implements it. An import's staged rows and file are deleted 30 days after it ends (done, failed or cancelled), and at once when it expires (spec 0043 Q14).

## Decisions for approval

### The model

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q1 | **What S3 builds:**<ul><li>the staff catalogues;</li><li>staff profiles, with an account each;</li><li>units and joint appointments;</li><li>the employment history;</li><li>invitations;</li><li>offices and appointments, which grant roles;</li><li>direct role grants;</li><li>governance bodies and their members;</li><li>the staff importer, with the batched commit and value maps;</li><li>the screens.</li></ul>**Not:**<ul><li>promotions and their criteria, payroll and salary steps, leave management, recruitment;</li><li>full committee management, external (non-staff) members, and appointment eligibility rules (spec 0040 Q7);</li><li>**the programme offices** (Programme Coordinator, Level Coordinator, Course Adviser): neither projected nor appointable until S4 brings programmes and the `PROGRAMME` scope.</li></ul> | Spec 0040 Q7. A programme office projected now would sit in the table with nowhere to be held. |
| Q2 | **The catalogues, offices and bodies become the institution's own tables**, projected from its profile snapshot (by the migration for institutions already live, at assignment for new ones). **They're projected in five groups:**<ol><li>the classification: categories, cadres and their ranks;</li><li>employment types;</li><li>employment statuses;</li><li>offices (institution and unit scope);</li><li>governance bodies.</li></ol>**Each group is all or nothing,** in one transaction, and only into an institution with none of that group. A second run adds nothing, and the institution's edits are never overwritten.<br>**The institution edits them:** rename, reorder, add its own, archive. A key is made once from the first name and never changes. Nothing in use is deleted, only archived. Ranks are in order within their cadre, with other titles (Associate Professor, also titled Reader: one rank). | Spec 0042 Q1 and Q-A4's pattern. Grouping keeps a cadre from arriving without its ranks if a projection is interrupted. |
| Q3 | **Grades are the institution's own list, empty by default,** and optional on a profile. No salary scale is seeded. | Grades are salary classifications (CONUASS and others), which differ by ownership and change with agreements. Payroll is out of scope, so a seeded scale would be a claim UniVarse can't keep. |
| Q4 | **A staff profile holds only what S3's work needs** (NDPA's data minimisation):<ul><li>staff number;</li><li>title (Dr, Prof., Mr, Mrs, Ms, Engr…, free text from a suggested list);</li><li>surname, first name and other names;</li><li>email and phone, on the account;</li><li>category, cadre, rank, grade;</li><li>employment type and status;</li><li>units (Q6).</li></ul>**Not held:** date of birth, gender, state of origin, national identity numbers, address, salary, bank details, next of kin. | Each later need (retirement age, payroll) brings its own decision with its lawful basis. Every field here is one some screen in S3 needs. |
| Q5 | **Employment statuses have a class, and the class decides what a status does:**<ul><li>**`IN_SERVICE`:** Active, On Probation, Confirmed;</li><li>**`AWAY`:** on leave of any kind, sabbatical, secondment, study leave, and Pre-retirement Leave (D3; "On Retirement" until profile `@3`);</li><li>**`SUSPENDED`:** On Suspension;</li><li>**`SEPARATED`:** Retired, Resigned, Terminated, Deceased.</li></ul>**The effects of moving between classes are fixed by the transition table below.** A status the institution adds takes a class. **A status's class never changes once any profile has held it,** because changing it would change, silently, what every holder's account and authority do. **Deceased is final:** it can't be changed except as a correction of a mistaken record (step-up, a reason). | The class is what code reads; the status's name is the institution's. A Registrar who retires must stop being able to approve things on that date without anyone remembering to revoke three roles (T41). |
| Q6 | **Every unit a staff member belongs to is a dated row, `staff_unit`,** with the same guarantees as `staff_change` (Q7):<ul><li>the unit, and whether it's the primary one;</li><li>**its start:** `starts_on` (effective), `recorded_at`, who added it, and a reason (optional);</li><li>**its end, written once:** `ends_on` (effective), `ended_recorded_at`, who ended it, and a reason (required). Nothing else on the row ever changes: a trigger refuses any other update, and `DELETE` is revoked from the app's role;</li><li>**one primary unit at a time;** others are joint appointments. No share or percentage is recorded;</li><li>**a change of primary unit,** in one transaction: the old primary row ends on the effective date (with a reason), a new primary row starts on it, and if the person stays in the old unit, a joint row starts there on the same date.</li></ul>`staff_profile.primary_unit_id` is a cache of the current one. **A staff member is in a unit's scope when any of their current units is in it.** | The pilot's joint appointment works in two departments. The owner's review: unit history needs the same effective and recorded times, actor and reason as every other history. Percentages belong to workload and payroll, which aren't here. |
| Q7 | **The employment history is field by field, with two times: `staff_change`.** Append-only, each row records:<ul><li>the field (name parts, title, category, cadre, rank, grade, employment type, status, staff number);</li><li>the value before and after;</li><li>**`effective_on`**: the date it takes effect in the institution's records (today or earlier, in `Africa/Lagos`);</li><li>**`recorded_at`**: when UniVarse recorded it;</li><li>who made it, and why. A reason is required for a status, a rank change and a staff-number correction.</li></ul>**A field's value as at a date** is the change to that field with the latest `effective_on` on or before it; between two changes effective on the same day, the later recorded wins. **A back-dated change is allowed even when a later-effective change to the same field exists:** it fills the history before that change and never overrides it. The current value is the value as at today, cached on `staff_profile` and recomputed in the same transaction. Unit changes are `staff_unit`'s own dated rows (Q6). A rank change records a promotion decided elsewhere; it's never a promotion workflow. | The owner's example: a rank change recorded on 10 December, effective 1 December, with another already effective 5 December. The history then shows the first rank from 1 to 4 December and the second from 5 December on, and the current rank is still the second. Field-level rows make that a lookup per field, with no replay. |
| Q8 | **Every staff profile has its own account** (`user_account`, one to one):<ul><li>**the username is the staff number** (trimmed, upper-case; 2 to 30 letters, digits and `/ - .`), unique among every username in the institution, students' later included;</li><li>the account is created `PENDING_ACTIVATION` with no password;</li><li>**a staff number can be corrected** (step-up, a reason). The correction, in one transaction: changes the username; **voids every outstanding activation and reset code** for the account; ends its sessions; and, if the account is active, emails its holder. The old number is kept in `staff_number` and never reused.</li></ul> | The documents and [05](../05-modules-and-features.md) log staff in by staff number. A code issued against the old username must not work after it changes. A separated person's profile and account are kept, disabled, for the history. |

#### Q5's transition table

An account can be held disabled for more than one reason. **`account_hold`** (new) records each hold:

- the account, and the reason: `EMPLOYMENT_SUSPENDED`, `EMPLOYMENT_SEPARATED` or `ADMINISTRATIVE`;
- when it was placed (recorded), the effective date of the status that placed it, and who placed it;
- when it was lifted, by whom, and why (`status_changed`, `superseded_by_separation`, `re_employed`, …);
- **`restore_to`:** the account's status just before the first of its unlifted holds was placed (`ACTIVE`, `LOCKED` or `PENDING_ACTIVATION`). A hold placed while another is unlifted inherits that one's `restore_to`.

Holds are append-only, except the lift, written once. **The account is `DISABLED` while any hold is unlifted.** Lifting one hold never lifts another, so ending a suspension can't reactivate an account disabled for a security reason. **When the last hold is lifted, the account returns to its `restore_to`:** a `LOCKED` account comes back `LOCKED`, with its lock (`lockedUntil`, the failed-login count) untouched, so a hold never clears a lockout; an account never activated comes back `PENDING_ACTIVATION`. **Accounts already `DISABLED` before this release** (none are expected: nothing sets the status today) get an `ADMINISTRATIVE` hold in the migration, restoring to `ACTIVE` if the account has a password and `PENDING_ACTIVATION` otherwise; the migration reports their count. **No new account status is added:** a new value in `user_account.status` would stop the rollback images reading accounts (spec 0042 Q16's lesson).

| From → to | Account | Sessions | Appointments | Direct grants and memberships | Step-up |
| --- | --- | --- | --- | --- | --- |
| `IN_SERVICE` ↔ `AWAY` | Unchanged | Unchanged | **Keep granting**, unless an acting appointment covers one (Q11) | Unchanged | No |
| any → `SUSPENDED` | `EMPLOYMENT_SUSPENDED` hold placed | **Ended at once** | Kept, but **grant nothing** while suspended; an acting appointment may cover them | Kept; grant nothing while the account is disabled | Yes, with a reason |
| `SUSPENDED` → `IN_SERVICE` | That hold lifted (`status_changed`); still `DISABLED` if another hold remains, otherwise back to its `restore_to` | — | Grant again for what's left of their dates; **any acting cover of them ends** (Q12: the holder has returned) | Count again | Yes, with a reason |
| `SUSPENDED` → `AWAY` | That hold lifted, as above | — | **Any acting cover of them stays:** the holder is away, so the cover still has its reason, and a covered appointment grants nothing until the cover ends. One not covered grants again | Count again | Yes, with a reason |
| `AWAY` → `IN_SERVICE` | Unchanged | Unchanged | **Any acting cover of them ends** (Q12) | Unchanged | No |
| `SUSPENDED` → `SEPARATED` | In one transaction: `EMPLOYMENT_SEPARATED` placed (inheriting the suspension's `restore_to`), then `EMPLOYMENT_SUSPENDED` lifted (`superseded_by_separation`). An `ADMINISTRATIVE` hold is untouched. The account stays `DISABLED` throughout | Already ended | **Every current and future one ends** on the effective date, and any acting cover of them ends with them | **End** on the effective date | Yes, with a reason |
| any other → `SEPARATED` | `EMPLOYMENT_SEPARATED` hold placed | **Ended at once** | **Every current and future one ends** on the effective date, and any acting cover of them ends with them | **End** on the effective date | Yes, with a reason |
| `SEPARATED` → `IN_SERVICE` (re-employment) | That hold lifted, as above | — | **Nothing is restored:** new appointments are made | **Nothing is restored** | Yes, with a reason |
| `Deceased` → any | Only a correction of a mistaken record | — | Nothing is restored | Nothing is restored | Yes, with a reason |

**Re-employment** reuses the same profile and staff number, so the history is one record, and it's recorded as a status change with the reason. **Work running on a person's behalf stops when their account is held:** an import they committed is checked before each batch (Q25).

**A back-dated status change** (a separation recorded on 10 December, effective 1 December): the history and the grants record the effective date, and the account, its sessions and its holds change when it's recorded, since an account can't be disabled in the past. Q13 says how grants record both times, and what is done about anything the person did in between.

### Authority

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q9 | **Invitations are an explicit action, never a side effect, and need step-up:**<ul><li>"Invite" on a staff page, or for selected staff, or "every pending staff member with an email" in one unit's scope. Never by creating or importing staff;</li><li>the invitation is an email to the account's address, as provisioning's is: the username, and the link to activate. **The confirmation lists the emails to be sent, and marks each account that bears authority** (Q10);</li><li>**at most one invitation per account in 24 hours;**</li><li>each is audited (`staff.invited`, with the count for a bulk invite);</li><li>staff without an email are listed, and can't be invited until one is added.</li></ul> | An HR roll's email column is often wrong (the pilot's are missing or in capitals). Importing, checking, then inviting means a typo is fixed before anyone receives an account (T46). Step-up on every invite costs one confirmation per batch, and an invite is where an account becomes reachable. |
| Q10 | **An account "bears authority" when it holds, or will hold:**<ul><li>a current or future appointment, **whether or not its office grants a role today** (an office's role can be set later);</li><li>a current or future direct grant;</li><li>a current or future governance membership.</li></ul>**For such an account, changing its email:**<ul><li>needs step-up, voids every outstanding activation and reset code, and is audited;</li><li>**if the account isn't activated yet, needs a second person's approval:** the change is held, unapplied, until another holder of `staff.profile.manage` in scope approves it. Nobody approves their own. No invitation can be sent while a change is held;</li><li>if the account is active, goes through spec 0032's correction (the old address is told).</li></ul>An account bearing no authority has its email changed with `staff.profile.manage`, voiding outstanding codes. | The owner's T46 point: whoever controls the email at activation inherits the account. For an account that carries authority, one person must not be able to point it at an address of their choosing and then invite it. |
| Q11 | **Offices become the institution's own table, `office`**, projected from the profile (Q2), institution and unit offices only (Q1):<ul><li>key, name, scope (`INSTITUTION` or `UNIT`), status;</li><li>**the role it grants**, or none (Q13);</li><li>**single-holder or many,** by key: single for `institution_head`, `registrar`, `bursar`, `librarian`, `college_provost`, `dean`, `department_head` and `director`; many for `deputy_institution_head`, `deputy_dean`, `deputy_department_head`, `examination_officer`, `siwes_coordinator` and `teaching_practice_coordinator`;</li><li>**for a unit office, the unit types it may be held in,** by key: `college_provost` in a `college`; `dean` and `deputy_dean` in a `faculty` or `school`; `department_head`, `deputy_department_head` and `examination_officer` in a `department` or `academic_unit`; `director` in a `directorate`, `administrative_department`, `institute` or `centre`; the SIWES and Teaching Practice coordinators in a `department`, `faculty` or `school`. The institution edits them.</li></ul>The institution renames an office, adds its own, changes its unit types, and archives it. | An office is authority, separate from rank (the documents' central point). Holding an office where it doesn't apply (an HOD of a faculty) is refused. |
| Q12 | **An appointment** is a staff member in an office, at a unit (for a unit office), from a start date to an optional end date, with a reason, **substantive or acting:**<ul><li>**the start may be in the future** (up to a year ahead) or back-dated; the end is optional (a term);</li><li>**a single-holder office has at most one substantive holder** at a unit on any day;</li><li>**an acting appointment either fills a vacancy, or covers a named substantive appointment** (`covers_appointment_id`). It may cover one only if, on the acting appointment's start date, the substantive holder's status class is `AWAY` or `SUSPENDED`. At most one acting appointment covers a substantive one on any day, and at most one acting holder fills a vacancy;</li><li>**while an acting appointment covers a substantive one, the substantive holder's grant from it doesn't count:** only one person exercises the office at a time. When the cover ends, the substantive grant counts again for what's left of its dates. **An acting appointment never outlives its reason.** In the same transaction as the event, it ends, with an `appointment_change` recording the effective end, the recorded time, the actor and the reason:<ul><li>**the covered holder returns to service** (`AWAY` or `SUSPENDED` → `IN_SERVICE`, effective R): the cover ends at the end of the day before R (`covered_holder_returned`), and the substantive grant counts again from R. **A suspension lifted into `AWAY` isn't a return:** the cover stays until the holder is back in service;</li><li>**the covered appointment ends** (its term, an early end, a separation): the cover ends with it (`covered_appointment_ended`). A vacancy that follows gets its own acting appointment, if the institution wants one;</li><li>**a substantive appointment fills the vacancy an acting one holds** (starting S, now or in the future): the acting one ends at the end of the day before S (`vacancy_filled`). A future S changes nothing until then; nothing needs to run on the day;</li></ul>The acting holder and, for a return, the substantive holder are told (Q28);</li><li>**ending one early, extending it, or cancelling it** (a mistake) is recorded in `appointment_change` (append-only) with a reason. An early end is on a date, or **"now"** (a removal for cause), which ends the grant at that moment. An appointment is never deleted;</li><li>a `SEPARATED` staff member can't be appointed;</li><li>**nobody appoints themselves,** or ends or extends their own appointment.</li></ul> | Authority with a term, written down: "with effect from 1 August, for three years". The owner's reviews: an acting holder must not share the office with the holder they cover, "acting" must mean covering someone who is actually away or a vacancy, and acting authority must not go stale once its reason has gone. |
| Q13 | **An appointment's authority is a set of dated grants, and their history is kept:**<ul><li>each grant is a `role_assignment` with the office's role, scope `INSTITUTION` for an institution office or `ORG_UNIT` on the appointment's unit, linked to the appointment (`appointment_id`);</li><li>**the grant's periods are the appointment's dates, less any days an acting appointment covers it** (a pure function in `packages/domain`). `validFrom` is a period's first moment and `validTo` the moment after its last day, in `Africa/Lagos`; "now" ends one at that moment;</li><li>**a grant row is immutable, with one write-once revocation.** Its role, scope, `validFrom`, `validTo`, appointment and grantor never change. Revoking it writes, once and together:<ul><li>**`revoked_effective_at`:** when the grant stops counting in the institution's records (may be in the past);</li><li>**`revoked_at`:** when UniVarse recorded the revocation (always now);</li><li>who revoked it, and the reason (`appointment_ended`, `covered`, `separated`, `office_role_changed`, …).</li></ul>A trigger refuses any other update, and a second revocation; `DELETE` is revoked from the app's role (the tenant purge runs as the tables' owner and still removes them, as it does `audit_event`). A grant counts at time T when `validFrom` ≤ T, T < `validTo` (if set), and T < `revoked_effective_at` (if set). **Every change to an appointment writes new rows** for what now applies and revokes the ones that no longer do, in the same transaction: an extension adds a row from the old end to the new one, a cover revokes the substantive row from the cover's start and adds one for after it. So who held which role, when it counted, when UniVarse knew, and why, are always readable;</li><li>**a back-dated end** (a separation effective 1 December, recorded 10 December) revokes with `revoked_effective_at` on 1 December and `revoked_at` on 10 December. Authorisation is decided at request time, so the grant counted until the 10th. **Anything the person did between the effective and recorded times is an integrity signal, never undone automatically:** the staff page lists their audited actions in that window for a person to review (invariant 12);</li><li>**changing an office's role** (Q15: `identity.role.assign` and step-up), at a moment M:<ul><li>past appointments keep the grants they had;</li><li>a current appointment's old-role grant ends at M, and a new-role grant runs from M to its end;</li><li>a future appointment's grants are replaced by new-role grants from its start;</li><li>the confirmation counts the holders affected.</li></ul></li></ul> | Grants are already checked for each request against their dates, so an appointment ends on its date with nothing to run (T41). The owner's reviews: a role change must never give a past appointment a role it didn't have, the old grants must stay traceable, and a back-dated end must be recorded as one, with both times, rather than rewriting what was true when the person acted. |
| Q14 | **A role can be granted only at the scopes it allows:** `role.grantable_at`, a list of the existing `ScopeType` values (new column, expand only, default `{INSTITUTION}`). **The enum already holds `PROGRAMME`, `COHORT`, `COURSE_OFFERING` and `HOSTEL`,** so S4 adds `PROGRAMME` to a role's list as data, with no schema change, and Phase 4 adds `COURSE_OFFERING` the same way. Seeded:<ul><li>**institution only:** `INSTITUTION_ADMIN`, `REGISTRAR`, `BURSAR`, `LIBRARIAN`, `MANAGEMENT_VIEWER`, `ADMISSIONS_OFFICER`, `BURSARY_OFFICER`, `EXAMS_RECORDS_OFFICER`, `HELPDESK_AGENT`;</li><li>**unit only:** **`DEAN`, `HOD` and `LECTURER`.** A Dean or HOD is always of a unit; a Dean "of the institution" is a different office. A lecturer belongs to a department, and their course work comes with `COURSE_OFFERING` in Phase 4. A role meant institution-wide is a different role (`MANAGEMENT_VIEWER`, for instance). `LEVEL_ADVISER` is unit only until S4 adds `PROGRAMME`;</li><li>**either:** `STUDENT_AFFAIRS_OFFICER`, `HOSTEL_OFFICER`, `CLEARANCE_OFFICER` (central or in a hall or faculty);</li><li>**neither, by staff routes:** `STUDENT` and `APPLICANT`, which their own phases grant.</li></ul>`STUDENT` and `APPLICANT` keep `{INSTITUTION}`, which their own phases use; the staff routes never grant them.<br>**Where it's enforced, three times:**<ol><li>**in the one grant use case** that every route, office and import goes through;</li><li>**by a trigger** on every new `role_assignment` row, whoever writes it;</li><li>**by the policy:** a grant whose scope isn't in its role's list **counts for nothing**, as a malformed grant already doesn't (spec 0018 D4). A legacy or hand-made row can't keep authority its role no longer allows.</li></ol>**Grants made before this release:** the migration revokes every unrevoked grant outside its role's list (Q13's write-once revocation: `revoked_effective_at` and `revoked_at` both the migration's moment, the reason `scope_not_grantable`, no person as revoker), and reports their count. Revoking, not only ignoring, matters for the rollback images: they already skip revoked grants, so an institution-wide Lecturer stops counting under them too. **They aren't recreated automatically:** the right unit isn't known, so the institution re-grants them through an appointment or a direct grant (Q16).<br>**Fixtures:** the development seed's demo lecturer gets a staff profile whose primary unit is **a real department** (the seed's Computer Science department under its Faculty of Science, matched by code and created only if absent), and their `LECTURER` grant is on that department, as Q16 requires, never the root: a grant on the root covers the whole tree (spec 0042 Q13). The integration harness grants the unit-only roles on a department too, and **on the root only in a test that's about whole-tree access, named so.** The stack's demo tenants follow on the next deploy's seed.**A unit office can grant only a role grantable at `ORG_UNIT`, and an institution office only one grantable at `INSTITUTION`.** **No office may grant a role that holds `identity.role.assign`** (so not `INSTITUTION_ADMIN`): authority to grant authority is given only directly. Direct grants obey the same scopes. | The owner's reviews: a unit office must never carry institution-wide administration, the column must take S4's `PROGRAMME` without a redesign, Dean, HOD and Lecturer don't need institution-wide grants, and an existing institution-wide grant mustn't keep its authority after the migration. The use case stops the grant being made, the trigger stops it being written, and the policy stops it counting. |
| Q15 | **Which role an office grants is a grant decision:** setting or changing it needs `identity.role.assign` as well as `staff.catalogue.manage`, with step-up. **Default roles, by the office's stable key, never its title** (each role exists; what each holds after S3 is in Q19's table):<ul><li>`institution_head` and `deputy_institution_head`: `MANAGEMENT_VIEWER`. That's the Vice-Chancellor, the Rector, and **a college of education's Provost**, whose office is `institution_head`, with their deputies;</li><li>`registrar`: `REGISTRAR`; `bursar`: `BURSAR`; `librarian`: `LIBRARIAN`;</li><li>`college_provost` (the head of a college within a university) and `dean`: `DEAN`;</li><li>`department_head`: `HOD`;</li><li>`deputy_dean` and `deputy_department_head`: none (D1, 2026-12-06; `DEAN` and `HOD` before it). A deputy acts for the head through an acting cover (Q12);</li><li>`director`, `examination_officer`, `siwes_coordinator` and `teaching_practice_coordinator`: none until a product gives them work.</li></ul>Two offices may share a title ("Provost") and never a key, so the projection maps keys, and a renamed office keeps its role.`BURSAR` and `LIBRARIAN` hold no permissions yet: appointing a Bursar records the office and grants nothing usable until the bursary product. | Otherwise the Registrar, who manages offices, could map an office to a powerful role and appoint someone to it. The review asked that every default role exist, with its permissions stated: they do, and Q19 states them. The owner's third review: defaults are by key, so a college of education's Provost (the head of the institution) can't be confused with a university college's Provost. |
| Q16 | **Direct role grants** (`identity.role.assign`, the first route to use it): a role, at the institution or on a unit (within Q14's scopes), from and to dates, and a reason, with step-up. For roles that come with a job rather than an office (an Admissions Officer, a Lecturer). **The target is validated:**<ul><li>**`DEAN` and `HOD` are never granted directly,** only through an appointment, so an office's eligibility (its unit types, single holder, no self-appointment) can't be bypassed. A role marks this with `role.direct_grant` (new, default true; false for `DEAN` and `HOD`);</li><li>**a unit-scoped direct grant must be on one of the person's current units** (Q6), never a unit they don't work in, and never the root;</li><li>**a role may limit the kinds of unit it's granted on:** `role.grantable_unit_kinds` (new; empty means any). `LECTURER` is `ACADEMIC` or `RESEARCH`, so a Lecturer grant is on a department, school or institute where the person works, never on the Registry;</li><li>**when the person leaves that unit** (its `staff_unit` row ends), the grant is revoked in the same transaction, effective the same day (`unit_left`).</li></ul>**A grant from an appointment can only be changed through the appointment.** Nobody grants a role to themselves. Revoking ends the grant now and keeps the row. | Not every role is an office. One rule for both paths: dated, scoped by Q14, reasoned, stepped up, audited, never self-granted. The owner's third review: a direct grant mustn't be a way round an office, and a Lecturer's grant must sit where the Lecturer actually works. |
| Q17 | **Governance bodies become the institution's own table, `governance_body`** (Q2): key, name, kind, function, scope (institution or unit), status. **Membership:**<ul><li>a staff member, a position (`CHAIR`, `SECRETARY`, `MEMBER`), and start and optional end dates. For a unit body (a Faculty Board), also the unit it sits for;</li><li>**ex officio** is a flag on the membership, not derived from offices yet;</li><li>**membership grants no role.** S5's approval chain checks membership when a body decides;</li><li>a separated member's memberships end (Q5).</li></ul>The institution creates, renames and archives bodies. | The documents keep bodies apart from the tree and from offices. Deriving ex officio membership from offices is full committee management, which is later. |

### Permissions and visibility

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q18 | **Permissions, each with one job:**<ul><li>**`staff.profile.view`:** see staff in scope, with the fields in Q20's table marked "view";</li><li>**`staff.profile.manage`** (privileged): create and edit profiles, units, contact details and statuses; invitations (step-up); approving another person's held email change (Q10). Status changes into or out of `SUSPENDED` or `SEPARATED`, and staff-number corrections, also need step-up;</li><li>**`staff.appointment.manage`** (privileged, step-up): appointments;</li><li>**`staff.catalogue.manage`** (privileged, step-up): the staff catalogues and offices, at the institution's scope only. An office's role also needs `identity.role.assign` (Q15);</li><li>**`governance.body.manage`** (privileged, step-up): governance bodies and their members, at the institution's scope;</li><li>**`identity.role.assign`** (existing, step-up): direct grants and offices' roles.</li></ul>**Scope:** a staff profile's context is `ORG_UNIT` with the paths of its current units (Q22). An appointment is checked on its unit and on the staff member: both must be in the actor's scope. | One permission, one boundary. Bodies leave the catalogue permission, as the owner's review suggested. |
| Q19 | **The roles after S3** (seeded; institutions edit roles later, S7):<ul><li>**`INSTITUTION_ADMIN`:** every permission above;</li><li>**`REGISTRAR`:** all but `identity.role.assign`. The Registry keeps the staff establishment and makes appointments; offices' roles and direct grants stay with the institution's administrator;</li><li>**`DEAN` and `HOD`:** `org.unit.view` and `staff.profile.view`, in their appointment's scope. **Their scoped management of staff and of the structure stays deferred, explicitly.** S3 builds what it needs (scoped grants through appointments). Which management a Dean or HOD gets is decided with the work that needs it: S5's curriculum approvals for academic decisions, or S7, where roles become editable, for structure management;</li><li>**`MANAGEMENT_VIEWER`:** `org.unit.view` and `staff.profile.view` (institution);</li><li>**`LECTURER`:** `org.unit.view`, unchanged;</li><li>**`BURSAR`, `LIBRARIAN` and the other roles:** nothing yet.</li></ul> | The owner's review: spec 0042 left "a Dean's scoped management" to S3, and S3 settles it by deferring it, by name, to the slices whose work it is, rather than leaving it implicit. Giving HODs establishment powers now would make every department its own Registry. |
| Q20 | **What each permission shows:**<ul><li>**view:** staff number, title, names, current units, category, cadre, rank, current offices, current memberships, and **whether the person is in service, away or separated**. A suspension shows as "away" to a viewer;</li><li>**manage only:** email and phone; the exact employment status (a medical leave, a suspension); employment type; grade; the history; unit and appointment history; account state (invited, activated, holds); roles and their sources;</li><li>**filters** offer only the fields the person can see.</li></ul>**The unit page's Leadership and Staff sections need `staff.profile.view`** in scope. `org.unit.view` alone never shows a person. | A colleague's leave type, suspension or contact details aren't a viewer's business. The unit page mustn't become a way round the staff permission. |
| Q21 | **Who can see an appointment:** office holders are visible to anyone with `staff.profile.view` covering the unit, as "Leadership". Acting covers, ended and cancelled appointments, and the reasons, need `staff.appointment.manage`. | Who leads a unit is part of the structure; why someone was removed is not. |
| Q22 | **The policy's `ORG_UNIT` context takes several paths** (any one covering is enough), built from the **loaded** staff member's current units. A unit's own context stays one path. | A joint appointment puts a person in two departments; either HOD may see them. |

### The import

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q23 | **The staff importer** (on spec 0043's engine; its permission is `staff.profile.manage`, and offices need `staff.appointment.manage` too):<ul><li>**fields:** staff number (the key), title, surname, first name, other names, full name, email, phone, unit (by code or name), category, cadre, rank (by name or other title), grade, employment type, status, office, appointed from;</li><li>**value maps** on the bridge (Q-B4's deferral): a cell value to the catalogue entry meant, saved with the mapping. **Suggestions are offered only where the meaning is certain:** a rank's own other titles and abbreviations of that same rank (`SL`, `Snr. Lecturer` → Senior Lecturer). **Employment terms are never suggested:** "Full-time" doesn't mean Permanent/Pensionable, so the person maps each one, or leaves it unmapped and the rows are in error. **Every value in the file must be mapped or be an exact entry** before commit;</li><li>**category and cadre** may come from the rank: a rank sits in one cadre, in one category;</li><li>**a full name is split** only when the parts aren't given: the surname is the part before a comma, or the part in capitals when the rest isn't. **Any other split** (the last word as surname, an all-capitals name, a compound surname) **is marked "to confirm"** in the preview, each with the proposed split. The person confirms them, row by row or all at once, or maps separate name columns. Commit is held until every row is confirmed;</li><li>**a row whose staff number was in UniVarse before the import began is "already there".** The import never changes an existing profile: differences are warnings, and changes are made on the staff page (spec 0043 Q9's rule);</li><li>**a row with no staff number** is a note, a vacancy or a total row (spec 0043 Q5), and is listed as not read;</li><li>**UniVarse's own template** for staff (spec 0043 Q-B1), with the institution's ranks, units, types and statuses as drop-downs.</li></ul> | The owner's review: a value map is a statement about what a term means, so UniVarse proposes only what can't be wrong, and a name split UniVarse can't be sure of is the person's to confirm. Updates by import stay out, as spec 0043 decided. |
| Q24 | **One person, one group of rows, in one batch:**<ul><li>**before anything is committed,** rows are grouped by staff number. A group is one person when its rows agree on everything but the unit and the office (the pilot's joint appointment); otherwise every row in it is in error. **The first row's unit is the primary one**, and the preview says so;</li><li>**offices:** the office column takes one or more offices (`Dean / HOD` is two). A unit office is held at its row's unit, or at the nearest ancestor of a type the office may be held in (a Dean listed in a department is Dean of its faculty). An office that can't be placed is that row's error. Appointments from an import start on "appointed from", or the import's "Takes effect" date, and are substantive with no end. The preview shows each one and where it lands;</li><li>**the batched commit** (spec 0043 Q11, Q-A4): batches of about 500 rows `[CONFIG]`, **made of whole groups, so a person's rows are never split between batches.** Each batch is one transaction that also marks its groups done;</li><li>**three cases, told apart:**<ul><li>**there before the import began:** "already there" (above);</li><li>**created by this import** (an earlier batch, or before a restart): recognised by its done mark, and never written again;</li><li>**taken by someone else since the check:** that group fails its re-check (spec 0043 Q12). The import stops there, with the batches before it written and the error shown; the person can skip it and continue;</li></ul></li><li>**the row limit for staff is 50,000,** and reading and checking 50,000 rows takes under 5 minutes on the CI runner;</li><li>the scanner's limits (spec 0043 Q-A2) are measured with a 50,000-row workbook, and raised only if it needs them, as an owner's decision with the measurement.</li></ul> | The owner's review found the batch-boundary bug: a joint appointment split across two batches would have looked "already there" in the second. Grouping first, and batching by group, makes that impossible. |
| Q25 | **Each batch re-checks everything it relies on** before it writes, in its own transaction:<ul><li>the committing person's account is active, with no hold;</li><li>their grants **as they are now** still include `staff.profile.manage`, and `staff.appointment.manage` for offices, covering each group's units;</li><li>the import hasn't been cancelled;</li><li>each group still passes its checks (uniqueness included).</li></ul>A failure of the first three stops the import, says why, and writes nothing more. **This replaces spec 0043 Q-A3's "grants as they were at the commit" for batched imports.** | The owner's review: a long import must stop when the person behind it loses the authority to run it, not only when their account is held. An all-at-once import is one transaction, so Q-A3 stays right for it. |
| Q26 | **An import of staff creates accounts, so it is held harder** (T42, T46):<ul><li>step-up at commit, as every import;</li><li>accounts are `PENDING_ACTIVATION`, and **nothing is emailed:** invitations follow (Q9);</li><li>no password column exists, and one in the file is never read (the bridge offers no field for it);</li><li>the import's audit records its counts: staff created, accounts created, appointments made.</li></ul> | Bulk account creation and bulk authority are the two things T42 is about. Keeping invitations separate is the check between them and a live account. |

### Screens and notices

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q27 | **The screens** (PR C, through `/impeccable` with `--target apps/web`), each showing only Q20's fields for the person's permission:<ul><li>**Staff:** a list with search and filters, and bulk invite;</li><li>**a staff member's page:** profile, units, appointments, memberships, roles and their source, the history, invite, holds;</li><li>**Offices:** each office's holders by unit, vacancies, acting covers, and terms ending in the next 60 days;</li><li>**Governance bodies:** each body's members;</li><li>**Staff settings:** the catalogues and offices;</li><li>**the unit page** gains Leadership and Staff (Q20);</li><li>"Import staff" on Staff and on Imports;</li><li>**held email changes** waiting for a second person (Q10).</li></ul> | What S3's journeys need, with no placeholder sections. |
| Q28 | **Emails about authority:**<ul><li>**what is told:** an appointment made, ended early or cancelled; an acting cover starting or ending, to both holders; a role granted or revoked directly; a hold placed or lifted; **an office's role changed**, to every holder of a current or future appointment to it, saying what their office gives from when;</li><li>**who is told: an account that has been activated** (it has a password), **whatever its status before or after the change.** A suspension or separation disables the account in the same transaction, and the person is still told: it's their account and their authority. An account never activated isn't emailed: it has never confirmed the address is theirs (T46), and its holder learns of their appointments when invited;</li><li>**how:** through the outbox in the same transaction as the change. The change never depends on the email, and the relay retries a failed send.</li></ul>**No outbox event** for other products yet (spec 0042 Q15's rule). | A person learns at once that they've been given or lost authority, so a wrong or fraudulent change is noticed by the one person sure to notice it (T41, T46). The owner's review: a suspended account is disabled by the same transaction, so eligibility is decided by activation, not by the status after the change. |

## ADRs

None. S3 uses the policy, the profile pattern (ADR-039) and the import framework (ADR-040) as they are. Q22 widens the `ORG_UNIT` context, and Q14 restricts where roles are granted, both within ADR-028.

## Threats

**A new row, T46: the wrong person activates a staff account.**

| # | Threat | Vector | Controls |
| --- | --- | --- | --- |
| T46 | **The wrong person activates a staff account** | An HR roll or a typing slip puts someone else's email on a staff account; or an insider changes a not-yet-activated account's email to their own, then invites and activates it. Either way, that person inherits the account's authority | Accounts are created with no email sent; invitations are explicit, stepped up, and list the accounts bearing authority (Q9); an email change voids outstanding codes; **for an account bearing authority (Q10), an email change needs step-up, and before activation a second person's approval**; a staff-number change voids codes and ends sessions (Q8); privileged grants already need MFA before they count; the appointment email goes to the account's address; the staff page shows when the account was activated; every invite, change and activation is audited |

**And two of spec 0040's take effect:**

- **T41, authority widening through the structure:**
  - an appointment's grant ends on its date, with nothing to run, and "now" ends it at once;
  - only one of a substantive holder and their acting cover exercises the office on any day (Q12, Q13);
  - a separation ends every appointment and grant on its date, and a suspension stops them counting;
  - nobody appoints themselves or grants themselves a role;
  - roles are granted only at the scopes they allow, and no office grants the power to grant (Q14);
  - which role an office grants is decided only by those who may grant roles (Q15);
  - every appointment, end and grant needs step-up, and is audited with its dates and reason; grant history is never rewritten (Q13);
  - a long import stops when its committer loses the authority to run it (Q25).
- **T42, a bulk import becoming the attack:**
  - the staff import creates `PENDING_ACTIVATION` accounts only, with no email;
  - a row limit of 50,000;
  - no password field;
  - names, emails and phones never reach a log, an error or a trace (spec 0043 Q15);
  - the staged rows are deleted 30 days after the import ends (spec 0043 Q14: done, failed or cancelled; at once when expired).

**Personal data:**
- staff names, emails and phones are personal data. Only Q4's fields are held;
- contact details and the exact status are shown only to those who manage profiles (Q20);
- the audit records ids, never names or contacts.

## The API (`@Product('core')`)

| Route | Permission | Notes |
| --- | --- | --- |
| `GET /staff` | `staff.profile.view` | Paged; `?q=` (name or number), `?unitId=`, `?categoryId=`, `?rankId=`, `?serviceState=`; for `staff.profile.manage` also `?statusId=`, `?invited=`, and (PR C) `?invitable=`: not invited yet, with an email, not separated, in the units the caller manages |
| `GET /staff/desk` (PR C) | `staff.profile.view` | Three counts for the Staff page's desk: held email changes asked for by someone else, terms ending in the next 60 days, staff not invited yet; each in the caller's scope, `null` without its permission |
| `GET /staff/roles` (PR C) | `staff.profile.view` | The roles a staff member may be granted (never Student or Applicant), with their scopes, whether they're granted directly and whether they grant roles |
| `POST /staff` | `staff.profile.manage` | Creates the profile and its account |
| `GET /staff/:id` | `staff.profile.view` | Q20's fields for the caller's permission; `ETag` |
| `PATCH /staff/:id` | `staff.profile.manage` | `If-Match`; an effective date and, where Q7 says, a reason |
| `GET /staff/:id/history` | `staff.profile.manage` | |
| `POST /staff/:id/units`, `POST /staff/:id/units/:unitId/end` | `staff.profile.manage` | |
| `POST /staff/:id/email` | `staff.profile.manage` | Applied, or held for a second person (Q10) |
| `GET /staff/email-changes`, `POST /staff/email-changes/:id/approve`, `/reject` | `staff.profile.manage` | Never one's own |
| `POST /staff/:id/invite`, `POST /staff/invite` | `staff.profile.manage` | Step-up. The bulk route takes ids or a unit, and returns the count sent |
| `GET /appointments` | `staff.profile.view` | Current holders; with `staff.appointment.manage`, also covers, ended and cancelled ones and reasons (Q21). `?officeId=`, `?unitId=`, `?current=`, `?endingWithin=` |
| `POST /appointments`, `POST /appointments/:id/end`, `/extend`, `/cancel` | `staff.appointment.manage` | Each with a reason |
| `GET /staff/:id/roles` | `staff.profile.manage` | Each grant with its source |
| `POST /staff/:id/roles`, `POST /staff/:id/roles/:grantId/revoke` | `identity.role.assign` | Grants from appointments are refused here |
| `GET /staff/catalogues`, `GET /offices` | `staff.profile.view` | |
| `GET /offices/vacancies` (PR C) | `staff.profile.view` | Each single-holder office with no substantive holder today, at each active unit of a type it allows in the caller's scope (institution offices to an institution-wide viewer only), with a vacancy's acting holder |
| `PUT /staff/catalogues`, `PUT /offices` | `staff.catalogue.manage` | An office's role also needs `identity.role.assign` (Q15) |
| `GET /governance-bodies`, `GET /governance-bodies/:id` | `staff.profile.view` | |
| `POST /governance-bodies`, `PATCH /governance-bodies/:id` | `governance.body.manage` | Create, rename, archive |
| `POST /governance-bodies/:id/members`, `POST .../members/:memberId/end` | `governance.body.manage` | |

Each write is idempotent by its `Idempotency-Key` and audited in the same transaction as its change (`staff.created`, `staff.changed`, `staff.invited`, `staff.email_change.held`, `appointment.made`, `appointment.ended`, `role.granted`, `role.revoked`, `account.hold.placed`, `governance.member.added`, …). Out of scope is 404.

## The data (tenant, forced RLS)

- **The catalogues:** `staff_category`, `staff_cadre`, `staff_rank` (cadre, position, other titles), `staff_grade`, `employment_type`, `employment_status` (class, final). Each has key, name, order, status, version.
- **`staff_profile`:** user id (unique), staff number (unique), title, surname, first name, other names, category, cadre, rank, grade, employment type and status, primary unit (a cache), version.
- **`staff_unit`** (Q6: immutable except its write-once end), **`staff_number`** (every number used), **`staff_change`** (Q7, append-only).
- **`account_hold`** (Q5): with `restore_to`, and the write-once lift.
- **`staff_email_change`** (Q10: held changes, their approver and outcome).
- **`office`** and `office_unit_type`; **`appointment`** (with `covers_appointment_id`), and **`appointment_change`** (append-only: kind, effective date, recorded time, actor, reason).
- **`role_assignment`:** new nullable columns `appointment_id`, `revoked_effective_at`, `revoked_by_id`, `revoke_reason`; the trigger making a row immutable but for its write-once revocation (Q13). The existing `revoked_at` is the recorded time. **`role`:** `grantable_at` (`ScopeType[]`, default `{INSTITUTION}`), `direct_grant` (default true) and `grantable_unit_kinds` (empty: any) (Q14, Q16).
- **`governance_body`** and `governance_membership`.

Every table has `tenant_id` and forced RLS. `pnpm rls:check` covers each. **Expand only:** new tables and new columns with defaults; no new enum value in an existing column. Nothing is dropped.

## Acceptance criteria

Each PR meets its own criteria before it's merged; PR A isn't done because its routes answer.

**PR A, the model and the API:**

1. **Projection:**
   - every institution already live has its profile's five groups after the migration;
   - a new institution has them at assignment;
   - an institution with part of a group gets nothing of that group;
   - a second run adds nothing, edits are kept, keys never change;
   - no programme office is projected;
   - **office defaults are by key:** in a college of education, `institution_head` (the Provost) maps to `MANAGEMENT_VIEWER`; in a university, `college_provost` maps to `DEAN` with `dean`, and the deputies to no role (D1); renaming an office's title changes nothing about its role.
2. **Staff and accounts:**
   - creating a staff member creates a `PENDING_ACTIVATION` account with the staff number as its username and no password;
   - a duplicate staff number or email is refused;
   - a corrected number is never reused, voids outstanding codes and ends sessions.
3. **History (Q6, Q7):**
   - the owner's example (recorded 10 December, effective 1 December, with a change effective 5 December) reads correctly as at 3 and 6 December and today;
   - a primary-unit change ends the old primary row and starts the new one on the same date, each with its effective date, recorded time, actor and reason, and a joint row if the person stays;
   - a `staff_unit` row can't be updated except by its one end, nor deleted.
4. **The transition table (Q5):** every row is tested, including:
   - a suspension lifted on an account with an `ADMINISTRATIVE` hold stays `DISABLED`;
   - **an account `LOCKED` when suspended comes back `LOCKED`** when the suspension is lifted, with its `lockedUntil` and failed-login count unchanged;
   - **`SUSPENDED` → `SEPARATED`** places the separation hold, lifts the suspension hold as `superseded_by_separation`, leaves an `ADMINISTRATIVE` hold untouched, and keeps the account `DISABLED`; lifting the administrative hold later leaves it `DISABLED` under the separation;
   - a separation ends appointments, grants and memberships on its date, and re-employment restores none;
   - a status's class can't change once used;
   - Deceased changes only as a correction.
5. **Appointments and grants:**
   - grants for exactly the appointment's dates, at the day's edges in `Africa/Lagos`;
   - a future one grants nothing until its day; "now" ends one at that moment;
   - a second substantive holder of a single-holder office is refused;
   - an acting cover is refused unless the covered holder is `AWAY` or `SUSPENDED` on its start, and while it runs only the acting holder's grant counts;
   - **the covered holder's return to service** (`AWAY` → `IN_SERVICE`, and `SUSPENDED` → `IN_SERVICE`) ends the cover the day before, restores the substantive grant from the return, and records the end with both times, actor and reason;
   - **a suspension lifted into `AWAY` keeps the cover:** the acting grant still counts, the substantive one still doesn't; a later `AWAY` → `IN_SERVICE` then ends the cover as above;
   - **the covered appointment ending** ends the cover with it;
   - **a substantive appointment filling a vacancy** ends the acting one the day before its start, today and in the future (nothing granted twice on any day, checked at the day's edges);
   - an office held at a unit type it can't be is refused;
   - self-appointment and self-grant are refused.
6. **Grant history (Q13):**
   - after an office's role changes, a past appointment's grants are unchanged, a current one's old grant ends at the moment and its new one starts there, and a future one's start with the new role;
   - **a separation back-dated to 1 December and recorded on 10 December** revokes the grants with `revoked_effective_at` on the 1st and `revoked_at` on the 10th; the grant counted for requests until the 10th; the person's audited actions between are listed on their staff page; nothing is undone;
   - **the trigger refuses** changing a grant's role, scope, dates or appointment, a second revocation, and a delete by the app's role.
7. **Role scopes (Q14, Q15):**
   - an institution-only role can't be granted on a unit, and a unit-only role (`DEAN`, `HOD`, `LECTURER`) can't be granted at the institution, directly or through an office, through the use case or around it (the trigger);
   - adding `PROGRAMME` to a role's list is a data change only (a test adds it and grants at that scope through the use case, as S4 will);
   - **a legacy grant:** a database holding an institution-wide `LECTURER` grant from before the migration has it revoked by the migration (both times the migration's moment, reason `scope_not_grantable`), and the Lecturer loses that authority under both the new images and the rollback images' grant query; **a hand-written unrevoked row** of the same kind, inserted around the trigger as the table's owner, counts for nothing in the policy;
   - **direct grants:** `DEAN` and `HOD` are refused; a `LECTURER` grant on a unit the person doesn't belong to, on the root, or on an administrative unit is refused; one on their department is allowed, and is revoked when they leave that department;
   - **the seed:** the demo lecturer's grant is on the Computer Science department, and their access doesn't reach a sibling department; root-scoped grants in the integration tests appear only in tests named for whole-tree access;
   - no office can grant a role holding `identity.role.assign`;
   - setting an office's role without `identity.role.assign` is refused.
8. **Email and invitations (Q9, Q10):**
   - none is sent by creating staff;
   - an invite needs step-up, and one per account per 24 hours;
   - an email change on an unactivated account bearing authority is held until a second person approves it, and its requester can't;
   - every email change voids outstanding codes.
9. **Visibility (Q20, Q21):**
   - an HOD sees their department's staff, a joint appointee from either department, and no one else (404);
   - an HOD sees neither an email, a phone nor an exact status;
   - the unit page's people need `staff.profile.view`.
10. **Isolation and permissions:**
    - a cross-tenant test for each new table;
    - every route in the route sweep with its permission;
    - positive and negative `ORG_UNIT` tests for each scoped permission.
11. **Emails** (Q28):
    - each event in Q28 writes its email to the outbox in the change's transaction;
    - **a suspension and a separation email an activated account** although the same transaction disables it; a never-activated account gets none;
    - **an office's role change emails every activated holder** of a current or future appointment to it, and no one else.

**PR B, the staff importer:**

12. **The pilot's staff list** imports into a fresh institution, after its units, as the answer key says:
    - **177 staff:** the vacancy row not read, the joint appointment one person with two units and the first as primary;
    - the ranks and units it lists;
    - its HODs, Deans, Directors and Examination Officers become appointments at the right units;
    - **a second import of the same file adds nothing.**

    Locally, not in CI: the set stays off GitHub.
13. **Value maps and names:** no employment term is suggested; commit is held while a value is unmapped or a name split is unconfirmed.
14. **The batched commit:**
    - a joint appointment placed across a batch size boundary lands in one batch;
    - a worker killed mid-commit resumes at the first group not done and writes none twice;
    - a group taken by someone else meanwhile stops the import at that group (spec 0043's acceptance 5).
15. **Re-checks (Q25):** a committer whose grant is revoked, or whose account is held, between two batches stops the import before the next one.
16. **Speed:** reading and checking 50,000 staff rows takes under 5 minutes on the CI runner (spec 0043's acceptance 9).
17. **Values never reach logs:** a marker name, email and phone fed through the importer, the routes' errors and the worker appear in no log or trace.

**PR C, the screens:**

18. E2E on desktop and phone with axe:
    - an HOD appointed, and their department's staff seen by them, without contact details;
    - the template filled in and imported, then invited after a step-up;
    - an acting HOD covering one on leave;
    - a lecturer sees no Staff management.

**After the release:**

19. **Released, deployed and checked on the stack by the owner:**
    - in `demo-uni`, import a small staff list and appoint an HOD;
    - sign in as that HOD (a test account) and see only that department's staff;
    - end the appointment "now" and see the access gone at once.

## The PRs

- **PR A, the model and the API:** acceptance 1 to 11.
- **PR B, the staff importer:** acceptance 12 to 17.
- **PR C, the screens:** acceptance 18.

## Size

**L, about 4 weeks** (spec 0040 said L; the first draft said 3). Revision 1 adds the transition table, account holds, acting covers, the grant history, role scopes, held email changes and per-batch re-checks. PR A is the largest: about 2 weeks.

## PR A: what was built

PR A ([#218](https://github.com/w1t3ack3r/univarse/pull/218)) built acceptance 1 to 11: the staff rules in `packages/domain/src/staff`, the 18 tenant tables of `20261204120000_staff` with their projection, and the API (profiles, units, held email changes, invitations, the status table and account holds, catalogues, offices, appointments and acting covers, direct grants, governance bodies). The purge, the test cleanup and the export catalogue know the new tables.

### Decisions made while building PR A (approved by the owner on 2026-12-05)

| # | Decision |
| --- | --- |
| A1 | The grant rules live in `@univarse/contracts` (`SYSTEM_ROLE_GRANT_RULES`), next to the role permissions; a drift test holds the migration's seeded values to them. |
| A2 | A conditional step-up (a staff-number, status or rank change) is the use case's 428, decided on the loaded record. |
| A3 | A grant starts at `min(effective, now)`. A change never rewrites a grant row: it revokes it and adds one from now. An appointment starting today grants from the start of the Lagos day. |
| A4 | The grant trigger checks `grantable_at` only for a role it can see, so a cross-tenant insert gets RLS's refusal. |
| A5 | `role_assignment` DELETE is revoked from the app role: grants are revoked, never deleted. |
| A6 | No "hold lifted" email when a suspension ends in separation: the hold is superseded, not lifted. |
| A7 | An unknown catalogue list is 404. |
| A8 | `PROGRAMME` is a data change only: the grant route takes `INSTITUTION` or `ORG_UNIT` in S3. |
| A9 | Test fixtures grant unit-only roles on a department, never the root. |
| A10 | A revocation from before the release gets `revoked_effective_at = revoked_at`; an account already disabled gets an `ADMINISTRATIVE` hold restoring to `PENDING_ACTIVATION`. |
| A11 | The export includes the staff tables: `new_email` is exported, `creation_key` isn't. |
| A12 | Q28's emails go only to accounts ever activated. |
| A13 | Changing an office's role re-syncs its current and future appointments from now, and notifies their holders. |
| A14 | A back-dated hold is an integrity signal, logged for people, never acted on automatically. |
| A15 | `/auth/me` gains `unitPermissions`; the workspace shows a scoped page (Documents, Structure, Imports) for either list, and institution-level controls still read `permissions`. |
| A16 | The file routes take their permission held at any scope (`RequireScopedPermission`); a file is decided by its owner. |
| A17 | `staff.email_taken` is shared with the console; its message is neutral. |
| A18 | The local `db:seed` creates data keys for the two drill tenants (development database only). |
| A19 | The image smoke's refusal checks run detached and wait 60 s at most, showing the container's logs. |

## PR B: what was built

- **The engine gains what a staff list needs** (spec 0043's framework, nothing staff-specific in it):
  - **value maps:** `GET /imports/{id}/values` lists each distinct value of the mapped catalogue fields, its rows, and whether it is an entry as written, mapped, suggested or unknown. The mapping's `values` (spec 0043's `FieldMap`) map a value to an entry, or to nothing;
  - **name splits to confirm:** a row's `proposal` (the split UniVarse isn't sure of) and its `confirmed` copy; `POST /imports/{id}/names` (`If-Match`) confirms all (5,000 rows to a transaction, F3) or the rows given, audited as `import.names.confirmed`;
  - **what holds a commit** (`held`: values not mapped, names not confirmed, counts only): the commit answers 422 `import.values_unmapped` or `import.names_unconfirmed`, rows in error skipped or not;
  - **the batched commit** (an importer's `groups`, `narrow` and `tally`): before anything is written, every row not yet written is checked again and the groups packed, whole, into batches of about `IMPORT_BATCH_ROWS` (100; 500 until 2026-12-08) rows. The plan is written 5,000 rows to a transaction, and no batch before it's whole. If rows are in error since the preview, the reason is kept with the check, so a worker that stops part-way still goes back to the preview (spec 0043 Q12). Each batch is one transaction: the committer re-checked, its rows checked again, written through the records' use cases, marked done (`done_at`, write-once by trigger) and audited (`import.batch.committed`). The next pass resumes at the first batch not done. A commit writes for `IMPORT_TURN_MS` (10 s) at a time, then lets the other imports run (F1). The final audit carries the tally (staff, accounts, appointments);
  - **two ways a batched commit stops:** a group changed meanwhile sends the import back to its preview (`import.data_changed`, the row marked `import.row.changed_meanwhile`), the batches before it written; the committer's account or authority gone fails it (`import.committer_inactive`, `import.committer_not_permitted`), nothing more written;
  - **cancel** stops a batched commit before its next batch;
  - migration `20261206120000_staff_import` (expand only): five nullable `import_job` columns, four `import_row` columns, the guard allowing `COMMITTING` → `CANCELLED` and fixing a finished import's `batches_done`, and the done-mark trigger.
- **The staff importer** (`staff.profiles`; its plan a pure function, `packages/domain/src/imports/staff-plan.ts`; the importer `apps/api/src/modules/staff/staff.importer.ts`):
  - Q23's fields, with synonyms; names from their parts or a full name (certain: a comma, or one run of capitals; anything else proposed, the last word as surname); emails lower-cased; phones in E.164;
  - a rank suggested only when exactly one rank's name or other title is abbreviated by the value, word by word or by initials; nothing else is ever suggested;
  - Q24's groups by staff number, the first row's unit primary and the others joint; offices split on `/ ; , & +` and placed at the row's unit or the nearest ancestor of a type the office allows;
  - the template: Staff (headings frozen, drop-downs of the institution's entries), How to fill this in, and Lists;
  - the commit through `StaffService.createWithin` (which now takes the joint units) and `AppointmentsService.makeWithin`: accounts `PENDING_ACTIVATION`, nothing emailed.
- **The reader's row limit counts the people:** a sheet may hold 20 rows above them (a title and its header, spec 0043 Q5), so a 50,000-person roll with its header is read.
- **Tests:**
  - the plan's unit tests (21);
  - `staff-import.int.spec.ts` (9): acceptance 13 to 15 with a worker writing batches of 3 rows, the template, scope by unit and office, a Lecturer and another institution (404);
  - `staff-import.speed.int.spec.ts` (16) and `staff-import.leak.int.spec.ts` (17);
  - the route sweep's two new routes (326 in all);
  - mutation-checked: 8 of 8 caught.
- **Acceptance 16 and Q-A2's measurement** (locally): 50,000 staff rows were read in 11.8 s and checked in 9.1 s. Saved as Excel saves it (shared strings), the workbook's largest part is 14.1 MiB unpacked, 19.8 MiB in all: within the scanner's 25 MB and 100 MB. Written with every string inline (as our own writer does), its sheet part is 31.7 MiB, which the scanner would refuse. **The limits stay as they are** (decision B14).
- **Acceptance 12, locally, with the owner's synthetic pilot set** (counts only; the set stays off GitHub):
  - the structure first, by spec 0043's levels layout: 4 faculties, 20 departments (one without a code), a directorate and a centre;
  - then the staff list. Its columns were matched by the importer's synonyms. The values were mapped as a person would on the bridge: 10 rank suggestions taken, 10 department spellings mapped to their units, 2 office spellings mapped, and the 5 employment terms and 1 office spelling with no matching office left as nothing;
  - one row named an Examination Officer at a directorate. The university profile allows that office only at departments, so the row was in error ("can't be placed") until the office was also allowed at directorates, a setting (`PUT /offices/{key}`);
  - the 178 proposed name splits were confirmed, and the commit wrote one batch;
  - **the result matches the answer key:** 177 staff, every account `PENDING_ACTIVATION` and none emailed; the vacancy, the blank and total rows and the faculty headings not read; the joint appointee one person with two units, the first primary; every count by rank and by unit as the key gives it (a rank's other title counted as that rank);
  - 46 appointments: 4 Deans at faculties, 20 Heads of Department and 19 Examination Officers at departments, 1 Examination Officer and 1 Director at the directorate, and 1 Director at the centre;
  - **the same file again adds nothing** (177 people already there).

### Decisions made while building PR B (approved by the owner on 2026-12-05)

| # | Decision | Why |
| --- | --- | --- |
| B1 | **One column may feed more than one field**, each with its own value map (a roll's "Status" column mixing employment terms and leave). A value meant for the other field maps to nothing in this one. | The pilot's employment column holds a mix of terms (Q23). |
| B2 | **A value not mapped holds the commit even when rows in error are skipped.** | Q23: every value must be mapped or exact. Skipping would otherwise drop a person silently because of a spelling. |
| B3 | **A confirmation binds to the proposal it confirmed:** a new mapping that proposes another split asks again. | The person confirmed a particular split, not "whatever UniVarse proposes later". |
| B4 | **Phones are kept in E.164.** A Nigerian number written with its leading 0 (11 digits) gets +234; `00` becomes +. Anything else, like an email that isn't one, is that row's error. | One form for every phone. A bad contact detail is fixed in the file, not imported half-right. |
| B5 | **Offices in one cell are split on `/ ; , & +`.** | The pilot's "two offices in one cell" (Q24). |
| B6 | **A person already there gets no appointment from the import.** Their differences are warnings, and appointments for them are made on the staff page. | Q23: the import never changes an existing person. |
| B7 | **A person's rows are all or nothing:** one row in error puts the group's other rows in error too (`import.staff.group_in_error`). | Otherwise a joint appointee would be created without one of their units or offices, and the file's second row would then read "already there". |
| B8 | **An office is appointed only where the committer may appoint**, at the office's unit and over the row's unit (`import.staff.office_not_permitted`). | Q14's scope against the loaded resource, for both units involved. |
| B9 | **A group changed meanwhile returns the import to its preview; lost authority fails it.** A group whose units the committer's grants no longer cover is lost authority. | Q24 lets the person skip a changed group and continue. Q25 stops the import for good when its person may no longer run it. |
| B10 | **A batched commit may be cancelled** while it runs: it stops before the next batch, and the batches written stay. The audit records how many. | The person keeps control of a long import. Each batch is whole, so stopping between batches leaves nothing half-written. |
| B11 | **`import_job.tally`** keeps what the batches have created so far, for the final audit (Q26). | Each batch is its own transaction; the final audit can't count them in one. |
| B12 | **`IMPORT_BATCH_ROWS`** (default 100, 1 to 1,000) sets the batch size `[CONFIG]`. A batch of whole groups may run past it. **Changed on 2026-12-08, approved by the owner:** it was 500, up to 5,000. | Q24 said "about 500 rows". Measured on the owner's PC, 500 people took 10 to 19 seconds, over a transaction's 10, so the commit failed; 100 take about 2. The institution's other audited writes wait while a batch runs. The tests use 3, to put groups across batch boundaries. |
| B13 | **The template has no Full name column**, only the name's parts, so its names need no confirmation. The bridge still offers Full name for a sheet of the institution's own. | A file made from UniVarse's template should go straight through. |
| B14 | **The scanner's limits stay** at 25 MB a part and 100 MB in all. | A 50,000-row workbook as Excel saves it needs 14.1 MiB at most. One written with inline strings (31.7 MiB) is refused at upload. Saved again from Excel, or sent as CSV, it fits. |
| B15 | **The reader allows 20 rows above an importer's limit** (a title and the header). | Otherwise a 50,000-person roll, with its header row, would be refused. |
| B16 | **The test institutions' prefix `sim-`** joins the prune allowlist. | The staff import tests' own institutions, removed at the end. |

## PR C: what was built

The screens, through `/impeccable` (`--target apps/web`). The owner chose **the desk first** (2026-12-05): a Registry officer's workspace that is also a clean staff directory for HODs and Deans, in the workspace's own look (sage ground, white cards, deep green, one lime action). The direction is kept in `apps/web/.impeccable/surfaces/src-app-workspace-workspace-staff.md`.

- **Staff** (`/workspace/staff`), in the navigation for anyone with `staff.profile.view` at any scope:
  - **the desk**, for a manager, on the roll's first unfiltered page: three cards, each with up to three of its people and a link to its worklist. Email changes to approve (`/staff/email-changes`), terms ending in the next 60 days (Offices, ending), not invited yet (the roll, `?invitable=true`). When nothing waits, one calm line says so. A viewer has no desk;
  - **the roll:** search by name or number, and filters by unit, category, rank and service; a manager also filters by exact status and "Not invited yet". On a phone the filters fold behind a button, and the table restacks as rows. 50 a page, with quiet "Next page" and "Back to the first page". **The search never goes in the page's address** (a name is personal data): the roll searches and pages through the API, whose logs and traces drop query strings, and the address keeps only the filters' ids, so the desk's and the unit page's links still land on a filtered roll. Every form is `method="post"` (the web's forms rule);
  - **bulk invite:** a manager chooses rows (or everyone on the page who can be invited); "Invite N people" turns lime while "Import staff" steps back; a fresh step-up; the result in words ("2 invitations sent. Not sent: 1 has no email");
  - a viewer (an HOD, a Dean) sees the roll of their units with no account column, no selection, no Import and no Staff settings (Q20).
- **A staff member's page:** an initials tile, the name, the number, the service chip and the exact status, the account and its holds (a manager's); the record's facts (email, phone, grade and employment for a manager only); units; offices as lanes; governance bodies; roles with their source (`identity.role.assign`); the history (a manager's: integrity signals, changes, units, holds). A manager's actions: invite, change the email (held for a second person when it must be), change the record (only what changed, from a day, with a reason), add a unit, end a joint unit. A grantor grants and revokes roles.
- **Offices** (`/workspace/staff/offices`): a lane per office and unit, 120 days back to 240 ahead, today marked, the next 60 days shaded. A term is deep green, an acting term lime-wash with a deep edge, a cover on a second row of the same lane, an ended term deep-soft; a vacant lane is hatched. Pills: every office, vacant, ending in 60 days; and filters by office and by unit (a unit with the units under it; C13). An appointer appoints (the lime "Appoint someone", or a lane's own "Appoint someone" / "Appoint an acting cover"), and ends, extends or cancels a term in a panel under the lanes. On a phone the lanes read as a list.
- **Governance bodies**, a body's page (its members, add, end, rename, archive), **email changes to approve**, and **Staff settings** (the catalogues and the offices, each entry editable in place; an office's role from `GET /staff/roles`, never one that grants roles).
- **The Structure page's unit** gains **Leadership** (who holds each office there, acting ones marked, and its vacancies) and **Staff** (the first 8, then "See them all in Staff"), for `staff.profile.view` over the unit. Hidden in "as at" mode and on the institution itself.
- **Imports:** "Import staff" on Staff and on Imports. The staff bridge (fields in groups; the names as parts or one column; a field's value maps kept while its column is unchanged); **values to match** (each value UniVarse doesn't have, with its rows; a suggested rank chosen already; "Leave it empty"); **names to confirm** (the proposed splits, "All N splits are right"); the add held while either waits; a batched commit's progress ("2 of 3 batches done"); done: "N staff added", nobody emailed yet, and the link to the not-invited list.
- **The API gains three reads and a filter:** `GET /staff/desk`, `GET /offices/vacancies`, `GET /staff/roles`, and `?invitable=` on `GET /staff` (see the table above). No new permission, enum or table.
- **Tests:**
  - `staff.int.spec.ts` [12] (5): the desk's counts and their edges (the 60th day in, the 61st out, an ended term out, one's own held change out), a unit-scoped manager's desk, a viewer's nulls, a Lecturer refused, another institution's own; vacancies (a substantive holder fills one, a future term doesn't, a vacancy's acting holder, a unit viewer's, a Lecturer refused, another institution's); role options; `?invitable=`. Mutation-checked: 7 of 7 caught;
  - the route sweep's three new routes;
  - `apps/web/e2e/staff.e2e.ts`: acceptance 18 on desktop and phone with axe (it also filters Offices to the run's department, and checks that what an invite did stays in view once the "not invited yet" list is empty), and a sweep of the other Staff pages with axe;
  - `offices/under.spec.ts` (4): the unit filter's tree walk (any depth, not the units beside or above, a leaf, a loop in the links), mutation-checked 2 of 2;
  - `nav.spec.ts`: Staff for a unit viewer; a link needing any of several permissions.

### Decisions made while building PR C (approved by the owner: C1 to C12 on 2026-12-05, C13 on 2026-12-06)

| # | Decision | Why |
| --- | --- | --- |
| C1 | **`GET /staff/desk`** gives the desk's three counts, each in the caller's scope, `null` where the caller lacks its permission. An email change counts only when someone else asked for it. | The desk needs counts the lists can't give without paging everything. A change one asked for oneself can't be approved by oneself (Q10). |
| C2 | **`GET /offices/vacancies`**: a single-holder office with no substantive holder today, at each active unit of a type it allows, in the caller's view scope. Institution offices go to an institution-wide viewer only. A vacancy's acting holder comes with it. | Offices and the unit's Leadership both show vacancies; the scope rules stay in one place, on the server. |
| C3 | **`GET /staff/roles`** (`staff.profile.view`) lists the roles a staff member may be granted, with their scopes and whether they grant roles. *Amended after approval:* it was `identity.role.assign`, whose step-up blocked the pages that load the list. Granting still needs `identity.role.assign` and a step-up. | The grant form and the office settings need them; the list is the role catalogue, nothing about a person. Student and Applicant are never given to staff. |
| C4 | **`?invitable=true`** on `GET /staff` is a manager's filter (like `?invited=` and `?statusId=`, ignored for a viewer) and is held to the units the caller manages. | The desk's count and the list it links to are the same set of people. |
| C5 | **Imports is in the navigation for `org.unit.manage` or `staff.profile.manage`.** A navigation item may now need any of several permissions. | A Registry officer who manages staff but not the structure still imports staff. |
| C6 | **The bridge's parts are shared** (`bridge-parts.tsx`: the column chips and the lines), and the check screen serves both importers, with the staff's own cells. | One bridge, one check: the staff import looks and behaves as the units' does. |
| C7 | **Name splits are confirmed all at once** ("All N splits are right"). A wrong split is fixed in the file (the surname first, then a comma) and uploaded again. The API's per-row confirmation stays for later. | A list of rows each with its own control is a slow way to check names; fixing the file keeps the institution's own record right too. |
| C8 | **One lime per screen:** approving an email change is quiet (a decision between two, not the screen's action); the roll's pager is quiet; choosing rows makes "Invite" the lime and "Import staff" steps back; "All splits are right" is quiet while values wait. | DESIGN.md's single lime action. |
| C9 | **The lanes show 120 days back and 240 ahead**, with the next 60 days shaded. | Enough past to see who held it last, enough future for a term ending within the year; the shade is the desk's 60 days. |
| C10 | **A unit's value map uses its code when it has one**, else its name. | Unit names repeat across faculties; codes don't. |
| C11 | **The unit panel's Leadership and Staff are today's only:** hidden in "as at" mode and on the institution itself. | The lists are of today; the institution's own offices are on Offices. |
| C12 | **The E2E's people stay in `demo-uni`** (staff are never deleted), named with the run's tag, in a department of the run's own that is archived at the end. Their terms are ended through the screens, and the account the run activated is disabled. | The record keeps every person (Q4); the run leaves no one in office and no account that can sign in. |
| C13 | **Offices filters by unit as well as by office** (asked for by the owner on 2026-12-05): a unit shows its own lanes and those of every unit under it, from the tree's parent links; it combines with the office filter and the pills. Only ids go in the address. The filter is on the page, over the lanes already loaded in the caller's scope; no new API. | With a whole institution's offices, a phone's list of lanes is long; a dean or a registrar looks at one faculty or department at a time. |

## After the release

- **Criterion 19, the owner's check on the stack, passed (2026-12-06, release `0722cf7`):** in `demo-uni`, a small staff list imported and its people invited; an HOD appointed, who signed in with a test account and saw only their department's staff, without contact details; the appointment ended "now", and the HOD's access was gone at once.
- **The stack's ClamAV had to be started for the uploads** (it is a profile, spec 0019 D10, which the deploy doesn't start). Without it the uploads were tried four times and failed closed as `SCAN_FAILED`, never clean; uploaded again with the scanner running, they passed. It was stopped after. Since [spec 0045](0045-stack-scan-and-backup-drive.md), `pnpm stack:scan up` starts it (and `down` stops it).
- **The first release attempt stopped at the browser journeys:** another program on the machine was listening on port 3000 and answered `/login` with a 404, so the release's web container was never reached. With the port freed, the release passed.

## The defaults against the pilot institution (2026-12-06)

The defaults were compared with the owner's synthetic pilot set and Phase 2 guidance documents, both kept locally. The offices, each role's scopes (Q14) and the statuses' classes (Q5) matched. What was decided (the owner, 2026-12-06):

| # | Decision | Change |
| --- | --- | --- |
| D1 | **Deputies grant no role by default.** A deputy assists, and acts for the head only when needed: an acting cover, which is an appointment to the head's own office for its dates (Q12). An institution may still give its deputies a role in Staff settings (Q15). `DEAN` and `HOD` can only view today; once they approve results and curricula, every deputy would have approved too. | `OFFICE_DEFAULTS`, and a migration for the institutions already live |
| D2 | **"Sabbatical" stays both an employment type** (a visitor here on sabbatical) **and a status** (On Sabbatical: our own staff member, away). The import's value map asks which one a file means (Q23). | None |
| D3 | **"Pre-retirement Leave" replaces the ambiguous "On Retirement".** On pre-retirement leave a person is still in service and away, and their appointments go on (`AWAY`). Retired has taken effect: they are no longer staff (`SEPARATED`). | The status `pre_retirement_leave` in the profiles, at `@3` ([spec 0041](0041-institution-profiles.md) Q7) |
| D4 | **Colleges with Provosts aren't assumed.** The institution's own organogram decides. With colleges, the Provost has a Dean's authority over their college only; without, it is the standard Faculty and Dean. | None: `college_provost` is held only in a unit of type `college`, and its grant is on that unit |
| D5 | **Examination Officers are per department,** with no permissions until the results workflow opens. | None: the office is held in a `department` or `academic_unit` and grants no role |

### Decisions made while building D1 and D3 (approved by the owner on 2026-12-06)

| # | Decision | Why |
| --- | --- | --- |
| E1 | **For institutions already live, the migration (`20261206140000_deputy_office_roles`) changes only a deputy office that came from the profile, was never edited, and was never held** (past, current or future, cancelled ones included). Any other stays as it is, and the institution can change it in Staff settings. | No grant exists for such an office, so no one's access changes. Where someone holds it, removing the role must end their grant, with its audit and email (Q13, Q28), which only the app does. |
| E2 | **The migration writes no event in the institution's audit trail;** it prints how many offices it changed and how many it left. | The trail is hash-chained by the app, so SQL can't add to it. The staff migration's revocations were the same. |
| E3 | **Live institutions keep "On Retirement",** in the same class. Each can rename it in Staff settings. | Spec 0041 Q7: a new version never changes a live institution. The class was already right, so only the name differs. |
| E4 | **The seed asks for a profile only for an institution that has none, of any version.** | It runs on every deploy and asked for the current version. At `@3` that would have left the two seeded institutions showing "version 3: Pending" in the console for good, because the pass never gives a second profile. |

**Tests:** the domain's defaults and the pinned `@3` hashes; the migration run on a scratch database in the releases' order, over a never-touched, an edited, a once-held and an institution-added deputy office; the pass and the seed's request over an institution on an older version. Removing any of the migration's three conditions, or the seed's check, fails a test.

## Follow-ups to the 50,000-row import (2026-12-08)

[#231](https://github.com/w1t3ack3r/univarse/pull/231) made a 50,000-person import work. Its reviews left three things, fixed here with a fourth found on the way (F3).

### Decisions made while building (approved by the owner on 2026-12-09)

| # | Decision | Why |
| --- | --- | --- |
| F1 | **A batched commit takes turns.** It writes for `IMPORT_TURN_MS` (default 10 s) `[CONFIG]`, gives back its lease after the batch under way, and the worker goes on to the other imports. While any commit has batches left, the next pass starts at once instead of after `IMPORT_INTERVAL_MS`. | One commit used to run to its end: 50,000 people took about 15 minutes on the owner's PC, and every other institution's imports waited. Resuming is what a restarted worker already does, so nobody is written twice. A large import running alone isn't slowed. Reading, checking and planning still run whole: they take seconds, not minutes. |
| F2 | **Mapping an import again doesn't touch its rows.** The check that follows writes every row below the header again, and no rows are shown until it ends. | Clearing 50,000 rows took 6 s of a transaction's 10, in the request. What an old mapping leaves on rows above a moved header, or on another sheet, is never read: every reader asks for the mapped sheet, below its header. Confirming names now does too. |
| F3 | **"Confirm every name" works 5,000 rows to a transaction,** each with its own audit event and the count still to confirm. If it stops part-way, the names done stay confirmed, the rest still hold the commit, and confirming again finishes it. | One update of 50,000 rows took 9 s of the 10. So one request may write several `import.names.confirmed` events; each counts only the names it confirmed. |
| F4 | **A create's `Idempotency-Key` answers only the person who sent it, sending the same request.** For anyone else, or another request, it is `409 staff.key_reused`. The caller must still be allowed to see a staff member, or to manage an appointment, where it is. A staff member is matched by the number they were added with; an appointment and a membership by everything but their end, which may have changed since; a body by everything, so one renamed since is refused. | Staff members, appointments, bodies and memberships answered anyone with the permission who sent the key, and compared one or two fields. Units, programmes and courses already checked the person. |
| F5 | **The same create sent twice at once makes one record, and both are answered with it.** | The second was refused as a duplicate of the first (the number, the seat or the name taken), so a double click showed an error for something that had worked. |

**Tests:** one pass finishes a small institution's import while a large one has batches left, which then resumes and writes nobody twice; a cancel between turns; when the next pass starts; a moved header and another sheet; names confirmed in parts, stopped and finished; and, for each of the four creates, the same person, another person, each field changed, both at once, and a caller whose scope has moved. Undoing F1, F3, F4, F5 or the header filter in F2 fails a test.

## Pages at an institution's size (2026-12-17)

The release of 2026-12-17 failed on the Offices and Structure journeys. `demo-uni` had collected about 2,900 units (all but 10 archived) and 1,090 appointments from test runs in three weeks. Offices read every appointment, ended and cancelled ones too, in up to ten requests of 200 one after another, then drew about 930 lanes for archived units and stopped reading silently past 2,000. Structure's "Show archived" drew all 2,871 archived units. The roadmap's Phase 4 item, pulled forward by the owner's decision of 2026-12-17; [spec 0042](0042-org-tree.md) has the Structure half.

### Decisions made while building (approved by the owner on 2026-12-17)

| # | Decision | Why |
| --- | --- | --- |
| S1 | **`GET /appointments` gains three optional filters:** `since` (a day: with `current=false`, only appointments in force on or after it, so not cancelled and not ended or ending before it), `withinUnitId` (held at the unit or a unit under it, by its path) and `openUnits=true` (none at an archived unit; institution and programme offices stay). Without `staff.appointment.manage`, the list is still today's running terms whatever is asked, as Q21 says. | The board draws a window of 120 days back; the API now reads only that, for the chosen unit, so ten years of ended terms aren't read to draw four months. New optional query parameters: nothing that calls the API changes. |
| S2 | **The Offices board shows no office at an archived unit.** It asks for `openUnits=true`. A past holder there is still on their own page, with the unit's history. | An archived unit's offices aren't held any more. The board is who holds what now and next. |
| S3 | **The board still reads at most ten pages of 200, and past that it says so:** "There are more appointments than this page shows at once. Choose a unit to see all of its offices" ("a unit under this one" when a unit is chosen) | It used to stop reading without a word, so a large institution's board was silently incomplete. |
| S4 | **`since` compares an ended term's end with the start of the day in UTC**, as the page's own filter did, so the board draws what it drew before. | The same appointments, read by the API instead of the page. |
| S5 | **The tests:** the programmes journey's coordinator finds their programme by name (the list is 50 a page, by name); the curriculum journeys' faculties get their own code prefix (`FJ`, `FR`) and 8 random letters; the Structure journey checks an archived faculty starts folded. | Other runs' programmes had pushed the journey's off the first page, and two journeys drew faculty codes from the same 160,000. |

**Tests:** the API's filters, each with what it keeps and leaves out (a term ended early long ago, a lapsed term, a cancelled one, an archived department's head, an institution office), a unit-scoped viewer asking for more than Q21 allows, an invalid day, no session, and another institution's unit both ways. Removing any one of the five conditions fails a test.

**Found, not changed here:** archiving a unit doesn't end the appointments held at it, so a holder keeps the office's role on an archived unit. In `demo-uni`, 90 terms still run at archived units (the E2E fixtures archive units directly). **The owner's decision (2026-12-17): it stays as it is.**

**The next PR (the owner's decisions of 2026-12-17 and 2026-12-18):** test runs added about 1,000 units a week to `demo-uni`, nearly all from the route sweep, and archived units count toward spec 0042's 5,000. The route sweep now runs on an institution of its own, made for each run and removed after it (docs/12). A sweep run leaves `demo-uni` unchanged: 2,996 units, 1,142 appointments, 3,067 staff and 134 programmes before and after. The E2E journeys still add about 150 units a week there, about 14 weeks from the cap: a follow-up.

## The owner's steps

- ~~Approve or change Q1 to Q28, and T46.~~ Approved 2026-12-04 (revision 3).
- ~~Approve PR A's decisions A1 to A19.~~ Approved 2026-12-05.
- ~~Approve or change PR B's decisions B1 to B16.~~ Approved 2026-12-05.
- ~~Approve or change PR C's decisions C1 to C12.~~ Approved 2026-12-05.
- ~~Approve or change C13 (the unit filter on Offices).~~ Approved 2026-12-06.
- ~~Check the seeded defaults against how the pilot institution works (Q5, Q14, Q15).~~ Checked 2026-12-06: D1 to D5, below.
- **Say what "Sabbatical" means in the pilot institution's roll** (D2). Nothing waits on it.
- **Find the pilot institution's organogram** (D4: whether it has colleges).
- ~~Approve or change the decisions made while building D1 and D3 (E1 to E4).~~ Approved 2026-12-06.
- **Still needed for Phase 2's exit (spec 0040 acceptance 2):** a real institution's anonymised spreadsheets, a staff roll among them.
- ~~Approve or change the follow-ups' decisions, F1 to F5.~~ Approved 2026-12-09.
- ~~After the release and deploy: criterion 19 on the stack.~~ Passed 2026-12-06 (release `0722cf7`).

## Affected docs

Updated as each PR is built:

- [00](../00-glossary.md): staff profile, cadre, rank, grade, office, appointment, acting cover, governance body, membership, invitation, status class, account hold, bearing authority.
- [03 §2–§3](../03-domain-model.md): the entities as built.
- [04](../04-business-rules.md): the transition table; an appointment's grant periods.
- [05 §2–§3](../05-modules-and-features.md): staff, appointments and the staff import.
- [06](../06-api-guidelines.md): the routes.
- [07](../07-data-and-database.md): the append-only tables; grant rows never rewritten.
- [08](../08-security.md): T46; the staff import's controls; role scopes.
- [12](../12-testing-strategy.md): the date-edge, transition and scope tests; the 50,000-row test.
- [18](../18-roadmap.md): P2-S3's progress.
- Spec 0043: Q-A2's measurement; acceptance 5 and 9 met here; Q-A3 refined for batches (Q25).

## Out of scope

- **Promotions** (criteria, assessments, external assessors), **payroll and salary steps, leave management, recruitment** (spec 0040 Q7).
- **The programme offices:** with programmes and the `PROGRAMME` scope (S4).
- **A Dean's or HOD's scoped management** of staff or of the structure (Q19): with the work that needs it.
- **Full committee management:** committees, external members, ex officio membership derived from offices, meetings.
- **Appointment eligibility rules** (an HOD's minimum rank, `[VERIFY]` in spec 0040 Q9).
- **Updating staff by import** (spec 0043 Q9's rule), and **staff self-service** (a person editing their own profile).
- **Editing a role's permissions** (S7's settings, or later).
- **Reporting relationships** ("reports to"), beyond what the tree and offices already say.

## Revision 1: what changed

The owner's review of the first draft (2026-12-04) found the architecture sound and asked for six items before approval, and eight smaller gaps.

| The review's finding | Revision 1 |
| --- | --- |
| 1. Q5: statuses' effects underspecified (AWAY, restoring a suspension, rehire) | Q5's transition table; `account_hold`, so a suspension's end never lifts another hold; re-employment on the same profile restores nothing; Deceased final; a class fixed once used |
| 2A. Acting appointments | Q12: an acting appointment covers a named substantive one whose holder is `AWAY` or `SUSPENDED`, or fills a vacancy; only one of them exercises the office on any day (Q13) |
| 2B. An office's role change | Q13: past grants unchanged, current ones split at the moment, future ones replaced; grant rows never rewritten |
| 2C. Role-to-scope compatibility | Q14: `role.grantable_at`; offices only grant roles allowed at their scope; no office grants the power to grant |
| 2D. The default roles exist? | Q15 and "What exists today": all exist; Q19 states each one's permissions; `BURSAR` and `LIBRARIAN` hold none yet |
| 3. One permission matrix; Dean/HOD management | Q18 (one job each; bodies under `governance.body.manage` only); Q19 (roles after S3; Dean/HOD management deferred by name); Q20 (fields per permission; the unit page); the API table names every permission |
| 4. Email changes and invitations (T46, Q9) | Q10: "bearing authority" includes appointments that grant nothing yet; step-up on every invite; a second person's approval for an unactivated account's email change; Q8: a staff-number correction voids codes and ends sessions |
| 5. Q7: back-dated history | Q7: field-level changes with `effective_on` and `recorded_at`, and the rule for reading them; Q6: the primary unit's dates in `staff_unit` |
| 6. The batch-boundary bug | Q24: grouped by staff number before commit, batches of whole groups, three cases told apart |
| 7. Re-check authority each batch | Q25 |
| 8. Value maps and name splits | Q23: suggestions only where certain, never for employment terms; uncertain splits held for confirmation |
| Programme offices | Q1, Q11: not projected until S4 |
| Partial projection | Q2: five groups, each all or nothing |
| A status's class changed after use | Q5: never |
| Governance API | The API table: create, rename, archive |
| Staff-number correction | Q8 |
| An import's primary unit | Q24: the first row's |
| Notification failures | Q28: through the outbox, in the change's transaction |
| Import retention | Confirmed in the code: done, failed, cancelled 30 days; expired at once |
| The estimate | About 4 weeks; per-PR acceptance |

## Revision 2: what changed

The owner's review of revision 1 (2026-12-04) kept the architecture and asked for six targeted findings, with tests. Nothing resolved in revision 1 is reopened, and S3 stays clear of payroll, recruitment, leave management and committee management.

| The review's finding | Revision 2 | Tests |
| --- | --- | --- |
| 1. Q5: a `LOCKED` account, and `SUSPENDED` → `SEPARATED` | `account_hold.restore_to`, inherited by later holds: the last lift restores `LOCKED` with its lock untouched. The transition table's own row for `SUSPENDED` → `SEPARATED`: the separation hold placed, the suspension hold lifted as superseded, other holds untouched | Acceptance 4 |
| 2. Q12: stale acting authority | An acting appointment ends, in the event's transaction and recorded with both times, actor and reason, when the covered holder returns, when the covered appointment ends, or when a substantive appointment fills its vacancy | Acceptance 5 |
| 3. Q7/Q13: back-dated separations and immutable grants | Grant rows immutable with a write-once revocation holding `revoked_effective_at` and `revoked_at`, enforced by a trigger; actions in between are an integrity signal for review, never undone | Acceptance 6 |
| 4. Q6: unit history | `staff_unit` rows carry effective and recorded times, actor and reason for their start and their write-once end; a primary change is explicit rows | Acceptance 3 |
| 5. Q28: notices | Eligibility is an activated account, whatever the status; suspensions and separations are told; an office's role change tells every affected holder | Acceptance 11 |
| 6. Q14: `PROGRAMME`, and Dean, HOD, Lecturer | `grantable_at` is a list of the existing `ScopeType` enum, which already holds `PROGRAMME`: S4 adds it as data. `DEAN`, `HOD` and `LECTURER` become unit only (the seed's demo lecturer: see revision 3, point 2) | Acceptance 7 |

## Revision 3: what changed

The owner's review of revision 2 (commit `54bb9fe`, 2026-12-04) kept the architecture and Q1 to Q28, and asked for four remaining points. Nothing settled in revisions 1 and 2 is reopened; no new scope.

| The review's point | Revision 3 | Tests |
| --- | --- | --- |
| 1. Q14: existing grants keep authority | The policy counts a grant outside its role's list for nothing; the migration revokes such grants (both times its moment, `scope_not_grantable`), which the rollback images also honour; none is recreated automatically | Acceptance 7 (a legacy institution-wide `LECTURER` grant, and a hand-written row) |
| 2. Q14/Q16: the root, and direct grants | The demo lecturer on a real department; root-scoped fixtures only in whole-tree tests. Direct grants: never `DEAN` or `HOD` (`role.direct_grant`); a unit grant only on one of the person's units, never the root; `role.grantable_unit_kinds` (`LECTURER`: academic or research); revoked when the person leaves the unit | Acceptance 7 |
| 3. Q5/Q12: `SUSPENDED` → `AWAY` | Split from `SUSPENDED` → `IN_SERVICE`: lifted into `AWAY`, the acting cover stays; it ends when the holder returns to `IN_SERVICE` | Acceptance 5 |
| 4. Q15: defaults by key | Q11 and Q15 name offices by key: `institution_head` and `deputy_institution_head` → `MANAGEMENT_VIEWER` (a college of education's Provost included); `college_provost`, `dean`, `deputy_dean` → `DEAN` (the deputies: none since D1) | Acceptance 1 |
