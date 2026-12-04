# Spec 0044: Phase 2's P2-S3, staff

**Status:** **For the owner's approval** (Q1 to Q22, the threat row T46).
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
- the existing identity model: `user_account` (username unique, email unique, `PENDING_ACTIVATION` until activated), activation by a code sent to the account's email, `role_assignment` with `validFrom` and `validTo` (grants are loaded for each request, already only those in force), and step-up.

## Why

S1 built the institution's structure; nobody holds a place in it yet. Every later product needs to know who the staff are and who has authority where:
- a curriculum goes to the HOD, then the Dean, then the Senate or Academic Board (S5);
- a lecturer is assigned to a course offering (Phase 4) and enters its scores (Phase 5);
- a department's results are approved by its HOD and its faculty's board.

Today the only way to have an account is to be the institution's first administrator, and the only grants are institution-wide. S3 gives the institution its staff: who they are, where they work, their rank, and the offices that give them authority over part of the structure for a term. It's also the first slice to create accounts in bulk, so it is where most of T42's controls take effect.

## What exists today

- **Accounts:** `user_account` has the login username (unique, upper-case), email (unique, lower-case), phone, display name and status. An account is `PENDING_ACTIVATION` until its holder activates it: they enter their username, a 6-digit code goes to the account's email, and they choose a password. Provisioning is the only thing that creates one, for the first administrator, and emails them.
- **Grants:** `role_assignment` (role, scope type and id, `validFrom`, `validTo`, granted by, reason, revoked at). Grants are loaded for each request, and only those in force count. **No route grants or revokes a role.** The system roles `DEAN` and `HOD` exist but hold only `org.unit.view`.
- **The profile snapshot** (`institution_profile`) holds, per spec 0041's appendix:
  - **staff categories** (13), **employment types** (12) and **employment statuses** (15);
  - **cadres**, each in a category. Academic, administrative and secretarial cadres have ranks in order; other cadres have none yet;
  - **offices** with a scope (institution, unit or programme): head and deputy head of the institution, Registrar, Bursar, Librarian, Provost of a college, Dean, Deputy Dean, HOD, Deputy HOD, Director, Examination Officer, the three programme offices, and the SIWES and Teaching Practice coordinators;
  - **governance bodies** with their kind (academic, administrative, assembly), function and scope (institution or unit).

  Nothing reads them yet. **There are no grades** in any profile.
- **The import framework** commits all at once. Its interface declares the batched mode; nothing implements it.

