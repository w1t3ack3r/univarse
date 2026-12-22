# Spec 0048: Phase 2's P2-S5, curricula

**Status:** **Approved by the owner on 2026-12-13, all as written** (Q1 to Q26, the threat rows T48 and T49). The questions for the pilot institution use the defaults from public practice set out here, until the owner's official meeting with it.
**Phase:** 2, slice **P2-S5** of [spec 0040](0040-phase-2-institution-setup.md) ("Curricula").
**Builds on:**

- [spec 0040](0040-phase-2-institution-setup.md) (approved 2026-11-26):
  - Q4, a curriculum applies by admission cohort, and a published version can't change;
  - Q5, a configurable approval chain, with external approval recorded on its own;
  - Q8, NCE subject combinations, and Teaching Practice as a requirement;
  - Q9, regulatory specifics are `[VERIFY]` reference data;
  - Q13, curricula are one of the import framework's first importers;
  - Q15, prerequisites are rules, evaluated by a pure function;
  - T40, a published curriculum changed after students are bound to it;
- [spec 0041](0041-institution-profiles.md): the profile snapshot holds each type's **default approval chain** and its **period types** (semester, summer, SIWES, industrial attachment, Teaching Practice). **S5 projects the chain;**
- [spec 0044](0044-staff.md): offices and appointments (substantive and acting), governance bodies and their members with a position (chair, secretary, member);
- [spec 0047](0047-programmes-and-courses.md): programmes, their qualification's level labels, options and NCE combinations, units to graduate; courses and their code lock; sessions written `2025/2026` until S6 (Q21); ADR-041, which keeps curricula in Academics;
- **the owner's Phase 2 guidance documents (2026-11-26), kept locally:** their parts on curriculum structure, core and elective groups, prerequisites, the approval workflow, the immutable rule, practical, SIWES, project and Teaching Practice requirements, and regulator compliance;
- **the owner's synthetic pilot set (2026-11-26), kept locally:** a curricula workbook with one layout per department, a hidden legacy sheet, a prerequisites sheet, and a curriculum held only in a Word handbook, with an answer key (5 curricula, 252 entries, 37 prerequisite links).

## Why

A student's programme says what they're studying; the **curriculum** says what they must pass to finish it. Registration (Phase 4) offers a student their curriculum's courses, checks its prerequisites and its elective rules; the degree audit (Phase 5) judges a graduate against it. A curriculum is the rulebook a whole cohort is held to for four or five years, so it has to be approved by the right people, and it can't change under them once it's published.

S5 records curricula, takes them through the institution's approval chain, and publishes them. Nothing yet applies them to a student: there are no students until Phase 4.

## What exists today

- **Programmes and courses** (S4): every curriculum's programme and courses exist, with the qualification's level labels (`100 Level` … `500 Level`, `ND1`, `ND2`, `NCE 100 Level` …), options and NCE combinations, units to graduate, and the course code lock (an approved equivalence sets it).
- **The profile snapshot's approval chains** (spec 0041): university HOD → Dean → Senate (Senate off until the institution turns it on); polytechnic and college of education HOD → Dean → Academic Board. **Nothing reads them yet.**
- **Offices and governance bodies** (S3) are the institution's own tables. A body's members have positions; Senate's secretary is usually the Registrar.
- **The Academics product** exists (ADR-020) and has one setting, the units a student may register in a semester (`registration.unitLimits`, 15 to 24 by default). It has no module yet.
- **No academic session exists.** Sessions are S6's; S4 writes them as text (`2025/2026`).

## Decisions (approved)

### The boundary

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q1 | **What S5 builds:**<ul><li>curriculum versions, one programme's each, for an admission cohort and the ones after it;</li><li>their contents: courses by level and period, elective groups and their rules, prerequisite and corequisite rules, and SIWES, Teaching Practice, project and practical requirements;</li><li>the institution's approval chain, the decisions on each version, publishing, and regulators' approvals recorded on their own;</li><li>a new draft copied from any version;</li><li>the curriculum importer and the screens.</li></ul>**Not S5:** binding a student to a version or moving one between versions (Phase 4); offerings and registration (Phase 4); the degree audit (Phase 5); SIWES, Teaching Practice and project operations (later phases); the compliance views against CCMAS, NBTE or NCCE (later, spec 0040). | Spec 0040's slice, and nothing that needs a student. |
| Q2 | **A new module, `curriculum`, in Academics** (`@Product('academics')`, ADR-041). It reads programmes and courses only through the catalogue's exported service, and asks the catalogue to lock course codes through an exported function, in the same transaction (Q19). Its tables point at `programme` and `course` with foreign keys, which the catalogue never deletes. **If Academics is off,** every curriculum route answers 404, and the catalogue is unaffected: a course in a curriculum can still be read and edited, and its locked code stays locked. | The foreign key is the one honest guarantee that a curriculum names courses that exist. Reading through the exported service keeps the catalogue's rules (scope, `asAt`) in one place. |

### Versions

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q3 | **A version** belongs to one programme, and has:<ul><li>**a label,** unique within the programme (`2025.1`). The next is suggested from the cohort;</li><li>**the cohort it applies from,** a session written `2025/2026` (S6 links it to a session, as spec 0047 Q21);</li><li>an optional **regulator edition** it follows, as text (`CCMAS 2023`, `NBTE 2024`) `[VERIFY]`;</li><li>notes, and the version it was copied from (Q7).</li></ul>ND and HND are separate programmes, so they never share a version. | Every guidance document names the same fields. The edition is the start of the compliance view, without claiming compliance. |
| Q4 | **A published version applies to its cohort and every later one, until a newer version is published for a later cohort.** The version for a programme and cohort is the latest published one whose cohort is that cohort or earlier: a pure function in `packages/domain`. **Two published versions of one programme can't share a cohort.** A cohort before the first published version has none, and says so. | Institutions don't republish an unchanged curriculum every year: "effective from the 2025/2026 admissions" means from then on. Students are bound to their version when they're admitted (Phase 4), so a newer version never moves them (spec 0040 Q4). |
| Q5 | **Six states:**<ul><li>**`DRAFT`:** being prepared; its contents can change;</li><li>**`IN_REVIEW`:** submitted, moving through the chain's stages; its contents are frozen;</li><li>**`RETURNED`:** sent back for correction, with a comment; it can change again, and be resubmitted;</li><li>**`REJECTED`:** turned down, with a reason. It stays as it was; a new draft can be copied from it;</li><li>**`APPROVED`:** every stage approved; waiting to be published;</li><li>**`PUBLISHED`:** in force from its cohort.</li></ul>The submitter can **withdraw** a version in review, which returns it to `DRAFT`. **A draft that was never submitted can be deleted;** nothing else can. | Spec 0040's list, with `SUBMITTED` and `IN_REVIEW` as one state (a version in review is at a stage), and without `RETIRED` (Q4: a newer version supersedes, and the older one stays for its cohorts). Deleting an unsubmitted draft keeps abandoned attempts from piling up; anything a reviewer saw stays. |
| Q6 | **What a reviewer saw is what gets published.** Once submitted, a version's contents can't change until it's returned. **A published version can never change:** the database refuses any change to it or to its contents (a trigger, T40), for every role, the app's own included. An approved one is frozen the same way. | A reviewer must approve what will be published. T40's control. |
| Q7 | **A change is a new draft copied from any version** (published, rejected or another draft): its contents, groups, rules and requirements, with "copied from" kept. **The version page shows what changed** from the one it was copied from: courses added and removed, requirement and group changes, rules changed. | The documents' rule. Reviewers mostly need the difference, not the whole curriculum again. |

