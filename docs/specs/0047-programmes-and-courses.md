# Spec 0047: Phase 2's P2-S4, programmes and courses

**Status:** **Approved by the owner on 2026-12-08, all as written** (Q1 to Q28, ADR-041, the threat row T47).
**Phase:** 2, slice **P2-S4** of [spec 0040](0040-phase-2-institution-setup.md) ("Programmes and courses").
**Builds on:**

- [spec 0040](0040-phase-2-institution-setup.md) (approved 2026-11-26):
  - Q3, one owning department with optional participants;
  - Q8, NCE subject combinations;
  - Q9, regulatory specifics are `[VERIFY]` reference data;
  - Q10, rules chosen by the qualification, never by the institution's type;
  - Q14, the `PROGRAMME` scope;
  - T41, T42 and T45;
- [spec 0041](0041-institution-profiles.md): the profile snapshot holds each institution's qualifications, with their family, award, level labels and regulators. **S4 projects that part;**
- [spec 0042](0042-org-tree.md): units, their types and kinds, effective dates, code reservations, the `ORG_UNIT` scope. It left a unit's programmes to S4;
- [spec 0043](0043-import-framework.md): the import engine. Its XLSX reader already marks struck-through cells, for S4's retired courses;
- [spec 0044](0044-staff.md): offices, appointments and their grants, role scopes, value maps, the batched commit. It left the programme offices to S4;
- **the owner's Phase 2 guidance documents (2026-11-26), kept locally:** their parts on programmes, ownership, entry routes, ND and HND, the course catalogue, classifications, equivalences, accreditation, and NCE combinations;
- **the owner's synthetic pilot set (2026-11-26), kept locally:** a programmes export and a course catalogue in five sheets, with an answer key.

## Why

An applicant applies to a **programme**. A student registers **courses**. A fee follows the programme and the level. A result is for a course. S1 built where the institution's work sits, and S3 who does it; S4 records what the institution teaches and awards.

Almost every later record points at a programme or a course, many of them append-only. So S4 favours rules that can be loosened later over ones that would have to be tightened after data exists.

## What exists today

- **The profile snapshot's qualifications:**

  | Type | Offered by default | Present, off |
  | --- | --- | --- |
  | University | Bachelor's, PGD, master's, doctorate | Diploma, Certificate |
  | Polytechnic | ND, HND | NID, Certificate, Professional Diploma |
  | College of education | NCE | B.Ed., B.A.(Ed.), B.Sc.(Ed.), PGDE, NSQ |

  Nothing reads them yet. **No profile lists entry modes, course tags or course levels.**
- **The programme offices** (Programme Coordinator, Level Coordinator, Course Adviser) are in the snapshot and aren't projected.
- **`ScopeType` already holds `PROGRAMME`.** The policy counts such a grant for nothing, and no role lists it.
- **No academic session exists.** Sessions are S6's.
- **The documents place programmes in the Academics product** ([01 §5.1](../01-product-brief.md), [02 §6](../02-architecture.md)).

## Decisions (approved)

### The boundary

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q1 | **What S4 builds:**<ul><li>qualifications, entry modes, course levels, course tags and teaching subjects, as the institution's own lists;</li><li>programmes, with their owners, entry routes, options, NCE combinations, ND → HND links and accreditation records;</li><li>the course catalogue and course equivalences;</li><li>the `PROGRAMME` scope and the Programme Coordinator;</li><li>the programme and course importers;</li><li>the screens.</li></ul>**Not:** curricula, prerequisites, elective rules and the approval chain (S5); sessions (S6); admission requirements (Phase 3); course offerings (Phase 4). | Spec 0040's slice. |
| Q2 | **Programmes and courses belong to Core, in a new module, `catalogue`** (ADR-041, below). S5's curricula stay in Academics. | Admissions needs programmes to admit into, and Bursary needs them for fees. With programmes inside Academics, an institution that takes Admissions alone couldn't set one up, because a product that's off answers 404. |