## Decisions for approval

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q1 | **What S3 builds:**<ul><li>the staff catalogues;</li><li>staff profiles, with an account each;</li><li>units and joint appointments;</li><li>the employment history;</li><li>invitations;</li><li>offices and appointments, which grant roles;</li><li>direct role grants;</li><li>governance bodies and their members;</li><li>the staff importer, with the batched commit and value maps;</li><li>the screens.</li></ul>**Not:**<ul><li>promotions and their criteria, payroll and salary steps, leave management, recruitment;</li><li>full committee management, external (non-staff) members, and appointment eligibility rules (spec 0040 Q7);</li><li>the programme offices (Programme Coordinator, Level Coordinator, Course Adviser), which need programmes (S4).</li></ul> | Spec 0040 Q7, with the programme offices placed where their scope exists. |
| Q2 | **The catalogues become the institution's own tables**, projected from its profile snapshot (by the migration for institutions already live, at assignment for new ones, only into an institution with none: spec 0042 Q1 and Q-A4's rule):<ul><li>`staff_category`;</li><li>`staff_cadre`, in a category;</li><li>`staff_rank`, in a cadre, **in order**, with its other titles (Associate Professor, also titled Reader: one rank);</li><li>`staff_grade`;</li><li>`employment_type`;</li><li>`employment_status`, each with its class (Q5).</li></ul>**The institution edits them:** rename, reorder, add its own, archive. A key is made once from the first name and never changes. Nothing in use is deleted, only archived. | The same pattern as unit types: the institution owns its copy, and the documents' `[VERIFY]` ladders are a starting point to check against its own Scheme of Service. |
| Q3 | **Grades are the institution's own list, empty by default,** and optional on a profile. No salary scale is seeded. | Grades are salary classifications (CONUASS and others), which differ by ownership and change with agreements. Payroll is out of scope, so a seeded scale would be a claim UniVarse can't keep. An institution that records grades adds its own. |
| Q4 | **A staff profile holds only what S3's work needs** (NDPA's data minimisation):<ul><li>staff number;</li><li>title (Dr, Prof., Mr, Mrs, Ms, Engr…, free text from a suggested list);</li><li>surname, first name and other names;</li><li>email and phone, on the account;</li><li>category, cadre, rank, grade;</li><li>employment type and status;</li><li>the primary unit, and any other units (Q6).</li></ul>**Not held:** date of birth, gender, state of origin, national identity numbers, address, salary, bank details, next of kin. | Each later need (retirement age, payroll) brings its own decision with its lawful basis. Every field here is one some screen in S3 needs. |
| Q5 | **Employment statuses have a class**, which decides what the status does:<ul><li>**`IN_SERVICE`:** Active, On Probation, Confirmed;</li><li>**`AWAY`:** on leave of any kind, sabbatical, secondment, study leave, On Retirement (pre-retirement leave). The person keeps their account and appointments; an acting appointment can cover them;</li><li>**`SUSPENDED`:** On Suspension. The account is set to the existing `DISABLED` status, so it can't sign in, and its appointments stay but grant nothing. Lifting the suspension sets it back to `ACTIVE`, or to `PENDING_ACTIVATION` if it was never activated;</li><li>**`SEPARATED`:** Retired, Resigned, Terminated, Deceased. The account is `DISABLED`, and every current appointment, membership and direct grant ends on the effective date.</li></ul>**On either, the person's sessions end at once, and work running on their behalf stops** (an import they committed is checked against their account's status before each batch). A status the institution adds takes a class. A change to or from `SUSPENDED` or `SEPARATED` needs step-up and a reason. **No new account status:** a new value in `user_account.status` would stop the rollback images reading accounts (spec 0042 Q16's lesson). | A Registrar who retires must stop being able to approve things on that date without anyone remembering to revoke three roles (T41). The class is what code reads; the status's name is the institution's. |
| Q6 | **A staff member has one primary unit and may have others** (a joint appointment): each with a start date and an optional end date. No share or percentage is recorded. **A staff member is in a unit's scope when any of their current units is in it.** | The pilot's joint appointment works in two departments. Percentages belong to workload and payroll, which aren't here. |
| Q7 | **The employment history is kept: `staff_change`**, append-only, as `org_unit_change` is:<ul><li>the kind: `CREATED`, `NAMED`, `RANKED`, `GRADED`, `CATEGORISED`, `EMPLOYMENT_TYPE`, `STATUS`, `UNIT_ADDED`, `UNIT_ENDED`, `PRIMARY_UNIT`, `NUMBER_CORRECTED`;</li><li>the profile's state after it;</li><li>its effective date (today or earlier, in `Africa/Lagos`), who made it, and why. A reason is required for a status, a rank change and a staff-number correction.</li></ul>A rank change is a record of a promotion decided elsewhere, never a promotion workflow. | The documents ask for history, so that changing something never rewrites the past. "Promotion history" is then a read of this table, with no promotion module. |
| Q8 | **Every staff profile has its own account** (`user_account`, one to one):<ul><li>**the username is the staff number** (trimmed, upper-case; 2 to 30 letters, digits and `/ - .`). It is unique among every username in the institution, students' later included;</li><li>the account is created `PENDING_ACTIVATION` with no password;</li><li>**a staff number can be corrected** (step-up, a reason, recorded as `NUMBER_CORRECTED`). If the account is already active, its holder is emailed about the change. The old number is never reused.</li></ul> | The documents and [05](../05-modules-and-features.md) log staff in by staff number. One account per person keeps who-did-what plain. A separated person's profile and account are kept, disabled, for the history. |
| Q9 | **Invitations are an explicit action, never a side effect:**<ul><li>"Invite" on a staff page, or for selected staff, or "every pending staff member with an email" in one unit's scope. Never by the import itself;</li><li>the invitation is an email to the account's address, as provisioning's is: the username, and the link to activate;</li><li>**at most one invitation per account in 24 hours**, and a confirmation that counts the emails to be sent;</li><li>each is audited (`staff.invited`, the count for a bulk invite);</li><li>staff without an email are listed, and can't be invited until one is added;</li><li>**changing an email voids any activation code already sent** for that account.</li></ul> | An HR roll's email column is often wrong (the pilot's are missing or in capitals). Importing, checking, then inviting means a typo is fixed before anyone receives an account (T46). |
| Q10 | **Offices become the institution's own table, `office`**, projected from the profile like the catalogues:<ul><li>key, name, scope (`INSTITUTION`, `UNIT` or `PROGRAMME`), status;</li><li>**the role it grants** (one role; Q12);</li><li>**single-holder or many:** single for the head of the institution, Registrar, Bursar, Librarian, Provost, Dean, HOD and Director; many for deputies, Examination Officers and coordinators;</li><li>**for a unit office, the unit types it may be held in.** For example, a Dean in a faculty, school or college; an HOD in a department or academic unit; a Director in a directorate, institute or centre. Defaults are by key; the institution edits them.</li></ul>The institution renames an office ("Head of Department" or "HOD"), adds its own, changes its role or unit types, and archives it. | An office is authority, separate from rank (the documents' central point). Holding an office where it doesn't apply (an HOD of a faculty) is refused. |
| Q11 | **An appointment** is a staff member in an office, at a unit (for a unit office), from a start date to an optional end date, acting or substantive, with a reason:<ul><li>**the start may be in the future** (up to a year ahead) or back-dated, and the end is optional (a term);</li><li>**a single-holder office has at most one substantive holder** at a unit on any day, and at most one acting holder. An acting holder may overlap the substantive one, who is away;</li><li>**ending one early, extending it, or cancelling it** (a mistake, ended before it began) is recorded in `appointment_change` (append-only) with a reason. An early end is on a date, or **"now"**, which ends the grant at that moment (a removal for cause). An appointment is never deleted;</li><li>a `SEPARATED` staff member can't be appointed, and their appointments end on the separation date (Q5);</li><li>**nobody appoints themselves,** or ends or extends their own appointment.</li></ul> | Authority with a term, written down: "with effect from 1 August, for three years". A future start needs no job: the grant simply isn't in force yet (Q12). |
| Q12 | **An appointment grants its office's role,** scoped and dated:<ul><li>a `role_assignment` with the office's role, scope `INSTITUTION` for an institution office, or `ORG_UNIT` on the appointment's unit;</li><li>**`validFrom` is the start date's first moment and `validTo` the day after the end date, both in `Africa/Lagos`.** It's linked to the appointment (`role_assignment.appointment_id`), and written in the same transaction;</li><li>the grant follows the appointment: ending, extending or cancelling it changes `validTo` in the same transaction ("now" sets it to the moment); a suspension stops the grant counting (Q5);</li><li>**setting or changing an office's role is a grant decision,** so it needs `identity.role.assign` as well as `staff.catalogue.manage`, with step-up. A change re-grants every current and future appointment to the office in one transaction; the confirmation counts the holders affected.</li></ul>**Default roles:**<ul><li>head of the institution and deputies: `MANAGEMENT_VIEWER`;</li><li>Registrar: `REGISTRAR`;</li><li>Bursar: `BURSAR`;</li><li>Librarian: `LIBRARIAN`;</li><li>Provost, Dean, Deputy Dean: `DEAN`;</li><li>HOD, Deputy HOD: `HOD`;</li><li>Director, Examination Officer, the coordinators: none until a product gives them work. An office may grant no role.</li></ul> | Grants are already checked for each request against their dates, so an appointment ends on its date with nothing to run (T41). Roles stay the institution's to edit; offices only say which one. |
| Q13 | **Direct role grants** (`identity.role.assign`, the first route to use it): a role, at the institution or on a unit, from and to dates, and a reason, with step-up. For roles that come with a job rather than an office (an Admissions Officer, a Bursary Officer, a Lecturer). **A grant that came from an appointment can only be changed through it.** Nobody grants a role to themselves. Revoking ends the grant now and keeps the row. | Not every role is an office. One rule for both paths: dated, reasoned, stepped up, audited, never self-granted. |
| Q14 | **Governance bodies become the institution's own table, `governance_body`**, projected from the profile: key, name, kind, function, scope (institution or unit), status. **Membership:**<ul><li>a staff member, a position (`CHAIR`, `SECRETARY`, `MEMBER`), and start and optional end dates. For a unit body (a Faculty Board), also the unit it sits for;</li><li>**ex officio** is recorded as a flag on the membership, not derived from offices yet;</li><li>**membership grants no role.** S5's approval chain checks membership when a body decides.</li></ul>The institution renames, adds, and archives bodies. | The documents keep bodies apart from the tree and from offices. Deriving ex officio membership from offices is full committee management, which is later. |
| Q15 | **Permissions:**<ul><li>**`staff.profile.view`:** see staff in scope: number, names, title, units, rank, offices, memberships. **Not** their email or phone;</li><li>**`staff.profile.manage`** (privileged): create and edit profiles; units; email and phone; invitations. Status changes to `SUSPENDED` or `SEPARATED`, and staff-number corrections, also need step-up;</li><li>**`staff.appointment.manage`** (privileged, step-up): appointments;</li><li>**`staff.catalogue.manage`** (privileged, step-up): the catalogues, offices and bodies, at the institution's scope only. An office's role also needs `identity.role.assign` (Q12);</li><li>**`governance.body.manage`** (privileged, step-up): bodies and their members;</li><li>**`identity.role.assign`** (existing, step-up): direct grants.</li></ul>**Scope:** a staff profile's context is `ORG_UNIT` with the paths of its current units, so a grant on a faculty covers its departments' staff. An appointment is checked on its unit, and for a move of authority, on both the staff member and the unit.<br>**Seeded:**<ul><li>`INSTITUTION_ADMIN`: all;</li><li>`REGISTRAR`: all but `identity.role.assign` (Registry keeps the staff establishment);</li><li>`DEAN` and `HOD`: `staff.profile.view` (in their appointment's scope);</li><li>`MANAGEMENT_VIEWER`: `staff.profile.view`.</li></ul> | Contact details are seen by those who manage them, not by everyone who can see a colleague. The Registrar runs the establishment and makes appointments, but **which role an office grants, and grants outside offices, stay with the institution's administrator:** otherwise the Registrar could map an office to `INSTITUTION_ADMIN` and appoint someone to it. |
| Q16 | **The policy's `ORG_UNIT` context takes several paths** (any one covering is enough), built from the **loaded** staff member's current units. A unit's own context stays one path. | A joint appointment puts a person in two departments; either HOD may see them. |
| Q17 | **The staff importer** (on spec 0043's engine; its permission is `staff.profile.manage`):<ul><li>**fields:** staff number (the key), title, surname, first name, other names, full name (split when the parts aren't given: the surname is the part in capitals or before a comma, otherwise the last word, shown in the preview), email, phone, unit (by code or name), category, cadre, rank (by name or other title), grade, employment type, status, office, appointed from;</li><li>**value maps** on the bridge (Q-B4's deferral): a cell value to the catalogue entry meant (`SL`, `Snr. Lecturer` → Senior Lecturer; `Full-time` → Permanent/Pensionable). Saved with the mapping. The rank's other titles and common abbreviations are offered as suggestions;</li><li>**category and cadre** may come from the rank: a rank sits in one cadre, in one category;</li><li>**a row with a staff number already in UniVarse is "already there".** The import never changes an existing profile: differences are warnings, and changes are made on the staff page, where they're dated (spec 0043 Q9's rule);</li><li>**a staff number twice in the file** is one person with two units when the rows agree on everything but the unit and office (the pilot's joint appointment); otherwise both rows are in error;</li><li>**a row with no staff number** is a note, a vacancy or a total row (spec 0043 Q5), and is listed as not read;</li><li>**UniVarse's own template** for staff (spec 0043 Q-B1), with the institution's ranks, units, types and statuses as drop-downs.</li></ul> | The pilot's roll needs value maps for ranks and employment terms, and its joint appointment needs the duplicate rule. Updates by import stay out, as spec 0043 decided. |
| Q18 | **Offices from the import:** the office column takes one or more offices (`Dean / HOD` is two). A unit office is held at the row's unit, **or at the nearest ancestor of a unit type the office may be held in** (a Dean listed in a department is Dean of its faculty). An office that can't be placed is that row's error. Appointments from an import start on "appointed from", or the import's "Takes effect" date, and are substantive with no end. The preview shows each appointment and where it was placed. | The pilot's roll names offices beside a person's department. Q10's unit types make "Dean of which unit" a rule rather than a guess. |
| Q19 | **The batched commit** (spec 0043 Q11, Q-A4), built here for staff:<ul><li>batches of 500 rows `[CONFIG]`, each one transaction that also marks its rows done;</li><li>a restart resumes at the first row not done and never writes one twice;</li><li>**a row is checked again in its batch** (spec 0043 Q12). A row that now fails (its staff number taken meanwhile) stops the import there, with the rows before it written and that row's error shown. The person can skip it and continue;</li><li>**the row limit for staff is 50,000,** and reading and checking 50,000 rows takes under 5 minutes on the CI runner;</li><li>the scanner's limits (spec 0043 Q-A2) are measured with a 50,000-row workbook, and raised only if it needs them, as an owner's decision with the measurement.</li></ul> | Spec 0043's acceptance 5 and 9, with their real importer. Stopping at a row that newly fails is honest about what's written. |
| Q20 | **An import of staff creates accounts, so it is held harder** (T42, T46):<ul><li>step-up at commit, as every import;</li><li>accounts are `PENDING_ACTIVATION`, and **nothing is emailed:** invitations follow (Q9);</li><li>no password column exists, and one in the file is never read (the bridge offers no field for it);</li><li>appointments from an import need `staff.appointment.manage` too, in scope on the unit each lands at;</li><li>the import's audit records its counts: staff created, accounts created, appointments made.</li></ul> | Bulk account creation and bulk authority are the two things T42 is about. Keeping invitations separate is the check between them and a live account. |
| Q21 | **The screens** (PR C, through `/impeccable` with `--target apps/web`):<ul><li>**Staff:** a list with search and filters (unit, category, rank, status, "not invited yet"), and bulk invite;</li><li>**a staff member's page:** profile, units, current and past appointments, memberships, roles and their source, the history, invite;</li><li>**Offices:** each office's holders by unit, vacancies, and terms ending in the next 60 days;</li><li>**Governance bodies:** each body's members;</li><li>**Staff settings:** the catalogues and offices;</li><li>**the unit page** gains Leadership (its current office holders) and Staff (spec 0042's deferral);</li><li>"Import staff" on Staff and on Imports.</li></ul> | What S3's journeys need, with no placeholder sections. |
| Q22 | **Emails about authority:** an appointment, its early end, a role granted directly, and a status change to `SUSPENDED` or `SEPARATED` each email the person, if their account is active. No email for an import's appointments until the person is invited and activates. **No outbox event** for other products yet (spec 0042 Q15's rule). | A person learns at once that they've been given (or lost) authority, so a wrong or fraudulent appointment is noticed by the one person sure to notice it (T41, T46). |