### What a version holds

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q8 | **Levels and periods:**<ul><li>**the levels are the programme's qualification's level labels,** in their order (S4): a B.Sc. has 100 to 400 or 500 Level, an ND has ND1 and ND2. Never typed;</li><li>**a period is a semester by number** (first, second, third) **or a special period** of one of the institution's period types (SIWES, Teaching Practice, summer, industrial attachment). S6 creates the actual periods in each session; a curriculum names their kind.</li></ul>Direct Entry and other entry routes start at their level (spec 0047 Q9); what a direct-entry student is credited for below it is Phase 4's. | The labels already exist per qualification; typing them again invites mismatches. |
| Q9 | **An entry is a course at a level and a period, with what it is to this programme:**<ul><li>**`COMPULSORY`:** must be taken and passed (core);</li><li>**`REQUIRED`:** must be taken and passed, and is set by the institution for every programme (General Studies, Entrepreneurship) rather than by the department;</li><li>**`ELECTIVE`:** chosen, within one of the level and period's elective groups (Q11).</li></ul>**A course appears at most once in a version.** It must be active when the version is submitted; a retired course in a copied draft is flagged. | The pilot set's three status letters (C, R, E) and words. Spec 0047 Q16 left core and elective to the curriculum. "Required" is kept apart from "compulsory" because the degree audit and the CGPA rules treat them differently at some institutions `[VERIFY]`. |
| Q10 | **A course's units are the catalogue's; a curriculum never gives a course its own units.** When a version is **published**, each entry keeps the course's code, title and units as they were that day: a later change in the catalogue doesn't change what a cohort was held to. A draft shows today's catalogue values. **The importer flags a curriculum that gives a course other units than the catalogue,** and holds the row until the person says which is right (Q24). | One fact, one place: the pilot set's real conflict (a course with 3 units in the catalogue and 2 in one curriculum) is a mistake in one of them, which the institution should correct, not a feature to keep. The snapshot is T40's other half: a published curriculum can't drift through its courses either. **The alternative,** a per-curriculum override, would make every unit count depend on which curriculum is asking. |
| Q11 | **An elective group** belongs to one level and period, has a name ("Elective Group A"), and **at least one bound:** a minimum and maximum number of courses, and a minimum and maximum of units. Its entries are the version's elective entries for that level and period. A group can be **limited to options** (Q12). Each bound must be reachable: a minimum of 2 courses needs at least 2 entries. **Mandatory choices inside a group aren't a separate rule:** a course every student must take is `COMPULSORY`. | The documents' rules. A mandatory selection inside an elective group is a compulsory course by another name, so one way to say it is kept. |
| Q12 | **Options and NCE combinations:** an entry or a group can be **limited to some of the programme's options** (a specialisation, or an NCE combination's subjects). With no limit, it applies to every option. **An NCE version lists each combination's courses this way,** rather than a version per combination. | One version per programme and cohort, as Q4. An NCE programme has many combinations sharing most of their Education and General Studies courses. |
| Q13 | **Prerequisites and corequisites are rules on an entry** (spec 0040 Q15):<ul><li>**the conditions:** passed a course; taken a course (registered and sat it, docs/04 §5); passed one of several; at least a number of units passed; a level completed;</li><li>**combined with AND and OR,** at most three deep;</li><li>**a corequisite** is a course taken in the same period, or passed before.</li></ul>A rule may name a course outside the version (a Mathematics course for a Computer Science programme). Validation refuses a rule that names its own course, and **a cycle** among the version's rules. A pure function in `packages/domain` evaluates a rule against a record of passes and attempts; S5 tests it with fixtures, and registration uses it in Phase 4. | The pilot set's prerequisites are mostly one course, sometimes two with "&", and sometimes "one of" with "/". A tree of three levels covers every case in the documents and the pilot set, and stays readable on a screen. |
| Q14 | **Requirements:** SIWES, Teaching Practice, a project, or a practical, each with:<ul><li>the level and period (usually a special period, Q8);</li><li>**a duration as stated, in weeks or months,** never converted;</li><li>an optional linked entry, when the requirement is also a course with units (a SIWES course, a project course);</li><li>conditions, as text.</li></ul>**Configuration only:** nothing is placed, supervised or assessed in S5, and a requirement is never "complete" because its dates passed (docs/04 §16). Durations from regulators are `[VERIFY]` hints, never limits. | The documents' list for each kind. Their operations are later phases (spec 0040). |
| Q15 | **The checks before submission,** a pure function, in two kinds:<ul><li>**errors stop submission:** a course that isn't active; a level not in the qualification's labels; an elective group with no entries or a bound it can't reach; a rule that names its own course or forms a cycle; an elective entry outside every group;</li><li>**warnings go to the reviewers:** a level and period whose compulsory and required units exceed the registration limit (`registration.unitLimits`); a curriculum whose least-units path is under the programme's units to graduate; a prerequisite at a later level than its course; a level with no entries.</li></ul>Warnings are shown on the version for every stage, and never block. | The errors make the curriculum impossible to follow; the warnings are judgements the HOD and Dean make, with the facts in front of them. |