### The institution's lists

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q3 | **`qualification` is projected from the snapshot:** key, abbreviation, name, family, award, level labels in order, regulators, and whether it's offered. As in spec 0044 Q2, it's all or nothing, only into an institution with none, and never over an edit.<br>**The institution:**<ul><li>renames one, edits its labels, and turns one on or off;</li><li>adds its own (a B.Pharm., say), choosing one of the existing families;</li><li>can't change a qualification's family or award once a programme uses it, or remove a level label a programme uses.</li></ul>**Turning one on needs a reason,** and the screen says it isn't a claim of approval. | The family is what rules read (spec 0041). Changing it under a programme would change that programme's rules silently. |
| Q4 | **Three lists the profiles don't have are seeded from the institution's qualification families,** never its type:<ul><li>**entry modes** (the table below);</li><li>**course levels:** the labels of its undergraduate, ND, HND, NID and NCE qualifications; for postgraduate families, "700 Level" (PGD), "800 Level" (master's) and "900 Level" (doctorate) `[VERIFY]`;</li><li>**course tags** (Q16).</li></ul>The defaults sit in `packages/domain`, with a drift test against the migration, as S3's office defaults do. Each list is the institution's to rename, extend and archive. **No new profile version.** | A course's level isn't always a student's: a master's student in "Year 1" takes 800-level courses. Seeding by family gives a dual-mandate college both sets with no branch on its type (ADR-039). |

**The seeded entry modes.** An institution gets those that apply to a family it has.

| Key | Name | Families |
| --- | --- | --- |
| `utme` | UTME | bachelor, ND, NCE |
| `direct_entry` | Direct Entry | bachelor |
| `hnd_admission` | HND Admission | HND |
| `transfer` | Transfer | bachelor, ND, HND, NCE |
| `postgraduate` | Postgraduate Admission | PGD, master, doctorate, PGDE |
| `direct_application` | Direct Application | diploma, certificate, professional diploma, NID, NSQ |

**A mode can be used only by a programme of its families.** So Direct Entry can never stand in for HND Admission, as the documents insist. The institution can add its own modes, and can widen a seeded one's families, except that `hnd_admission` stays HND's only and `direct_entry` never takes HND.

### Programmes

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q5 | **A programme is one award, in one discipline, studied one way:**<ul><li>name ("Computer Science"; the award comes from its qualification), code, description;</li><li>qualification and study mode (`FULL_TIME`, `PART_TIME`, `SANDWICH` or `DISTANCE`);</li><li>owner and participants (Q7), durations (Q8), entry routes (Q9);</li><li>minimum units to graduate (optional until S5 publishes a curriculum);</li><li>its first session, and its status (Q10).</li></ul>**A part-time version is its own programme, and so are ND and HND in one discipline.** Two programmes that aren't closed can't share a qualification, name and study mode. | Each has its own duration, fees, curriculum and often its own accreditation. One record with a "mode" list would need each of those twice. |
| Q6 | **A programme's code** is 2 to 20 letters, digits and hyphens, upper-case, and optional until assigned. It's **unique among every programme code the institution has used**. It locks once an issued identifier carries it, with spec 0042 Q8 and Q9's rules. The screen suggests one from the qualification and the owner's code (`BSC-CSC`). | T45. The documents show one discipline code on several awards, so a department's code alone can't name a programme. |
| Q7 | **One owner, optional participants:**<ul><li>**the owner is an active academic or research unit,** usually a department. A faculty with no department for the programme may own it;</li><li>participants are active academic or research units, and **participating gives no authority** over the programme;</li><li>**changing the owner** needs the permission on both units, step-up, an effective date and a reason. The confirmation says whose authority changes.</li></ul>**Spec 0040 Q3 is refined:** it said "department". | The pilot's LL.B. belongs to its Faculty of Law, with no department. A new owner means a new HOD and Dean over the programme, so it's treated like moving a unit (T41). |
| Q8 | **Durations are whole semesters:** normal, minimum and maximum, shown as years ("4 years", "1½ years").<ul><li>The maximum is suggested as 1.5 times the normal, rounded up ([04 §6](../04-business-rules.md), `[VERIFY]`), and is editable;</li><li>minimum ≤ normal ≤ maximum;</li><li>the programme's levels are the first of its qualification's labels, one per year or part of a year. A duration needing more labels than there are is refused, saying so.</li></ul> | An 18-month master's is three semesters, so years alone can't hold it. |
| Q9 | **Each entry route on a programme** names the mode (Q4), **the level it enters at**, and the normal duration from there. That duration is suggested from the entry level (Direct Entry into 200 Level of a four-year degree: three years) and is editable.<br>**Subject requirements, cut-offs and quotas are Phase 3's.** | The pilot's export lists a Direct Entry duration for each programme. Entry level is a programme's fact; who qualifies is admission's. |
| Q10 | **Four statuses:**<ul><li>**`PLANNED`:** set up, not running (waiting for approval, say);</li><li>**`ACTIVE`:** runs, and may admit;</li><li>**`PHASING_OUT`:** admits no one; its students finish;</li><li>**`CLOSED`:** over, and kept.</li></ul>**Moves:** `PLANNED` → `ACTIVE` or `CLOSED`; `ACTIVE` ↔ `PHASING_OUT`; `PHASING_OUT` → `CLOSED`; `CLOSED` → `PLANNED`. Each needs step-up, an effective date and a reason. To become `ACTIVE`, a programme needs a code, an offered qualification, an active owner and at least one entry route. **A programme is never deleted.** Phase 4 refuses to close one that still has students. | "Inactive" in a registry's file can mean three different things, and admission must know which. |
| Q11 | **Every change is dated and kept in `programme_change`:** append-only, with the state after the change, its effective date (today or earlier, in date order), when it was recorded, who made it and why. A programme can be read as at a date. | Spec 0042 Q6's pattern. Accreditation visits and transcripts ask what a programme was. |
| Q12 | **Options, with rules by family:**<ul><li>**outside NCE:** an option or specialisation, with a name and an optional code;</li><li>**NCE: a subject combination.** It has a first subject and a second, or one subject as a **double major**. Subjects come from the institution's `teaching_subject` list (name, code, the department that teaches it). The order counts: Mathematics/Physics and Physics/Mathematics are two combinations `[VERIFY]`.</li></ul>An option is archived, never deleted. | Spec 0040 Q8 and the glossary. Combinations built from a subject list can't be misspelt, and each subject leads to its department. |
| Q13 | **ND → HND is a link between two programmes,** with conditions as text for staff to read. UniVarse doesn't evaluate them. Only an ND-family programme may lead to an HND-family one. A link admits, promotes and enrols no one. | The documents: completing an ND isn't admission to an HND. Phase 3 writes the checks, with NBTE's requirements as they are then. |
| Q14 | **Accreditation records** state what a regulator decided, as the institution entered it:<ul><li>for one programme, or for the institution itself;</li><li>the regulator, which must be one its qualification has. A college's degree has NCCE and NUC, each with its own records;</li><li>the decision: `APPROVED_TO_RUN`, `FULL`, `INTERIM`, `DENIED` or `WITHDRAWN` `[VERIFY]`, with its date, reference, validity dates and review date.</li></ul>**A record is never edited.** A mistake is voided once, with a reason, and entered again.<br>**"Accredited" is always worked out for today, never stored:** a record past its end date reads "Expired", and no record reads "None recorded".<br>**A programme can be `ACTIVE` without one,** with a clear warning. | Spec 0041 Q9: nothing in UniVarse may look like approval that wasn't given (T47). It's a warning and not a block, because when a new programme may start relative to its first accreditation is the regulator's rule. |

### Courses

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q15 | **One course, one code, one record, whoever uses it:**<ul><li>**the code** is letters then digits, with an optional letter at the end, shown one way ("CSC 101"). `csc-101`, `CSC101` and `CSC  101` are the same code;</li><li>**a code belongs to one course for ever,** retired courses included. A mistyped one can be corrected until a published curriculum or a later record uses the course; then it locks, and a renumbered course is a new course with an equivalence;</li><li>title and description;</li><li>**credit units, a whole number from 0 to 60** `[VERIFY]`;</li><li>level (Q4) and usual semester, both optional;</li><li>**the owner: any active unit except the root;**</li><li>tags (Q16), contact hours (Q17) and status, `ACTIVE` or `RETIRED`.</li></ul>**If real pilot files show a code reused for a different course, this is decided again before S5 publishes a curriculum.** | The documents' unique code rule, and T45. A course's owner can be administrative: the pilot's General Studies is a directorate. Allowing reuse later is a small change; taking it back after results exist isn't. |
| Q16 | **Tags say what kind of course it is. They never say core, elective or required.** Seeded: General Studies, Entrepreneurship, Foundation, Professional, Practical, Workshop, Laboratory, Project, Seminar, Industrial Training (SIWES), Teaching Practice. A course may have several.<br>**This changes [03 §4](../03-domain-model.md) and [04 §16](../04-business-rules.md),** which list core and elective as tags. | The same course is core in one programme and elective in another (the pilot has one). That belongs to the curriculum, in S5. |
| Q17 | **Contact hours by component:** theory, tutorial, practical, workshop, laboratory, studio, fieldwork. Each is a decimal to one place, stated **per week or per semester** as the institution's document states it, and never converted. | NUC's documents count hours in a semester, and NBTE's count them in a week. Converting needs a number of weeks UniVarse doesn't know. Tutorial is new to [03 §4](../03-domain-model.md)'s list. |
| Q18 | **Every change to a course is dated and kept** in `course_change`, as Q11. Retiring one needs a reason, and it can be brought back. A retired course stays readable, and an equivalence can still name it.<br>**What S5 must keep:** a published curriculum holds the title and units it was approved with, so changing a course never changes one (T40). | [03 §4](../03-domain-model.md): a change of units affects future offerings only. |
| Q19 | **An equivalence is a decision that two sides stand for the same learning:**<ul><li>one course to one, one to several, or several to one. Never several to several;</li><li>**passing every course on one side counts as the other,** in both directions unless the decision says one way;</li><li>a reason, the session it applies from, and, if needed, the programmes it's limited to;</li><li>**nothing is inferred:** A with B and B with C never gives A with C.</li></ul>A difference in total units between the sides is shown to the approver. | Both directions happen: a student who passed the old course needs it to count for the new one, and one who failed it takes the new one instead. The glossary says "count for one another". |
| Q20 | **An equivalence takes two people:**<ul><li>**one proposes and another approves.** Nobody approves their own, held by the use case and by a database check;</li><li>approval needs step-up and records **which academic body decided, when, and its reference**. UniVarse records that decision; it doesn't replace it;</li><li>states: `PROPOSED` → `APPROVED`, `REJECTED` or `WITHDRAWN`;</li><li>**an approved one is never edited** (a trigger). It can be ended once, from a session, with a reason, by the same two steps.</li></ul>S5 decides whether equivalences also move onto its approval chain. | It changes what students are judged to have passed. S4 comes before the chain, so it keeps the part that matters most: no one decides alone. |
| Q21 | **Sessions are written `2025/2026` until S6.** The format and consecutive years are checked. S6 creates the sessions and links these to them. | S4 needs the value in two places, and a session table made now would be designed without its calendar. |

### Authority

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q22 | **The `PROGRAMME` scope joins the policy:**<ul><li>the context is the **loaded** programme's id and its owner's path;</li><li>it's covered by an institution grant, a unit grant on the owner or any unit above it, or a programme grant on that programme;</li><li>**a programme grant covers nothing else:** no unit, no staff member, no course;</li><li>the function that lists a person's **unit** scopes returns unit grants only, so a programme's id is never read as a unit's.</li></ul> | Spec 0040 Q14. The last point is a fault the change could introduce: that function feeds the staff and structure lists. |
| Q23 | **Nine permissions:**<ul><li>`catalogue.programme.view` and `catalogue.course.view`;</li><li>`catalogue.programme.manage` and `catalogue.course.manage` (privileged; step-up for the actions named in Q7 and Q10);</li><li>`catalogue.accreditation.view`, and `catalogue.accreditation.manage` (privileged, step-up);</li><li>`catalogue.equivalence.propose`, and `catalogue.equivalence.approve` (privileged, step-up, institution only);</li><li>`catalogue.settings.manage` (privileged, step-up, institution only): Q3 and Q4's lists and the teaching subjects.</li></ul>Proposing needs the permission over the owner of at least one course involved. | One permission, one boundary (spec 0044 Q18). |
| Q24 | **Reading the catalogue isn't limited by scope.** Holding `catalogue.programme.view` or `catalogue.course.view` anywhere shows every programme and course, with their history and approved equivalences. **Scope limits** accreditation records, proposals, and every change; out of scope is 404. Who made a change, and why, shows only to those who may make one there.<br>**Spec 0040 Q14 is refined** for these reads. | A Head of Computer Science must find Mathematics' courses to use them. What an institution teaches is in its prospectus; a regulator's conditions aren't. |
| Q25 | **The roles after S4:**<ul><li>**`REGISTRAR`:** all nine;</li><li>**`INSTITUTION_ADMIN`:** all but `catalogue.equivalence.approve`;</li><li>**`DEAN` and `HOD`:** both views, `accreditation.view` and `equivalence.propose`, in their unit;</li><li>**`MANAGEMENT_VIEWER`:** both views and `accreditation.view`;</li><li>**`LECTURER`:** both views;</li><li>**`PROGRAMME_COORDINATOR` (new):** both views, and `accreditation.view` on their programme.</li></ul> | An equivalence is an academic decision, and the IT Admin's role is technical. A proposal changes nothing by itself, so it's a safe first piece of scoped work for Deans and HODs. |
| Q26 | **The Programme Coordinator is the first programme office:**<ul><li>held on a programme by one person at a time, through spec 0044's appointments, with their dates, acting covers, notices and history;</li><li>it grants `PROGRAMME_COORDINATOR`, which can be granted only at `PROGRAMME` and only through the office;</li><li>the migration adds it where the institution has no office with that key, and reports the rest;</li><li>closing a programme ends its appointments in the same transaction. The staff module joins a registry for this, as in Q27.</li></ul>**Level Coordinator and Course Adviser wait for Phase 4,** which brings the `COHORT` scope. | Their work is one level's registration. On a whole programme, they would gain every level's students on the day Phase 4 gives their role permissions (T41). |
| Q27 | **A unit that owns something can't be archived:** archiving is refused, with the counts, while it owns or takes part in a programme that isn't closed, or owns an active course or teaching subject. Retyping a programme's owner to an administrative type is refused too. An inactive unit keeps what it has and takes nothing new.<br>**The org module asks, through a registry each module joins;** it never reads the catalogue's tables. | Spec 0042 Q5. The catalogue depends on the org module, so the org module can't depend back on it. |

### Import and screens

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q28 | **Two importers on spec 0043's engine, and the screens,** as set out below. | The pilot's files are the test. |

**Both importers:**
- **an existing programme or course is never changed.** Differences are warnings;
- **values are suggested only when the meaning is certain,** as spec 0044 Q23: `BSc` is B.Sc., and `100L` is 100 Level. A status, `Harmattan`, or a bare `1` for a level is the person's to map, once per value;
- each has a UniVarse template with the institution's own lists as drop-downs.

**The programme importer** (`catalogue.programme.manage`, in batches (C1), up to 2,000 rows):
- **the name drops the award in front of it** only when that matches the row's own qualification: `B.Sc. (Software Engineering)` becomes Software Engineering;
- **the owner** comes from the department column, or from a second column when the first is empty (the pilot's LL.B.);
- **durations** are read as `4`, `4 years`, `18 months` or `3 semesters`. A bare number means years;
- **entry modes** are split on `,`, `;` and `/`;
- **a match** is by code, and otherwise by qualification, name and study mode;
- an imported programme may start in any status. One that fails Q10's conditions for `ACTIVE` is that row's error.

**The course importer** (`catalogue.course.manage`, in batches, up to 20,000 rows):
- **one sheet at a time,** with "Import another sheet from this file" at the end, since each office's sheet has its own columns;
- `3 units` is read as 3;
- **struck-through rows:** if a sheet has any, the person says whether they're retired courses, and the commit waits for the answer. The preview marks each one;
- **a code listed twice in a sheet** is one course if the rows agree, and an error on each if they don't.

**The screens** (through `/impeccable --target apps/web`; the owner chose "the desk first" on 2026-12-09, as Staff did):
- **Programmes:** the desk, then the list with search and filters. The desk's cards show only what the person may act on, each with up to three rows and a link to the filtered list: accreditation ending within 180 days (or ended), and active programmes with none recorded, only where the qualification has a regulator. D2 adds equivalences waiting for the person's decision;
- **a programme's page:** its facts, a ladder of its levels with each entry route arriving at its level, options or combinations, its ND → HND links drawn apart from the ladder, accreditation, coordinator and history;
- **Courses:** the list and a course's page, with its equivalences;
- **Equivalences:** waiting for a decision, approved, ended, each shown with who proposed it and who decided;
- **Academic settings:** the institution's lists;
- **the unit page** gains its programmes and courses;
- "Import programmes" and "Import courses".

## ADR-041 (accepted): programmes and courses are Core's

- **Context:** [01 §5.1](../01-product-brief.md) and [02 §6](../02-architecture.md) put programmes and courses in Academics. [ADR-020](../19-decision-log.md) says each product works on its own, and a product that's off answers 404. Admissions, Bursary, Teaching & Learning and Assessment all need a programme or a course.
- **Decision:** the `catalogue` module is Core's. It holds qualifications, programmes, options, accreditation, courses and equivalences. `curriculum` stays in Academics and holds curriculum versions, their rules and approvals, reading the catalogue through its exported service.
- **Consequences:** any product can rely on a programme existing. Core grows by one module, which is configuration with light traffic. An institution without Academics can still record its courses.
- **Alternatives:**
  - keep both in Academics and require it for Admissions and Bursary: that ends the products' independence;
  - copy programmes into each product: several versions of one fact.

## Threats

**A new row, T47:**

| # | Threat | Vector | Controls |
| --- | --- | --- | --- |
| T47 | **A programme appears approved when it isn't** | A default read as accreditation; an expired accreditation still shown as current; a record quietly edited; a college's degree switched on before its approvals | No default says accredited; the status is worked out from dated records for today; records are never edited, only voided once with a reason; step-up and audit on each; turning on a qualification needs a reason; active programmes with nothing current are listed |

**And three of spec 0040's:**
- **T41, authority widening:** a change of owner needs both units, step-up and a reason. Participating gives no authority. A programme grant covers only its programme. Level offices wait for their own scope.
- **T42, a bulk import as the attack:** spec 0043's controls. The importers create no accounts and change no existing record.
- **T45, an identifier losing its meaning:** programme and course codes are never reused. Equivalences are explicit, decided by two people, and never chained.

**Personal data:** none beyond who made each change. The coordinator is a staff appointment, under spec 0044's rules.

## The API (`@Product('core')`)

| Route | Permission | Notes |
| --- | --- | --- |
| `GET /programmes`, `GET /programmes/:id`, `GET /programmes/:id/history` | `catalogue.programme.view` | Held anywhere (Q24). `?asAt=` on one programme. `?attention=` (D1) lists only programmes needing attention whose accreditation the caller may see |
| `GET /catalogue/desk` (D1) | `catalogue.programme.view` | What waits on the caller, as counts in their scope; null where they can't act. D2 adds `equivalencesToDecide` to the same response (E1) |
| `POST /programmes`, `PATCH /programmes/:id` | `catalogue.programme.manage` | On the owner; `If-Match`; an effective date |
| `POST /programmes/:id/owner`, `/status`, `/code` | `catalogue.programme.manage` | Step-up for the owner, the status and a locked code |
| `PUT /programmes/:id/participants`, `/entry-routes`, `/options`, `/progressions` | `catalogue.programme.manage` | `If-Match` |
| `GET /accreditation`, `GET /programmes/:id/accreditation` | `catalogue.accreditation.view` | Scoped; the institution's own records need an institution grant |
| `POST /accreditation`, `POST /accreditation/:id/void` | `catalogue.accreditation.manage` | |
| `GET /courses`, `GET /courses/:id`, `GET /courses/:id/history` | `catalogue.course.view` | Held anywhere; cursor-paged |
| `POST /courses`, `PATCH /courses/:id`, `POST /courses/:id/retire`, `/reactivate` | `catalogue.course.manage` | On the owner; a new owner needs both units |
| `GET /equivalences`, `GET /equivalences/:id` | `catalogue.course.view` | Approved ones to all; proposals in scope. `?show=TO_DECIDE` (E1): someone else's open proposal, to those who approve |
| `POST /equivalences`, `POST /equivalences/:id/withdraw`, `POST /equivalences/:id/propose-end` | `catalogue.equivalence.propose` | Only the proposer withdraws |
| `POST /equivalences/:id/approve`, `/reject` | `catalogue.equivalence.approve` | Never one's own; also decides a proposed end |
| `GET /catalogue/settings` | `catalogue.programme.view` | The lists |
| `PUT /catalogue/settings/:list/:key` | `catalogue.settings.manage` | One entry at a time; `If-Match: "v0"` adds one (A1) |
| `GET /appointments?programmeId=`, `POST /appointments` with `programmeId` | As spec 0044 | Checked on the programme and on the staff member |

A write that creates a programme, a record or a proposal takes an `Idempotency-Key`; the others take `If-Match` (A2). Every write is audited in its own transaction. Out of scope is 404.

## The data (tenant, forced RLS)

- **The lists:** `qualification` and `qualification_level`; `entry_mode`; `course_level`; `course_tag`; `teaching_subject`.
- **`programme`,** with `programme_code` (every code used), `programme_participant`, `programme_entry_route`, `programme_option` (with the two subjects of a combination), `programme_progression` and `programme_change` (append-only).
- **`accreditation_record`:** immutable, except for one voiding.
- **`course`** (with `code_locked_at`), `course_tag_link`, `course_contact_hours` (`numeric(5,1)`) and `course_change` (append-only). It needs no table of used codes: a locked code never changes, and the course is never deleted.
- **`course_equivalence`** with its sides, programme limits and decisions. A trigger holds Q20.
- **On existing tables:**
  - `appointment.programme_id` (nullable);
  - `office.on_programme` (default false);
  - `import_row.struck` (the struck-through columns, default none);
  - `PROGRAMME_COORDINATOR` and the new permissions, for institutions already live.

**Safe to roll back (expand only).** No existing enum gains a value: an earlier release can't read one it doesn't know, which would break its Offices page. A programme office is therefore stored as a unit office with `on_programme` set and no unit types. An earlier release shows it and refuses to appoint anyone to it, and its policy counts programme grants for nothing.

Every table joins `rls:check`, the isolation sweep, the export catalogue and the purge.

## Acceptance criteria

**PR A, programmes and the scope:**

1. **The lists:** institutions of all three types, live and new, have their qualifications, entry modes, levels and tags. A second run adds nothing, and edits are kept. A college with its degrees turned on holds NCE and degree programmes side by side.
2. **Programme rules:** each refusal in Q3 and Q5 to Q10 is tested, including Direct Entry on an HND, a duration with too few labels, an administrative owner, a reused code, and every status move not listed.
3. **History:** a programme whose owner changed reads correctly as at before and after. The app's role can't update or delete a change.
4. **Options and links:** an NCE programme takes only combinations, and others only options. Only ND → HND links.
5. **Accreditation:** a record past its end date reads "Expired" on that day in `Africa/Lagos`. None reads "None recorded". A record can't be edited, or voided twice.
6. **The scope (Q22), both ways:**
   - a coordinator reads their own programme's accreditation records, and gets 404 for another's in the same department;
   - an HOD and a Dean reach the programmes under them and no others;
   - a participating unit's HOD gets 404;
   - **a programme grant opens no unit, staff member or course,** and adds nothing to the staff and structure lists.
7. **The coordinator (Q26):** appointed, covered, ended "now", and ended by closing the programme, each with its grants. The role is refused at any other scope and as a direct grant.
8. **Units (Q27):** archiving an owner is refused with the counts, and allowed once everything is closed, retired or moved.
9. **Rollback:** against the migrated database, the release before S4 (its own images, run locally) lists offices and appointments, refuses to appoint to the programme office, and gives a coordinator nothing.

**PR B, courses and equivalences:**

10. **Codes:** `csc-101`, `CSC101` and `CSC  101` are one course. A retired course's code can't be reused. An unlocked code can be corrected, and a locked one can't.
11. **Reading (Q24):** an HOD finds another faculty's course, can't change it, and sees its history without names or reasons.
12. **Equivalences:** each shape is accepted, and several to several refused. A proposer can't approve their own, through the API or the database. An approved one can't be edited. The rule for "counts as" needs every course on a side, respects one way, the session and the programme limits, and never chains.

**PR A and PR B each** also have a cross-tenant test for every new table, and every new route in the sweep with its permission.

**PR C, the importers:**

13. **Met locally on 2026-12-17** (counts only): 19 programmes, 17 active, 1 planned, 1 closed; the LL.B. owned by its faculty. **The pilot's programmes** import as the answer key says (locally, not in CI): 19 programmes, 17 of them active, with the LL.B. owned by its faculty.
14. **Met locally on 2026-12-17** (counts only): 228 courses, 3 retired. **The pilot's catalogue** imports as the answer key says (locally): 228 courses, 3 of them retired. The course with different units in two sheets, and those with different titles, are warned about and unchanged.
15. A second import of either adds nothing. A worker stopped between batches resumes without writing a course twice.
16. **Speed:** 20,000 course rows are read and checked in under 3 minutes on the CI runner.

**PR D, the screens, in two PRs (the owner, 2026-12-09):**

17. **PR D1, programmes.** E2E on desktop and phone, with axe:
    - a programme set up, given its routes and made active;
    - the programme template filled in and imported;
    - a coordinator appointed, who then sees their programme's accreditation;
    - the desk shows accreditation ending and none recorded to the Registry, and nothing to a lecturer, who reads the programmes and can change nothing.
18. **PR D2, courses and equivalences.** E2E on desktop and phone, with axe:
    - the course template filled in and imported;
    - an equivalence proposed by an HOD and approved by the Registrar;
    - a lecturer reads the catalogue and can change nothing;
    - **one journey across both PRs:** programmes imported, then the courses, then an equivalence between two of those courses decided, and the unit page shows the department's programmes and courses.

**After the release:**

19. **Released, deployed and checked on the stack by the owner:** in `demo-uni`, import a few programmes and courses, record an accreditation, and appoint a coordinator.

## The PRs and the size

- **PR A:** the lists, programmes, accreditation, the scope and the coordinator (1 to 9).
- **PR B:** courses and equivalences (10 to 12).
- **PR C:** the importers (13 to 16).
- **PR D1:** programmes, accreditation, the coordinator, Academic settings, the programme import and the desk (17).
- **PR D2:** courses, equivalences, the unit page, the course import, and equivalences on the desk (18). It's built on D1 once merged.

**L, about 4 weeks,** as P2-S3. S3's first PR carried the whole model; here it's split in two, so each is easier to review.

## The owner's steps

- ~~Approve or change Q1 to Q28, ADR-041 and T47.~~ Approved 2026-12-08. **The ones that change something already written down, or are hardest to undo later:** Q2 (Core, not Academics), Q7 (a faculty may own a programme), Q15 (a course code belongs to one course for ever), Q16 (core and elective aren't tags), Q20 and Q25 (who decides an equivalence), Q24 (reading isn't limited by scope) and Q26 (the level offices wait).
- **Check with the pilot institution, when you can:**
  - whether it has ever reused a course code for a different course (Q15);
  - its postgraduate course levels (Q4);
  - who decides course equivalences there (Q20).

  Nothing in PR A waits for these.

## Affected docs

Updated by the PR that builds each part:
- [00](../00-glossary.md): the new terms;
- [01 §5.1](../01-product-brief.md) and [02 §6](../02-architecture.md): ADR-041;
- [03 §3 and §4](../03-domain-model.md): the entities, and the tags;
- [04 §6 and §16](../04-business-rules.md): durations, tags and equivalences;
- [05 §3 and §4](../05-modules-and-features.md), [07](../07-data-and-database.md), [12](../12-testing-strategy.md);
- [08](../08-security.md): T47, the scope and the permissions;
- [18](../18-roadmap.md); [19](../19-decision-log.md): ADR-041, and ADR-028's update.

## Decisions made while building

**PR A (approved by the owner on 2026-12-08):**

| # | Decision | Why |
| --- | --- | --- |
| A1 | The lists are saved one entry at a time, as the staff catalogues are. | Two people editing different entries don't undo each other. |
| A2 | Only creating takes an `Idempotency-Key`. Every other write takes `If-Match`, and voiding a record works once. | Repeating one of those already changes nothing. Spec 0042 and spec 0044 do the same. |
| A3 | A programme uses its qualification's levels by position: a label can be renamed, and one in use can't be removed. | "100 Level" renamed to "Year 1" is still the first year. |
| A4 | A programme's qualification and study mode can be corrected only until it has first been active, and only if what it holds still fits. | A mistake at setup is fixed; an award people are studying for isn't changed under them (Q5). |
| A5 | A closed programme changes only by being planned again. Its unit may have been archived since: it's planned again all the same, and becomes active only once an active unit owns it. | It's a record of what was, and its owner can't change while it's closed. |
| A6 | One history row per change, listing the kinds of change in it. | One save is one change, with one date and one reason. |
| A7 | One entry mode may appear at two levels of a programme. A route is never longer than the normal duration. | Transfers enter at 200 and at 300 Level. |
| A8 | An option left out of the saved list is archived. A combination's subjects never change; another pair is another combination. | Q12: options are never deleted. |
| A9 | A reading of its own, "Not yet in force", for a record whose validity hasn't started. A denial or a withdrawal has no end date. | It would otherwise read as accredited early, or as nothing recorded (T47). |
| A10 | A PGDE gives "700 Level" too `[VERIFY]`. | It's a postgraduate diploma, and Q4 named only the PGD. |
| A11 | A regulator can't be taken off a qualification while a record names it. | The record would name a regulator the award doesn't have. |
| A12 | Limits `[VERIFY]`: 2,000 programmes, 30 semesters, 12 levels. The list is paged, and leaves closed programmes out unless asked. | Guards against a runaway catalogue. |
| A13 | Closing a programme ends its appointments the day before it takes effect, and cancels those not yet started. | As a separation does (spec 0044 Q5). |
| A14 | Appointments to one office in one place are made one at a time: on a programme, **and now in a unit and at the institution**. Giving someone an office, a role or a seat, or extending their term, waits for a change of their status, and the other way round. | Two made at once can't both get the office. P2-S3 had this fault for units and the institution: tests gave one headship to two people, and left a separated person their office. Fixed here at the owner's request. |
| A15 | A programme without a coordinator isn't on the vacancies list. Its own page will say so (PR D). | Many programmes have none, and they would crowd out the vacant headships. |
| A16 | All nine permissions arrive now, though the course and equivalence routes come in PR B. | The roles change once, in one migration. |

**PR B (approved by the owner on 2026-12-08):**

| # | Decision | Why |
| --- | --- | --- |
| B1 | A course code is 2 to 6 letters, 2 to 4 digits, and a last letter if there is one `[VERIFY]`. The database holds only its form, so the lengths can change without a migration. | Q15 gave the shape and no lengths. Real files will test them. |
| B2 | **An approved equivalence locks the codes of the courses it names.** Ending it unlocks nothing. | Q15: a code locks when a later record uses the course, and this is the first such record. |
| B3 | Contact hours are above 0, one figure for each component. What a course doesn't have is left out. | A zero and "not stated" would look different and mean the same. |
| B4 | A retired course changes only by being brought back, which may name a new owner. | As a closed programme (A5). Its unit may have been archived since. |
| B5 | **An equivalence is judged for the session being asked about, not the one the course was passed in.** An old pass counts once the equivalence applies, and stops counting for sessions from its end. | Q19's reason for both directions is the student who passed the old course. What a student has already been credited with must be kept on their own record when results arrive, so an end never takes it back. |
| B6 | The same equivalence can't be proposed while one waits or is approved for the same session and programme. One way, then the other way, are two different ones. | Two live decisions about the same thing could end at different times. |
| B7 | An equivalence may be ended from the very session it applies from. | One approved by mistake then never applied, and the record of it stays. |
| B8 | Rejecting needs step-up too, and the same permission as approving. | It's the same decision, with the other answer. |
| B9 | The academic body is written in, not picked from the governance bodies. | The decision may be older than UniVarse, or by a body that no longer exists. S5's approval chain can link them. |
| B10 | Limits `[VERIFY]`: 30,000 courses, 10 courses on a side, 200 programmes, and a usual semester from 1 to 3. Lists leave retired courses out unless asked. | As A12. |

**PR C (approved by the owner on 2026-12-09):**

| # | Decision | Why |
| --- | --- | --- |
| C1 | **Programmes commit in batches too, not all at once as Q28 said.** | 2,000 programmes, each with its code, routes, history and audit, don't fit in one transaction's 10 seconds. Each programme is still written whole, and a stopped import resumes. |
| C2 | **Where an entry mode enters, when the file doesn't say** `[VERIFY]`: Direct Entry and Transfer at the second level, the others at the first. A Direct Entry duration column says it instead: three years left of four is the second level. | Few files give the level. The preview warns about each level above the first that it assumed, and the programme's page changes it. |
| C3 | **A row that matches a closed programme counts as already there,** and adds nothing. | Otherwise a second import of a file with a closed programme would add it again. |
| C4 | **Courses also take a Status column,** beside the line through a row. | The pilot's workbook marks one retired course only in its Remarks. Its answer key says three are struck through, and the file strikes two. |
| C5 | A struck-through row is one whose code or title is struck. A row for a course already there asks nothing. | A line through one other cell is usually a correction. |
| C6 | Contact hours aren't imported. | No pilot file has them, and Q17's seven kinds would add fourteen columns. They're added on the course's page. |
| C7 | The template's drop-downs take typed text where more than the list is allowed: entry modes, tags, and the staff template's titles and offices. | Excel refused `UTME, Direct Entry`, and refused in the staff template what its own hints asked for. |
| C8 | **A file is deleted once every import of it is past its 30 days,** not with the first. | Q28 imports a workbook's sheets one at a time, so one file serves several imports. |
| C9 | The web pages for these two importers are PR D's. Until then the Imports pages leave them out. | They would be shown with the words for units. |
| C10 | **Imports have a limit of their own: 30 an hour for each person** ([06 §7](../06-api-guidelines.md)). Exports keep 10. | Starting an import counts once, and committing it once, so the pilot's five sheets used all of the shared 10: a sixth sheet or a second try waited an hour. |

**PR D1 (approved by the owner on 2026-12-10, merged as #234):**

| # | Decision | Why |
| --- | --- | --- |
| D1 | **The desk's "Accreditation ending" counts accreditation ending within 180 days `[VERIFY]` or already ended,** for active and phasing-out programmes. "Active, none recorded" counts active programmes only. | The owner asked for gaps only where accreditation is applicable or expected: a planned programme isn't expected to have one yet, and one phasing out still teaches students. |
| D2 | **`GET /catalogue/desk` answers counts, null to those who can't record accreditation,** and the desk isn't shown to them. It counts what the person may see, as its rows and the list's `?attention=` filter do, so a card's count and its list agree. D2 adds the equivalence counts to the same answer. | The owner asked for one contract, extended by D2. A count is only useful to someone who can act on it. |
| D3 | **`/auth/me` gains `programmePermissions`:** the permissions held through PROGRAMME-scoped grants. | A coordinator holds no unit grant, so the nav would hide Programmes from them (Q22). |
| D4 | A chip names a regulator by its abbreviation (NUC); the programme's page gives its full name. | A list row has room for one short word. |
| D5 | The list's search and filters go in the address, so a filtered list can be kept and the desk's links land on it. The form still posts, as every form does, and its script writes the address. | Programme names and codes aren't personal data, unlike Staff's names. A form that posts never leaks a field into an address if its script hasn't loaded (`forms.spec.ts`). |
| D6 | **Adding a programme doesn't guess its normal duration.** The hint says which levels the typed duration takes, two semesters a level. | demo-uni's B.Sc. has six level labels (for MBBS and five-year degrees): a guess from them said 12 semesters for a four-year degree. |
| D7 | **The catalogue importers share one column bridge and one panel for values to match** (`FieldBridge`, `HeldValues`). Staff keeps its own. | Courses use the same two in D2. The staff bridge takes names in two ways, which no other importer does. |
| D8 | The worklist styles and the task helpers moved out of Staff to be shared (`worklist.css`, `task.tsx`). | Programmes use the same rows, chips and task frames. Staff's pages are unchanged: its E2E passes. |
| D9 | The coordinator card shows to those who may see staff, as the appointment routes ask. Appointing is for those who manage appointments. | Q26: a coordinator is an appointment, made where appointments are made. |
| D10 | An ND programme's links to HND programmes are drawn apart from its ladder, as "Beyond this programme". "Leads to an HND" is offered only on an ND programme. | The owner asked for ND → HND to stay a link between programmes, never a level (Q13). |
| D11 | The Academic settings link shows only to those who can change the lists. Anyone who reads programmes can still open the page and read them. | One more button helps only those who edit. |

**PR D2 (approved by the owner on 2026-12-13):**

| # | Decision | Why |
| --- | --- | --- |
| E1 | **What waits for a decision is someone else's open proposal, of an equivalence or of its end, shown to those who approve:** `GET /equivalences?show=TO_DECIDE`, and the desk's `equivalencesToDecide`, counted by the same filter. Null to anyone who can't approve. | The owner asked D2 to extend D1's desk answer, not to add another (D2). Nobody approves their own (Q20), so it's never on their list. |
| E2 | The equivalence card is on the Programmes desk with the accreditation cards, and alone above the Courses list. | One desk; the Registrar who decides equivalences usually works from Courses. |
| E3 | **Courses is in the menu; Equivalences isn't.** It's reached from the Courses page's head, the desk and each course's page. The Imports item also shows to those who manage programmes or courses. | The menu stays short; every way to an equivalence starts from a course or from what waits. |
| E4 | The course list's search and filters go in the address, as the programme list's (D5). | A course's code and title aren't personal data. |
| E5 | **The course form states every contact hour in one period,** a week or a semester. A course whose hours mix the two keeps them: the form leaves them out rather than state them again. | Q17: hours are never converted. Re-stating mixed hours in one period would change what they mean. |
| E6 | Sessions are offered as a list around today's, today's taken to begin in September `[VERIFY]`; only a default. | Q21: sessions are text until S6 creates them. A list avoids a mistyped year. |
| E7 | **Each person sees only the lists that can hold something for them:** approvers start at "Yours to decide", proposers at "Waiting", everyone else at "Approved". | A lecturer's "Waiting" would always be empty (Q24). |
| E8 | The course search on a proposal finds active and retired courses. | A renumbered course's old code is usually retired, and an equivalence may name it (Q18). |
| E9 | An equivalence is written in words, "A and B count for one another" or "A counts for B", never arrows. | The glossary's words, and a screen reader reads them as they are. |
| E10 | "Import another sheet from this file" opens the workbook's next sheet with rows after this import's. Only the course importer offers it. | Q28: one sheet at a time, each office's with its own columns. |
| E11 | The unit page lists up to 8 of its programmes and courses (its own and those of the units under it), each list linking to its page filtered to the unit. Closed programmes and retired courses are left out, as their lists leave them out. | The owner's Q2: the unit page gains its programmes and courses; the lists are where all of them live. |
| E12 | **The struck-through question isn't in the E2E.** A CSV can't strike text through, and the E2E has no .xlsx writer; the API's import tests cover `struckRetired`. | Adding an .xlsx writer to the web app's tests for one step isn't worth its weight. |

## What PR C built

- **The plans** (`packages/domain/src/imports/`): `programme-plan.ts` and `course-plan.ts`, pure functions. They share `catalogue-plan.ts` (owners, entries, rows listed twice) and, with the staff plan, `plan-support.ts` (cells, value maps, suggestions, units).
- **The importers** (`apps/api/src/modules/catalogue/`): `programmes.importer.ts` and `courses.importer.ts`. They write through `ProgrammesService.createWithin` and `CoursesService.createWithin`. A starting status, and a programme's first routes, come only from an import: no request can give them.
- **The engine:** `import_row.struck`; a commit held by `import.struck_unanswered`; an import's `fileId`, for its next sheet.
- **Checked:**
  - **13:** the pilot's programmes, locally: 19, of them 17 active, with the LL.B. owned by its faculty;
  - **14:** its catalogue, locally, sheet by sheet: 228 courses, 3 of them retired. The course with other units and the four with other titles are warned about and unchanged;
  - **15:** a second import of each adds nothing, and a worker stopped between batches resumes without writing a course twice;
  - **16:** `catalogue-import.speed.int.spec.ts` holds 20,000 rows to 3 minutes.

## Out of scope

- **Curricula,** prerequisites, elective groups, SIWES and Teaching Practice requirements, the approval chain (S5).
- **Sessions and calendars** (S6); **a college's degree approvals as a workflow** (Q3 records a reason only).
- **Admission requirements, cut-offs, quotas and JAMB's programme codes** (Phase 3).
- **Level Coordinator and Course Adviser** (Phase 4, with `COHORT`).
- **Full accreditation management:** documents, visits, deficiencies, corrective actions.
- **Importing options, combinations, equivalences and accreditation,** and changing existing records by import.
- **Whether an award is classified, and which courses count towards the GPA** ([04](../04-business-rules.md)), with results and graduation.