## ADRs

None. S3 uses the policy, the profile pattern (ADR-039) and the import framework (ADR-040) as they are. Q16 widens the `ORG_UNIT` context within ADR-028.

## Threats

**A new row, T46: the wrong person activates a staff account.**

| # | Threat | Vector | Controls |
| --- | --- | --- | --- |
| T46 | **The wrong person activates a staff account** | An HR roll or a typing slip puts someone else's email on a staff account; or an insider changes a not-yet-activated account's email to their own, then activates it. Either way, that person inherits the account's appointments | Accounts are created without email being sent; invitations are explicit, after the profiles are checked (Q9); changing an email voids outstanding codes; **changing the email of an account that holds or will hold a grant needs step-up**, is audited, and on an active account goes through spec 0032's correction (the old address is told); privileged grants already need MFA before they count; the appointment email goes to the account's address; the staff page shows when the account was activated; each invite and activation is audited |

**And two of spec 0040's take effect:**

- **T41, authority widening through the structure:**
  - an appointment's grant ends on its date, with nothing to run;
  - a separation ends every appointment and grant on its date;
  - nobody appoints themselves or grants themselves a role;
  - every appointment, end and grant needs step-up, and is audited with its dates and reason;
  - an office's role change counts the holders it affects.
- **T42, a bulk import becoming the attack:**
  - the staff import creates `PENDING_ACTIVATION` accounts only, with no email;
  - a row limit of 50,000;
  - no password field;
  - names, emails and phones never reach a log, an error or a trace (spec 0043 Q15);
  - the staged rows are deleted 30 days after the import ends (spec 0043 Q14).