### The approval chain

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q16 | **The chain is the institution's own,** projected from its profile (spec 0041): a list of stages in order, each held by **an office** (HOD, Dean) or **a governance body** (Senate, Academic Board, a Faculty Board), and each on or off. A university's Senate stage starts off. **Changing the chain** needs `curriculum.chain.manage` and step-up, and at least one stage stays on. **A submission keeps the chain it was submitted with:** a change applies to later submissions only. | Spec 0040 Q5 and the profiles. Changing the rules of a review already under way would let someone skip a stage. |
| Q17 | **Who decides a stage:**<ul><li>**an office's stage:** a current holder of that office, substantive or acting, **at the programme's owning unit or the nearest unit above it** that has the office. The HOD's stage goes to the department's HOD; the Dean's to the faculty's Dean;</li><li>**a governance body's stage:** its current **chair or secretary records the body's decision,** with the meeting's date and its reference (as an equivalence records Senate's, spec 0047 Q20).</li></ul>**Nobody decides a stage of a version they submitted, and nobody decides two stages of one submission** (an HOD who is also acting Dean decides one). **A stage with no one to decide it waits,** and the desk shows it to those who manage appointments: there is no override. Each decision needs step-up. | Authority follows the offices S3 built, so the chain needs no list of named people to maintain. The "two stages" rule is what makes a chain more than one person's say. An override is a way round the chain; an acting appointment (S3) is the honest one. |
| Q18 | **The decisions at a stage:**<ul><li>**approve:** on to the next stage that's on; after the last, the version is `APPROVED`;</li><li>**return for correction,** with a comment: the version is `RETURNED`. **Resubmitting starts again at the first stage,** since its contents may have changed;</li><li>**reject,** with a reason: final.</li></ul>A decision can carry a comment and **documents** (uploaded through the file scanner: a Faculty Board's minutes, a memo). **Every decision is kept, never edited,** with who, when and at which stage, and audited in the same transaction (no outbox event yet: see B15). | The documents' list. Restarting after a return is what makes "what a reviewer saw" true for every stage (Q6). |
| Q19 | **Publishing is its own step,** after approval, by the Registry (`curriculum.version.publish`, step-up). It's refused while another published version of the programme has the same cohort. **Publishing, in one transaction:** sets `PUBLISHED`; keeps each entry's code, title and units (Q10); **locks the code of every course it names, and the programme's code,** through the catalogue's exported function (docs/04 §16: from S5, a published curriculum locks a code); and audits, all in one transaction (no outbox event yet: see B15). | The documents put publishing after the last approval. Keeping it a separate act lets the Registry choose when a version goes into force (after the regulator has been told, say) without another stage. The lock is the rule S4 wrote down for S5. |
| Q20 | **A regulator's decision on a version is recorded, never a stage:** the regulator (from the programme's qualification), the decision (approved, approved with conditions, not approved), its date, its reference and a document. **It never stands in for internal approval, nor the reverse** (spec 0040 Q5). **Publishing doesn't require one;** the version shows "No regulator decision recorded" until one is. | Many curriculum changes need no regulator's approval, and others are notified after the fact `[VERIFY]`. Requiring it would block the common case; showing its absence keeps it honest. **The alternative,** a setting that makes a regulator's approval required to publish, can be added per institution later without changing what's stored. |