**Personal data:**
- staff names, emails and phones are personal data. Only Q4's fields are held;
- contact details are shown only to those who manage profiles (Q15);
- the audit records ids, never names or contacts.

## The API (`@Product('core')`)

| Route | Permission | Notes |
| --- | --- | --- |
| `GET /staff` | `staff.profile.view` | Paged; `?q=` (name or number), `?unitId=`, `?categoryId=`, `?rankId=`, `?statusClass=`, `?invited=` |
| `POST /staff` | `staff.profile.manage` | Creates the profile and its account |
| `GET /staff/:id`, `PATCH /staff/:id` | view, manage | `ETag` and `If-Match`; a change takes an effective date and, where Q7 says, a reason |
| `GET /staff/:id/history` | `staff.profile.view` | |
| `POST /staff/:id/units`, `POST /staff/:id/units/:unitId/end` | `staff.profile.manage` | |
| `POST /staff/:id/invite`, `POST /staff/invite` | `staff.profile.manage` | The bulk route takes ids or a unit, and returns the count sent |
| `GET /appointments`, `POST /appointments` | view, `staff.appointment.manage` | `?officeId=`, `?unitId=`, `?current=`, `?endingWithin=` |
| `POST /appointments/:id/end`, `/extend`, `/cancel` | `staff.appointment.manage` | Each with a reason |
| `GET /staff/:id/roles`, `POST /staff/:id/roles`, `POST /staff/:id/roles/:grantId/revoke` | view, `identity.role.assign` | Grants from appointments are shown, and refused here |
| `GET` and `PUT /staff/catalogues`, `GET` and `PUT /offices` | view, `staff.catalogue.manage` | As spec 0042's unit types |
| `GET /governance-bodies`, `POST /governance-bodies/:id/members`, `POST .../members/:memberId/end` | `staff.profile.view`, `governance.body.manage` | |

Each write is idempotent by its `Idempotency-Key` and audited in the same transaction as its change (`staff.created`, `staff.changed`, `staff.invited`, `appointment.made`, `appointment.ended`, `role.granted`, `role.revoked`, `governance.member.added`, …). Out of scope is 404.

## The data (tenant, forced RLS)

- **The catalogues:** `staff_category`, `staff_cadre`, `staff_rank` (cadre, position, other titles), `staff_grade`, `employment_type`, `employment_status` (class). Each has key, name, order, status, version.
- **`staff_profile`:** user id (unique), staff number (unique), title, surname, first name, other names, category, cadre, rank, grade, employment type and status, primary unit, version. `staff_unit` for the other units, with dates.
- **`staff_number`:** every staff number used, so none is reused (as `org_unit_code`).
- **`staff_change`:** append-only (Q7).
- **`office`** and `office_unit_type`; **`appointment`**, and **`appointment_change`** (append-only); `role_assignment.appointment_id`.
- **`governance_body`** and `governance_membership`.

Every table has `tenant_id` and forced RLS. `pnpm rls:check` covers each. **Expand only:** new tables and one nullable column. Nothing is dropped.

## Acceptance criteria

1. **The catalogues and offices are projected:**
   - every institution already live has its profile's categories, cadres, ranks, types, statuses, offices and bodies after the migration;
   - a new institution has them at assignment;
   - a second run adds nothing;
   - edits are kept, and keys never change.