### Authority

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q21 | **Six permissions:**<ul><li>**`curriculum.version.view`:** read published versions, and the drafts and reviews in scope;</li><li>**`curriculum.version.prepare`:** create, edit, copy, import, submit and withdraw versions of programmes in scope (on the programme's owning unit, or the programme itself);</li><li>**`curriculum.version.decide`:** decide a stage, when Q17 also says the person holds it;</li><li>**`curriculum.version.publish`** (privileged): publish an approved version;</li><li>**`curriculum.regulator.record`:** record a regulator's decision;</li><li>**`curriculum.chain.manage`** (privileged): change the chain.</li></ul> | Deciding needs both the permission and the office: the permission says the role may decide at all, the office says which versions. |
| Q22 | **Reading published versions isn't limited by scope:** `curriculum.version.view` held anywhere shows every programme's published curricula (a lecturer reads another department's, as courses, spec 0047 Q24). **Drafts and versions in review** are shown to those who may prepare them (in scope), to whoever holds a stage of their chain, and to holders of `curriculum.version.publish`. Out of scope is 404. | A published curriculum is public inside the institution; a draft isn't, until it's someone's to decide. |
| Q23 | **The roles after S5:**<ul><li>**`REGISTRAR`:** view, publish, record a regulator's decision, decide (Senate's secretary), and manage the chain;</li><li>**`INSTITUTION_ADMIN`:** view and manage the chain;</li><li>**`DEAN` and `HOD`:** view, prepare (in their unit) and decide;</li><li>**`PROGRAMME_COORDINATOR`:** view, and prepare their programme's;</li><li>**`LECTURER`:** view.</li></ul>The office's role carries `decide`; an HOD who is away and covered by an acting HOD (S3) decides nothing meanwhile. | Departments prepare curricula (the HOD or a coordinator); the offices decide; the Registry publishes and records the regulator. |

### The importer, the screens, the desk

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q24 | **The curriculum importer** (spec 0043's engine), `curriculum.versions`: **one sheet is one programme's draft.** The person picks the programme and the cohort; the importer reads:<ul><li>**the layouts in the pilot set:** semesters side by side in two blocks; one long table with level and semester merged down; stacked blocks under a "200 LEVEL — FIRST SEMESTER" row with repeated headers;</li><li>**the status as letters or words** (C, E, R; Compulsory, Elective, Required; Core; GST/ENT), or **an asterisk on the code** with a footnote, which the person confirms;</li><li>**prerequisites** in a column ("-", "Nil", "&", "/"), **in the title** ("(Pre-req: …)"), or **on another sheet;**</li><li>skipping total and subtotal rows and repeated headers.</li></ul>**It only ever makes a draft.** Electives become **one group per level and period,** whose bounds the person states before the draft is made (a rule typed as a note can't be read reliably). A course not in the catalogue, a retired one, and **units different from the catalogue's** (Q10) are held for the person. **A hidden sheet is offered, marked hidden, never chosen first.** A Word handbook isn't read: its table goes into the template. | The pilot set's four layouts are the test; their answer key is the expected result. A draft still goes through the chain, so an import can't make anything approved (T49). |
| Q25 | **The screens** (the catalogue's language, D1 and D2):<ul><li>**a programme's page gains "Curricula":** its versions by cohort, which one applies to new students now, and those in progress;</li><li>**a version's page:** the levels as a column of cards, each with its periods; per period, the entries (code, title, units, what it is), its groups with their bounds, and its units in all; the rules beside their entries; the requirements; the warnings; and "what changed" from the version it was copied from;</li><li>**editing a draft** on that page, one period at a time;</li><li>**the review:** the chain as a trail of stages (the equivalence's two-person design, for several stages), with each decision, comment and document;</li><li>**the curriculum import,** with the bridge, the values to match, and the elective bounds.</li></ul> | Desktop first, for the department and the Registry; a phone reads a version and decides a stage. |
| Q26 | **The desk** (D1's `GET /catalogue/desk` stays the catalogue's): **a curriculum desk of its own, `GET /curriculum/desk`,** with the versions waiting at a stage the person holds, the approved ones waiting to be published (to the Registry), and stages waiting with no one to decide them (to those who manage appointments). The Programmes page shows both desks. | The catalogue is Core and curricula are Academics (ADR-020): one desk across two products would tie them together. The page can show both. |

## Threats

**Two new rows, T48 and T49:**

| # | Threat | Vector | Controls |
| --- | --- | --- | --- |
| T48 | **A curriculum approved by the wrong people** | A submitter deciding their own; one person deciding two stages; the chain changed during a review; a vacant office bypassed; an edit after a stage approved | The submitter and one-stage-per-person rules in the use case and a database trigger; the chain kept with the submission; no override for a vacant stage; contents frozen in review, and resubmission restarts the chain; step-up and audit on every decision |
| T49 | **An import that makes a curriculum look approved** | A spreadsheet saying "Approved", a status column read as a decision, a hidden legacy sheet read as current | The importer only makes drafts, never reads an approval; hidden sheets are never chosen by default; spec 0043's controls |

**And spec 0040's T40** (a published curriculum changed after students are bound to it): Q6's trigger, Q10's snapshot, and Q19's code lock.

**Personal data:** none beyond who prepared, submitted and decided, and the documents attached to decisions, which are read only by the version's preparers, its reviewers and the Registry (D2a.4): a lecturer who reads the version sees each stage's outcome, never its documents.

## The API (`@Product('academics')`)

| Route | Permission | Notes |
| --- | --- | --- |
| `GET /curricula?programmeId=`, `GET /curricula/:id` | `curriculum.version.view` | Published to all; drafts and reviews as Q22. `GET /curricula/:id/changes` compares it with the version it was copied from |
| `GET /curricula/for?programmeId=&cohort=` | `curriculum.version.view` | The version that applies to a cohort (Q4) |
| `POST /curricula`, `POST /curricula/:id/copy` | `curriculum.version.prepare` | `Idempotency-Key` |
| `PUT /curricula/:id/entries`, `/groups`, `/rules`, `/requirements`; `PATCH /curricula/:id`; `DELETE /curricula/:id` | `curriculum.version.prepare` | `If-Match`; only `DRAFT` or `RETURNED`; delete only if never submitted |
| `POST /curricula/:id/submit`, `/withdraw` | `curriculum.version.prepare` | Submit runs Q15's checks; only the submitter withdraws |
| `POST /curricula/:id/approve`, `/return`, `/reject` | `curriculum.version.decide` | Q17 on the loaded version; step-up |
| `POST /curricula/:id/publish` | `curriculum.version.publish` | Step-up |
| `POST /curricula/:id/regulator-decisions` | `curriculum.regulator.record` | |
| `GET /curriculum/chain`, `PUT /curriculum/chain` | `curriculum.version.view`; `curriculum.chain.manage` | Step-up to change |
| `GET /curriculum/desk` | `curriculum.version.view` | Counts, null where the person can't act |

Every write is audited in its own transaction (B15: no outbox event until a module needs one). Out of scope is 404.

## The data (tenant, forced RLS)

- **`curriculum_version`:** programme, label, cohort, edition, notes, copied from, status, version.
- **`curriculum_entry`** (course, level, period, kind, group, option limits, and at publishing the course's code, title and units); **`curriculum_group`**; **`curriculum_rule`** (the condition tree as JSON, checked by `packages/domain`); **`curriculum_requirement`**.
- **`approval_chain`** and **`approval_stage`:** the institution's, keyed `curriculum` (later chains, such as results', get their own key).
- **`curriculum_submission`** (the chain's stages as they were) and **`curriculum_decision`** (append-only).
- **`curriculum_document`** (PR D2a, append-only): a stage's or a regulator's decision linked to up to five scanned files (D2a.2).
- **`curriculum_regulator_decision`:** append-only.
- **Triggers:** a published or approved version and its contents can't change, and a version in review can't change its contents (Q6); a decision by its submitter, or a second stage by one person, is refused (Q17); a published version can't be deleted.

**Safe to roll back (expand only):** new tables, new permissions, and a new import key. Every table joins `rls:check`, the isolation sweep, the export catalogue and the purge.

## Acceptance criteria

**PR A, versions and their contents:**

1. **Versions:** labels are unique per programme; the cohort is checked as spec 0047 Q21; a never-submitted draft deletes, and nothing else does.
2. **Contents:** each refusal in Q8, Q9 and Q11 to Q13 is tested, including a level outside the qualification's labels, a course twice, an unreachable group bound, a rule naming its own course, and a cycle of three.
3. **The domain:** the prerequisite evaluator passes a fixture set covering every condition and AND/OR nesting; the cohort rule (Q4) picks the right version across three published ones; Q15's checks give each error and warning.
4. **Copying:** a copy holds everything its source did, and "what changed" lists an added course, a removed one and a changed group.
5. **The trigger:** the app's role can't change a frozen version or its contents, through the database.

**PR B, the chain, decisions and publishing:**

6. **The chain:** projected for all three types, live and new; Senate starts off for a university; a change applies only to later submissions.
7. **Who decides:** the department's HOD and the faculty's Dean decide their stages, and another department's HOD gets 404; an acting HOD decides while the HOD is away; **the submitter can't decide, and one person can't decide two stages,** through the API or the database; a vacant stage waits.
8. **Decisions:** approve through every stage to `APPROVED`; return, change, resubmit, and restart at the first stage; reject; withdraw. Each is audited, with its documents scanned.
9. **Publishing:** keeps the courses' units as they were, so a later catalogue change doesn't show on the version; locks the course and programme codes; refuses a second version for the same cohort; and needs step-up.
10. **Academics off:** every curriculum route answers 404, and the catalogue still works.

**PR A and PR B each** also have a cross-tenant test for every new table, and every new route in the sweep with its permission.

**PR C, the importer:**

11. **Met locally on 2026-12-17** (the pilot set, kept locally, through the real importers and database; counts only): 210 entries over the four sheets as the answer key says, 35 courses with prerequisites and 38 links, the hidden legacy sheet listed last and not offered, and CSC 407's units held until the catalogue's were accepted. No code change; only the person's answers (value maps, the asterisk's meaning and elective bounds, each from its sheet's footnote). **The pilot's curricula** import as drafts as the answer key says (locally, not in CI): four sheets, their entries and prerequisite links; the hidden legacy sheet isn't offered first; the course whose units differ is held.
12. A second import of a sheet makes nothing new. A worker stopped between batches resumes.

**PR D, the screens, in two PRs:**

13. **PR D1, versions:** E2E on desktop and phone, with axe: a draft prepared by an HOD from the template, edited, copied, and "what changed" read.
14. **PR D2, review and publishing:** E2E on desktop and phone, with axe: **one journey across S4 and S5:** a programme and its courses imported, a curriculum imported for it, prepared by a Programme Coordinator, approved by the HOD, returned by the Dean, corrected, resubmitted and approved by the HOD and the Dean, recorded for Senate by its secretary, published by the Registrar, and read by a lecturer, who can change nothing; the desks show each step to the right person.

**After the release:**

15. **Released, deployed and checked on the stack by the owner:** in `demo-uni`, import a curriculum, take it through the chain and publish it. **Done:** released as `c3b61bf` and deployed on 2026-12-17; checked by the owner on 2026-12-18 (staff imported with their offices, a curriculum imported, approved by the HOD and the Dean, and published by the Registrar).

## The PRs and the size

- **PR A:** versions, contents, the domain functions and the triggers (1 to 5).
- **PR B:** the chain, decisions, publishing, regulators' decisions and the desk's API (6 to 10).
- **PR C:** the importer (11, 12).
- **PR D1:** the programme's curricula, a version's page and the editor (13).
- **PR D2,** split in two (the owner's choice, 2026-12-16):
  - **D2a:** the review, publishing, the regulator, the chain's settings, the desk, and a decision's documents (B1);
  - **D2b:** the curriculum import's screens, and acceptance 14's journey across S4 and S5.

**L, about 5 weeks:** S4's size, with a harder importer (four layouts and prerequisites written three ways) and a several-stage review.

## The owner's steps

- ~~Approve or change Q1 to Q26, T48 and T49.~~ Approved 2026-12-13. **The ones hardest to undo later:**
  - **Q4:** a version applies from its cohort onward, until a newer one;
  - **Q10:** a curriculum never gives a course its own units, and publishing keeps them;
  - **Q17:** who decides a stage, and one stage per person;
  - **Q19 and Q20:** publishing is its own step, and doesn't wait for a regulator;
  - **Q26:** a curriculum desk of its own.
- **For the owner's official meeting with the pilot institution** (until then, the defaults written here stand):
  - who prepares a curriculum, and whether Senate approves curricula there (Q16, the stage that starts off);
  - whether a course ever carries different units in two curricula (Q10);
  - whether "required" (General Studies) is treated differently from "compulsory" in their results (Q9).

  Nothing in S5 waits for these.

## Affected docs

- [00](../00-glossary.md): curriculum entry, elective group, stage, the cohort a version applies from.
- [03 §4](../03-domain-model.md): the curriculum entities as built (Q5's six states replace the seven listed).
- [04 §16](../04-business-rules.md): Q4's "from its cohort onward", Q10, Q17 and Q19.
- [05 §4](../05-modules-and-features.md): what's built.
- [06](../06-api-guidelines.md): the routes.
- [08](../08-security.md): T48 and T49.
- [12](../12-testing-strategy.md): the E2E and the pilot's import test.
- [18](../18-roadmap.md): P2-S5.

## Decisions made while building

**PR A (approved by the owner on 2026-12-15):**

| # | Decision | Why |
| --- | --- | --- |
| A1 | **A version's contents are written whole,** in one `PUT /curricula/{id}/contents`, instead of four separate routes for entries, groups, rules and requirements. | An elective names its group and a rule names an entry: written apart, a half-saved state would break those links. One write is checked whole and is never half done. |
| A2 | **An elective names its group when it's saved,** not only at submission (Q15 listed it there). | The database holds the link (a foreign key), so an elective outside every group can't exist even in a draft. The editor adds electives inside a group. |
| A3 | **A level is stored by its position** in the qualification's labels (1 for 100 Level), never by its label or its row. | A label can be renamed in Academic settings; the position stays. |
| A4 | The **Management (read-only)** role reads curricula, as it reads the catalogue. Q23 didn't list it. | It's the read-only role for the institution's leadership. |
| A5 | **"Current"** (the version new students get now) takes the cohort being admitted today, with a session starting in September `[VERIFY]`, until S6 makes sessions. | Only a mark on the page; nothing is decided by it. The same default as S4's E6. |
| A6 | **The special period types** (SIWES, Teaching Practice, summer…) are read from the institution's profile snapshot until S6 projects them into a table. An institution without a profile has only semesters. | They exist only in the snapshot today (spec 0041). **Since [spec 0049](0049-calendar-and-rollover.md) PR A they're read from the calendar's own table** (its A12). |
| A7 | **"Copied from" is the source's id, not a foreign key.** A never-submitted draft can be deleted after it was copied; its copies then show no source. | A foreign key would stop that deletion, or, with the tenant in the key, clear more than the link. |
| A8 | **Only the tables' owner deletes a version that was submitted,** and its contents: the purge (spec 0038) and the tests' cleanup, which run as the migrator. Every other role, the app's included, is refused by the trigger. | An institution's purge must remove everything; nothing else may remove a submitted curriculum. |
| A9 | **The app's role updates only a version's terms and state, and an entry's course as published.** Contents are replaced (deleted and written again), never updated in place. | Fewer columns the app can change means fewer ways round the triggers; it also keeps the isolation sweep's guarantees. |
| A10 | **While a version is approved, each entry takes its course's code, title and units once,** and nothing else changes: the trigger's one exception, for PR B's publishing. | Q10's snapshot is written in the same transaction as publishing, before the version becomes published and nothing may change. |
| A11 | **A rule may name a course outside the version**, checked only against the catalogue. A prerequisite taught later than its course is a warning, not an error. | Q13: a Mathematics prerequisite for a Computer Science course is normal. |
| A12 | **The route sweep knows an Academics route:** on a host whose institution lacks Academics, it answers 404 before any credential is read (ADR-020; the product guard runs ahead of authentication). | Curricula are the first routes outside Core. |
| A13 | **CI's `build-test` job has a 75-minute limit,** up from 55 (docs/13). | A green run now takes 49 to 51 minutes; at 55, a slow runner cancelled this PR's green run in its last step. |

**PR B (approved by the owner on 2026-12-15):**

| # | Decision | Why |
| --- | --- | --- |
| B1 | **Documents on decisions come with PR D2,** with the upload screens, as an append-only link table (expand only). PR B's decisions carry a comment, and a body's carries its meeting's date and reference. Acceptance 8's "with its documents scanned" moves to D2. | An upload needs the file scanner's flow from a screen; nothing in PR B's API can use a document before then, and the link table adds nothing to the decision rows, which never change. |
| B2 | **Who decides a stage (Q17), exactly:** for an office, its holders now (substantive or acting, by their in-force grants) **at the nearest unit, from the programme's owner upward, where that office has a holder.** For a body, the chair and secretary in office of the active body with that function; for a unit's body (a Faculty Board), the nearest one above the owner. Nobody there: the stage is vacant and waits. | The office's catalogue (S3) has no "this unit has an HOD office" apart from its appointments, so a unit has the office when someone holds it. |
| B3 | **One who can read a version but doesn't hold its waiting stage is told so,** 422 `curriculum.stage_not_yours` (likewise `own_submission` and `decided_before`), and one who can't read it gets 404. | Q22 lets them read it (a stage they decided before, the Registry); hiding a version they can open would only confuse them. |
| B4 | **Submitting a version whose checks fail** answers 422 `curriculum.not_ready` with the checks' errors, as `GET /curricula/{id}/checks` gives them. Warnings never stop a submission. | The page shows the same list it would have shown before the click. |
| B5 | **The desk's shape:** `toDecide`, `toPublish` and `vacant`, each a count and the first five (the programme, the label, the cohort and the stage where it waits), or null for one who can't act on it. `vacant` goes to anyone who manages appointments. | D1's desk shape. Making an acting appointment is how a vacant stage moves (Q17). |
| B6 | **A regulator's decision is recorded only of a version that was submitted** (409 `curriculum.not_submitted` on a draft never submitted), only for one of the qualification's regulators, dated today or before, and with conditions exactly when it's "approved with conditions". | A draft nobody has submitted can't have gone to a regulator. |
| B7 | **The review's names and comments** are shown to those with a part in it: those who may prepare the version, the holders of its waiting stage, those who decided a stage, and the Registry. Others who read a published version see its stages, outcomes and days only. | Q22 makes a published curriculum public inside the institution; who said what in its review is the review's own. |
| B8 | **Publishing locks the programme's code only if it has one** (a programme may have none yet, spec 0047), and every course code the version names. | Nothing to lock otherwise; the lock is written the first time and never moves. |
| B9 | **PR A's insert check on a version now runs after the insert** (the same trigger function, an `AFTER INSERT` trigger). | Run before, it refused another institution's row with its own message, ahead of row-level security; the isolation sweep expects row-level security's refusal. |
| B10 | **A chain's office stages are the institution's unit offices** (active, held at a unit, not on a programme); **its body stages are the functions of its active bodies.** A chain has 1 to 8 stages, a holder once, at least one on; it's changed with `If-Match` on its own version. | A stage nobody could ever hold would wait for ever. |
| B11 | **Publishing checks the cohort itself** (409 `curriculum.cohort_published`) before the database's unique index would refuse. | The index stays the guarantee; the check gives the Registry a clear reason. |
| B12 | **Each decision moves the version's own counter,** so a decision sent from a page read before another stage decided is refused (412). Decisions, submitting, withdrawing and publishing all take `If-Match`. | A reviewer decides what they saw (Q6). |
| B13 | **An institution live before S5 with no profile has no chain,** and submitting answers 409 `curriculum.no_chain` until the Registry sets one. | Spec 0041: no profile, nothing to project; making one up would be a chain nobody chose. |
| B14 | **`curriculum.version.decide` is privileged, as `publish`, `regulator.record` and `chain.manage` are,** so the HOD and Dean roles now require an authenticator factor at sign-in (docs/08 T3). Q21 marked only publishing and the chain privileged. | Each decision needs step-up (Q17), and only a non-privileged user may step up with a password alone: unprivileged, an HOD could approve a curriculum on a password. Every other step-up permission is privileged. Staff tests that signed in an HOD without a factor now enrol one. |
| B15 | **Curriculum writes are audited in their own transaction, with no outbox event for now** (the owner's decision, 2026-12-16). The spec had promised one with every write. Events are added when the first module needs to react to a curriculum (likely Phase 4, when students are tied to versions). | The platform's outbox carries only emails today: ADR-008's domain events are deferred (ADR-019), and nothing would listen to a curriculum event yet. The audit records already hold the full history, so nothing is lost. |

**PR C (approved by the owner on 2026-12-16):**

| # | Decision | Why |
| --- | --- | --- |
| C1 | **One sheet is committed whole, in one transaction** with the import's own state (the engine's all-at-once mode), and the draft is keyed by the import's id, so the database holds one draft per import. Acceptance 12's "a worker stopped between batches resumes" is met this way: a commit stopped part-way wrote nothing, and the next pass commits it whole. | A curriculum is one record: half a draft would be wrong, and there are no batches to resume. |
| C2 | **A second import makes nothing new when a version of the programme for that cohort already holds exactly the same courses,** at the same levels, periods and kinds. A sheet that differs makes a new draft, with the next label. | "The same sheet again" is what acceptance 12 means; a sheet with changes is a new draft to review. |
| C3 | **The layout:** one block of columns, or two side by side (a semester each); a course's level and semester come from a column (merged down) or from the heading rows above it, which are read from above the header row too. **A heading is read strictly:** a level, a semester or both, with at most a few words like "courses"; a note that mentions a semester isn't one. A new level heading starts its semesters again. | The pilot's four layouts; a misread note would put courses in the wrong semester without anyone seeing why. |
| C4 | **Statuses:** C, Core and Compulsory are compulsory; E, Elective and Optional are elective; R, Required, GST, ENT and GST/ENT are required. Any other word is a row error until the person maps it. A course with no status is compulsory, unless the person says otherwise for the sheet. | Q9; "GST/ENT marked C" stays compulsory, as the sheet says (the pilot question on Q9 waits for the meeting). |
| C5 | **Prerequisites:** parts joined by `&`, a comma, `;`, `+` or "and" are each needed; `/` means each too, unless the person says it means either; "or" means either; a bare number takes the code before it's letters (`MTH 101/102`). One that can't be read, or isn't in the catalogue, is left out with a warning, never guessed. | The pilot writes them three ways; `/` is read both ways in Nigerian handbooks, so the person decides it. |
| C6 | **Three things hold the commit until the person answers** (as an unmapped value does): what the sheet's asterisk means, accepting the catalogue's units where the sheet's differ (Q10), and the elective bounds of each level and semester that has electives (Q24). Each answer is part of the mapping. | Q24's list of what the person states or confirms. |
| C7 | **A course not in the catalogue, a retired one, one listed twice, or one with no level or semester is a row error;** committing with "skip rows in error" makes the draft without them. A title that differs from the catalogue's is a warning; the catalogue's stands. | Q24: held for the person; the draft is reviewed anyway. |
| C8 | **The importer is Academics' (ADR-020):** while Academics is off, it isn't listed, its template and a new import are 404, an existing import's page is 404, and the worker ends the import with `import.importer_unavailable`. The engine gains an importer's product. | Curricula are the first records an import writes outside Core. |
| C9 | **A filled-in curriculum template is still mapped:** the person names the programme and the cohort. The engine's template may now have no mapping of its own. | Spec 0043 Q-B2 checks a template straight away; a curriculum can't be checked without its programme. |
| C10 | **The engine lets an importer read the file beyond its rows:** its sheet's rows above the header row, and another sheet's (the Accounting prerequisites). | The first headings sit above the column headings; the pilot's prerequisites are on their own sheet. |
| C11 | **Two moves, no behaviour changed:** the template workbook helper from the catalogue module to the import engine, so Academics uses the engine's and not a Core module's internals; and a version's write helpers from the version's page service to `curriculum-store.ts`, so the worker commits without the page's settings and review readers. | ADR-020, and a lighter worker. |
| C12 | **At most 2,000 rows a sheet.** An elective group's key is `L2-S1` (level, period) and its name "200 Level, semester 1 electives". | A curriculum is a few hundred rows; the keys are the version's own. |
| C13 | **One audit event,** `curriculum.version.created`, with the import's id and the counts of entries, groups and rules, as the person who committed. | The version's history starts at its import; the import's own audit records the rows. |
| C14 | **A mapping that doesn't fit** (a programme the person doesn't prepare, or another institution's, a closed one, an invalid cohort or label, a label taken) sends the import back to its mapping (`import.mapping_invalid`), as the other importers' do. | Out of scope stays unseen: the import can't tell one reason from another. |

**PR D1 (approved by the owner on 2026-12-16):**

| # | Decision | Why |
| --- | --- | --- |
| D1.1 | **Built on main, not on PR C:** the version screens use PR A's and PR B's API only; the importer's screens, which need PR C, are D2's. | It merges without waiting for PR C, and without its squash merges. |
| D1.2 | **A version's page shows the levels the programme spans** (its normal duration, two semesters a level), and any other that holds something. **The checks warn of an empty level only within that span:** the API now passes the programme's normal duration to them. | A 4-year B.Sc. had warnings and empty cards for 500 and 600 Level, which its qualification has and it doesn't use. A PR A check, fixed here. |
| D1.3 | **"From the template" (acceptance 13) is a new draft holding the programme's own levels, ready to fill.** A new curriculum starts that way or as a copy of any of the programme's versions (the latest offered first). Its cohort defaults to the session being admitted now (A5). | The programme's levels are its template; copying is Q7's own path. |
| D1.4 | **Editing is one period at a time,** and saving writes the whole version with the version it was read at (A1). Courses are added from the catalogue by code or title; one already in the version isn't offered. | Q25; a whole write is never half done. |
| D1.5 | **The editor's prerequisite is "passed, every one of" courses of the version at its level or below.** A rule saying more (one of, units passed, a level completed, a corequisite) is shown and kept as it is. | The common case, in two clicks; richer rules come from the importer or a later editor, and are never lost by an edit here. |
| D1.6 | **A period's electives get one group by default,** keyed `L1-S1` as the importer's are (C12). A period with several groups (from the API) is edited with a group per elective. The browser asks for at least one bound and a smallest no larger than a largest; the API decides again. | Q11's groups, without making a person name them. |
| D1.7 | **Requirements (SIWES, teaching practice, projects, practicals) and option limits are shown, not edited, in D1;** an edit keeps them as they are. | They come with the importer and the API; editing them is D2's or later. |
| D1.8 | **The programme's Curricula section shows only when the API answers** (Academics on, and the person may read curricula). "Start a curriculum" is offered to anyone holding `curriculum.version.prepare` on a unit or the programme, while the programme isn't closed; the API decides. There's no navigation item: curricula are reached from their programme. | ADR-020: the page asks the API rather than guessing the product's state. The desks (D2) are the other way in. |

**PR D2a (approved by the owner on 2026-12-17):**

| # | Decision | Why |
| --- | --- | --- |
| D2a.1 | **D2 split in two** (the owner's choice, 2026-12-16): D2a the review and the screens around it, D2b the curriculum import's screens and acceptance 14's journey. | Each reviews and merges on its own; the import's screens need none of D2a's. |
| D2a.2 | **A decision's documents (B1) are one link table, `curriculum_document`,** for a stage's decision and a regulator's: exactly one parent (a database check), at most five a decision, a file linked once. Append-only to the app; a trigger checks the parent belongs to the same version. Deleted only with its version or the institution. | One table and one reader for both; the decision and its documents are written in one transaction, and can't be changed after. |
| D2a.3 | **The files module (Core) holds the file** through three published functions, never its tables (ADR-020): `hold` (the uploader's own, scanned clean, not held already; else 422 `file.not_holdable`), `readHeld` and `names`. **A held file leaves its uploader's Documents and can't be deleted** (409 `file.held`), so the record can't lose its evidence. The hold is audited, one `files.held` event per file. | A document attached to a decision is part of the record (invariant 5). Uploading stays the files module's flow (spec 0010), scan included. |
| D2a.4 | **Documents are read only by the version's detailed readers,** through `GET /curricula/{id}/documents/{fileId}`: those who may prepare it, the Registry, the holder of the waiting stage, and those who decided in the latest submission. Anyone else, including one who reads the version, gets 404. | The same rule as names and comments (Q22): a lecturer reads a published curriculum's outcome, not the minutes behind it. The spec had said "those who may see the version". |
| D2a.5 | **A version's view names the regulators** its programme's qualification answers to, read through the catalogue directory. PR B's check read the programme's table for them; it now reads the directory too (ADR-041). | The screen offers only the right regulators; Academics reads Core's catalogue only through its published reader. |
| D2a.6 | **Where things are:** the review on the version's page, above its contents; the curriculum desk on the Programmes page beside the catalogue's (Q26); the chain's settings on Academic settings, for those who may change it. | Each is where the person already looks: the version for its review, Programmes for what waits, Academic settings for the institution's rules. |
| D2a.7 | **The review's forms:** submit is disabled while the checks find an error (the API checks again); a return or a rejection needs a comment; a body's stage asks for its meeting's day and reference; a document can be attached only once its scan is clean (an unfinished upload is left out, and the scan is asked about until it answers); "Record a regulator's decision" is offered only when the programme's qualification names a regulator. | The screen says what the API would refuse, before the person asks. |
| D2a.8 | **A form closes, or says "saved", only once the refreshed page is drawn;** and **a 412 refreshes the page,** so its message ("here are the latest values") is true: the chain shows the saved chain, the editor is redrawn from the latest version, and a form whose action is no longer offered closes. Here and in D1's editor and version details. | Before, a form closed first and the page showed the old version for a moment (the change seemed lost, and an action sent then carried the old `If-Match`); and after a 412 nothing refreshed, so every retry failed the same way until the person reloaded. |
| D2a.9 | **Two fixes in D1's screens:** the elective group's select read its value after the event had gone (the fault that crashed the chain's checkbox), and the approval chain's card grew past a phone's width with its longest option. | Found by D2a's E2E; it now also fails any screen wider than the phone. |
| D2a.10 | **The E2E runs its review with the body's stage off** and puts the chain back as it found it (with an after-all step if the test times out). | Its journey has no body's secretary; `review.int.spec.ts` records a body's decision. A test that changed the institution's chain must never leave it changed. |

**PR D2b (approved by the owner on 2026-12-17):**

| # | Decision | Why |
| --- | --- | --- |
| D2b.1 | **The import view names the elective groups still waiting:** `held.electiveGroups`, each level and period without bounds with its courses and units, in the curriculum's order, present while some wait. Kept in the import's `held` (JSON): no migration. | PR C sent only a count; the screen must ask each group's bounds, and only the check knows which groups there are. |
| D2b.2 | **A curriculum import starts from its programme's page** ("Import from a spreadsheet", beside "Start a curriculum"), which carries the programme into the matching. The Imports page lists curriculum imports; for someone who imports only curricula, its empty state points to Programmes. | A curriculum is one programme's; the person is on its page when they think of it. |
| D2b.3 | **The curriculum's matching:** the programme, the cohort (the one being admitted by default) and an optional label; the sheet's course columns as one block, or two side by side; level and semester columns, or headings above the courses; prerequisites on another sheet; what "/" means; a course's status when it has none. Columns are guessed from the headings (a heading met twice starts the second block). No "keep this matching": a curriculum's matching names its programme. | Q24's four layouts, in the bridge every importer has. |
| D2b.4 | **The holds are answered at the check, beside the rows that show why:** what the asterisk means (three choices), accepting the catalogue's units (one button), and each level and semester's elective bounds (at least one bound each, the least no more than the most). Each answer goes with the matching and is kept while the programme stays the same. | As the course importer's struck rows (spec 0047 Q28): the rows explain the question. |
| D2b.5 | **A status or level word UniVarse doesn't know stays a row error:** the person fixes the sheet, or makes the draft without those rows and adds them on its page. Matching such words on screen isn't offered yet. | The importer doesn't report the values it met (the other importers' value lists); the pilot's sheets use the known words. Later, if a pilot needs it. |
| D2b.6 | **The check's last step says what it makes:** "A draft to make" and "Make the draft", with no day it takes effect (a draft has none), and "A draft curriculum added" after, whatever the number of rows. The finished card links to the programme's page. | One sheet makes at most one draft; the count the engine keeps is of rows written. |
| D2b.7 | **Acceptance 14's journey** switches Senate's stage on for the run and puts the chain back as found; Senate's secretary is a staff member with the Registrar's role, and the coordinator is granted on the programme. The journeys' shared steps moved to `e2e/curriculum-helpers.ts`. | The seeded chain starts with Senate off; at most universities the Registrar is Senate's secretary, and recording a body's decision needs the deciding permission (Q17), as `review.int.spec.ts` sets it up. |
| D2b.8 | **Two fixes found here:** the import check step's inputs were squeezed to 22px (the bounds, and the add card's date, which had its own workaround), because the checkbox label's global rule `.check input` also matched the check step's `check` block; it now sizes only the label's own checkbox (`.check > input[type='checkbox']`), and both workarounds are gone. And the course import's "leave out the rows in error" no longer says "and the units under them". | Found by the visual round and in passing; fixed where the two blocks' names collide, not by overriding the width again. |

## Out of scope

- Binding a student to a version, and moving one between versions (Phase 4, spec 0040 Q4).
- Offerings, registration and prerequisites applied to students (Phase 4); the degree audit (Phase 5).
- SIWES, Teaching Practice and project operations (later phases).
- Compliance views against CCMAS, NBTE or NCCE (later, spec 0040).
- Other approval chains (results, Phase 5), which will reuse `approval_chain` under their own key.
- Reading a Word document.