2. **Staff and accounts:** creating a staff member creates a `PENDING_ACTIVATION` account with the staff number as its username and no password; a duplicate staff number or email is refused; a corrected number is never reused.
3. **Statuses:**
   - `SUSPENDED` disables the account and ends its sessions; lifting it restores `ACTIVE` (or `PENDING_ACTIVATION`);
   - `SEPARATED` disables the account, ends its sessions, and ends every appointment, membership and direct grant on its date;
   - an import committed by a person suspended meanwhile stops before its next batch;
   - both need step-up.
4. **Appointments:**
   - grant the office's role scoped to the unit, for exactly their dates (tested at the day's edges in `Africa/Lagos`);
   - a future one grants nothing until its day;
   - an ended one grants nothing from the day after its end, and one ended "now" grants nothing from that moment;
   - a second substantive holder of a single-holder office is refused, an acting one is allowed;
   - an office held at a unit type it can't be is refused;
   - self-appointment and self-grant are refused;
   - setting an office's role without `identity.role.assign` is refused (the Registrar can't map an office to `INSTITUTION_ADMIN`).
5. **An HOD sees their department's staff, and a Dean their faculty's,** through appointments only; neither sees another unit's (404); neither sees an email or phone.
6. **Invitations:**
   - none is sent by creating or importing staff;
   - one per account per 24 hours;
   - none without an email;
   - an email change voids the codes already sent;
   - each is audited.
7. **The staff importer:**
   - the pilot's staff list imports into a fresh institution, after its units are imported, as the answer key says: **177 staff** (the vacancy row not read, the joint appointment one person with two units), with the ranks and units it lists;
   - its HODs, Deans and Examination Officers become appointments at the right units;
   - **a second import of the same file adds nothing.**

   Locally, not in CI: the set stays off GitHub.
8. **The batched commit:** a worker killed mid-commit resumes at the first row not done and writes no row twice; a row that newly fails stops the import at that row (spec 0043's acceptance 5).
9. **Speed:** reading and checking 50,000 staff rows takes under 5 minutes on the CI runner (spec 0043's acceptance 9).
10. **Isolation and permissions:**
    - a cross-tenant test for each new table;
    - every route in the route sweep with its permission;
    - positive and negative `ORG_UNIT` tests for each scoped permission, including a joint appointment's two units.
11. **Values never reach logs:** a marker name, email and phone fed through the importer, the routes' errors and the worker appear in no log or trace.
12. **The screens** (PR C), E2E on desktop and phone with axe:
    - an HOD appointed, and their department's staff seen by them;
    - the template filled in and imported, then invited;
    - a lecturer sees no Staff management.
13. **Released, deployed and checked on the stack by the owner:**
    - in `demo-uni`, import a small staff list and appoint an HOD;
    - sign in as that HOD (a test account) and see only that department's staff;
    - end the appointment "now" and see the access gone at once.

## The PRs

- **PR A, the model and the API:** the catalogues, offices and bodies with their projection; staff profiles, accounts, units, history; statuses and their effects; invitations; appointments and their grants; direct grants; memberships; the policy's several paths (Q16). Unit and integration tests, the route sweep, the cross-tenant tests.
- **PR B, the staff importer:** the importer, value maps in the API and on the bridge, the batched commit, the 50,000-row test, the template, the pilot's staff list locally.
- **PR C, the screens:** through `/impeccable`; E2E and axe.

## Size

**L, about 3 weeks** (spec 0040 said L). The batched commit and value maps move here from S2.

## The owner's steps

- Approve or change Q1 to Q22, and T46.
- **Check the seeded office → role defaults (Q12) and the statuses' classes (Q5)** against how the pilot institution works.
- **Still needed for Phase 2's exit (spec 0040 acceptance 2):** a real institution's anonymised spreadsheets, a staff roll among them.
- After the release and deploy: criterion 13 on the stack.

## Affected docs

Updated as each PR is built:

- [00](../00-glossary.md): staff profile, cadre, rank, grade, office, appointment, acting, governance body, membership, invitation, status class.
- [03 §2–§3](../03-domain-model.md): the entities as built.
- [05 §2–§3](../05-modules-and-features.md): staff, appointments and the staff import.
- [06](../06-api-guidelines.md): the routes.
- [07](../07-data-and-database.md): the append-only tables.
- [08](../08-security.md): T46; the staff import's controls.
- [12](../12-testing-strategy.md): the date-edge and scope tests; the 50,000-row test.
- [18](../18-roadmap.md): P2-S3's progress.
- Spec 0043: Q-A2's measurement, and acceptance 5 and 9 met here.

## Out of scope

- **Promotions** (criteria, assessments, external assessors), **payroll and salary steps, leave management, recruitment** (spec 0040 Q7).
- **The programme offices** (Programme Coordinator, Level Coordinator, Course Adviser): with programmes and the `PROGRAMME` scope (S4).
- **Full committee management:** committees, external members, ex officio membership derived from offices, meetings.
- **Appointment eligibility rules** (an HOD's minimum rank, `[VERIFY]` in spec 0040 Q9).
- **Updating staff by import** (spec 0043 Q9's rule), and **staff self-service** (a person editing their own profile).
- **Editing a role's permissions** (S7's settings, or later).
- **Reporting relationships** ("reports to"), beyond what the tree and offices already say.
