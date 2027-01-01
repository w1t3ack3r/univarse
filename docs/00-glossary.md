# 00 — Glossary

Shared vocabulary for code, UI and docs. **Use these exact terms in code identifiers** (in their English form, e.g. `carryover`, `matricNumber`, `senateList`).

## Nigerian higher-education terms

| Term | Meaning | Code identifier |
|------|---------|-----------------|
| **NUC** | National Universities Commission. Regulates universities, sets minimum academic standards | — |
| **CCMAS** | Core Curriculum and Minimum Academic Standards. NUC's curriculum baseline (2023 edition onward) | — |
| **NBTE / NCCE** | Regulators for polytechnics / colleges of education (supported from Phase 2, [spec 0040](specs/0040-phase-2-institution-setup.md) Q1) | `tenantType` |
| **ND / HND / NID** | National Diploma / Higher National Diploma / National Innovation Diploma: polytechnic qualifications. ND and HND are separate programmes; HND admission is its own route, never a promotion from ND | `qualification` |
| **NCE** | Nigeria Certificate in Education: a college of education's three-year qualification, taken in a subject combination | `qualification` |
| **Dual mandate** | NCCE's 2026 framework: a college of education may run NCE and approved degree programmes side by side | — |
| **Subject combination** | An NCE student's approved teaching subjects: a first and a second, whose order counts, or one as a double major ([spec 0047](specs/0047-programmes-and-courses.md) Q12) | `ProgrammeOption` |
| **Teaching subject** | A subject an NCE combination is built from, and the unit that teaches it (spec 0047 Q12) | `TeachingSubject` |
| **SIWES** | Students Industrial Work Experience Scheme: supervised industrial training, a curriculum requirement (polytechnics above all) | `requirementType = SIWES` |
| **Teaching Practice** | Supervised classroom teaching, a college of education's curriculum requirement | `requirementType = TEACHING_PRACTICE` |
| **Rector / Provost** | Chief executive of a polytechnic / college of education (a university's is the Vice-Chancellor) | office |
| **Academic Board** | A polytechnic's or college of education's principal academic body, corresponding broadly to a university's Senate | `GovernanceBody` |
| **JAMB** | Joint Admissions and Matriculation Board. Runs UTME and controls admissions via CAPS | — |
| **UTME** | Unified Tertiary Matriculation Examination. JAMB entrance exam, scored out of 400 | `utmeScore` |
| **DE** | Direct Entry. Admission into 200 level using A-level/ND/NCE etc. | `entryMode = DIRECT_ENTRY` |
| **Post-UTME** | The institution's own screening (test and/or document screening) after UTME | `screening` |
| **CAPS** | JAMB Central Admissions Processing System. Institutions recommend candidates and candidates accept offers there | — |
| **O'level** | Secondary-school certificate results (WAEC SSCE, NECO SSCE, NABTEB). Admission typically needs 5 credits incl. English & Maths, in ≤2 sittings | `olevelResult` |
| **Catchment / ELDS** | Admission quota categories: catchment area states; Educationally Less Developed States | `admissionQuota` |
| **Matric number** | Permanent student identifier issued by the institution | `matricNumber` |
| **Matriculation** | Formal admission ceremony/status. Student record becomes fully active | — |
| **Session** | Academic year, e.g. `2025/2026`: its days and its lifecycle (draft, scheduled, active, completed, archived). One is active at a time; its name never changes once scheduled ([spec 0049](specs/0049-calendar-and-rollover.md)) | `AcademicSession` |
| **Semester** | A numbered part of a session (1 to 3): First and Second, the institution naming them (Harmattan and Rain). One is active at a time, in the active session | `AcademicPeriod` (`semester`) |
| **Special period** | A part of a session that isn't a semester (SIWES, industrial attachment, Teaching Practice, summer): it may run beside a semester, and has no active state | `AcademicPeriod` |
| **Window** | When something may happen in a session (course registration, fee payment, score entry), opening and closing at instants, judged on the server's clock in Lagos time | `CalendarWindow` |
| **Level** | Year of study expressed as 100, 200 … 600 | `level` |
| **Credit unit (CU)** | Course weight used in GPA calculation | `creditUnits` |
| **GP** | Grade point, e.g. A = 5 | `gradePoint` |
| **GPA / CGPA** | Semester / cumulative grade point average on a 5.0 scale | `gpa`, `cgpa` |
| **TCU / TCP / TGP** | Total credit units / total credit points / total grade points (TCP = Σ CU × GP) | `tcu`, `tcp` |
| **Carryover** | A failed compulsory course that must be re-registered in a later session | `attemptType = CARRYOVER` |
| **Spillover** | A student who has exceeded the normal programme duration but is still within the maximum | `isSpillover` |
| **Probation** | Academic warning status when CGPA falls below threshold | `academicStanding = PROBATION` |
| **Withdrawal (academic)** | Required to leave the programme for poor performance | `studentStatus = WITHDRAWN` |
| **Rustication** | Disciplinary suspension for a fixed period | `studentStatus = RUSTICATED` |
| **Expulsion** | Permanent disciplinary removal | `studentStatus = EXPELLED` |
| **Deferment** | Approved break in studies (a session) | `studentStatus = DEFERRED` |
| **HOD** | Head of Department | role `HOD` |
| **Dean / Provost** | Head of a Faculty / College | role `DEAN` |
| **Level adviser / Course adviser** | Lecturer who advises and approves course registration for a level/cohort | role `LEVEL_ADVISER` |
| **Exams & Records** | Registry unit that manages results, transcripts and certificates | role `EXAMS_RECORDS_OFFICER` |
| **Registrar** | Chief administrative officer, secretary to Senate | role `REGISTRAR` |
| **Bursary / Bursar** | Finance unit / its head | role `BURSARY_OFFICER`, `BURSAR` |
| **Senate** | Supreme academic body. Approves results and graduation lists | — |
| **Departmental / Faculty Board** | Committees that consider results before Senate | workflow stages |
| **Broadsheet** | Wide spreadsheet of all students × courses × scores/grades for a class, used at board meetings | `broadsheet` |
| **Mastersheet** | Consolidated result summary per student across semesters | `mastersheet` |
| **Senate list** | List of graduating students with class of degree, approved by Senate | `GraduationList` |
| **Class of degree** | First Class, Second Class Upper (2:1), Second Class Lower (2:2), Third Class, Pass | `degreeClass` |
| **Clearance** | Multi-unit sign-off (library, bursary, hostel, department…) before graduation or other events | `ClearanceCase` |
| **Transcript** | Official academic record, sent to a destination or given to the student | `Transcript` |
| **NYSC** | National Youth Service Corps. Graduates are mobilised from institution-submitted lists | `nyscList` |
| **Exam docket / exam card** | Proof of eligibility to sit exams | `examDocket` |
| **School fees / acceptance fee** | Tuition-type charges / one-time fee to accept an admission offer | `FeeItem` |
| **TSA** | Treasury Single Account. Federal institutions collect revenue through it, usually via Remita | — |
| **RRR** | Remita Retrieval Reference. The payment reference a payer uses on Remita | `gatewayReference` |
| **Indigene / non-indigene** | State-of-origin distinction. Some state institutions charge different fees | `feeCategory` |
| **NIN** | National Identification Number (NIMC) | `nin` (encrypted) |
| **NDPA / NDPC** | Nigeria Data Protection Act 2023 / the Commission that enforces it | — |

## Platform terms

| Term | Meaning |
|------|---------|
| **Tenant** | One institution on the platform, or its training sandbox. Everything tenant-owned carries `tenant_id` |
| **Training sandbox** | A practice copy of one institution: its configuration in a tenant of its own (`kind = SANDBOX`), with made-up staff. It follows its institution, and is never counted as a customer ([spec 0051](specs/0051-training-sandbox-and-import-monitor.md), ADR-044) |
| **Platform / control plane** | Cross-tenant layer: tenant registry, provisioning, billing, platform staff. Lives in the `platform` database |
| **Pool / pooled tenant** | Tenant whose data lives in a shared tenant database, isolated by RLS |
| **Silo / dedicated tenant** | Tenant with its own database (same schema). Premium/regulatory tier |
| **Shard** | A tenant database (a pool DB or a silo DB), registered in the platform DB |
| **Platform staff** | UniVarse employees (Super Admin, Support, Finance). Never share identity with tenant users |
| **Workspace** | The permission-driven staff UI at `/staff` |
| **Scope** | The org boundary a role applies to: institution, faculty, department, programme, course offering, hostel |
| **Unit type** | An institution's configured kind of organisational unit (faculty, school, college, institute, centre, department, directorate, division, unit, section), with its own name and the types it may contain | `UnitType` (`org_unit_type`), its rules `UnitTypeRule` |
| **Effective date** | The calendar day a change to the structure takes effect: today or earlier, never later ([spec 0042](specs/0042-org-tree.md) Q7) | `OrgUnitChange.effectiveFrom` |
| **As at** | The org tree as it was on a given day, read from its history | `GET /org/units?asAt=` |
| **Code lock** | Once a unit's code is on an issued identifier (a matric number), it is never corrected: a change is dated and the old code stays reserved for ever | `OrgUnit.codeLockedAt`, `OrgUnitCode` |
| **Import** | Bringing an institution's records in from a spreadsheet: read, mapped, checked, previewed, then committed ([spec 0043](specs/0043-import-framework.md)) | `ImportJob` (`import_job`) |
| **Importer** | What one kind of record needs from an import: its fields, its checks and the use case it writes through. Defined by the module that owns the records | `Importer`, `org.units` |
| **Template (import)** | UniVarse's own workbook for an importer, made for the institution: the sheet to fill in, how to fill it in, and the lists it draws from. Filled in, it's recognised on upload and needs no mapping ([spec 0043](specs/0043-import-framework.md) Q-B1, Q-B2) | `GET /importers/{key}/template` |
| **Mapping** | Which of a file's columns holds which field, with the clean-ups and value maps to apply; kept for the next file with the same headers | `ImportMapping` (`import_mapping`) |
| **Staged row** | A row as read from an import's file, with its outcome once checked; deleted 30 days after the import ends | `ImportRow` (`import_row`) |
| **Preview** | Every row's outcome (to create, already there, skipped, in error) before anything is written | `GET /imports/{id}/rows` |
| **Value map** | A file's spelling of a value mapped to the entry it means (`SL` → Senior Lecturer), or to nothing; saved with the mapping. UniVarse suggests one only where it can't be wrong ([spec 0044](specs/0044-staff.md) Q23) | `FieldMap.values`, `GET /imports/{id}/values` |
| **Name split to confirm** | A full name UniVarse can't split for sure (no comma, no part in capitals), proposed with the last word as the surname; the commit waits until the person confirms it | `ImportRow.proposal`, `POST /imports/{id}/names` |
| **Batched commit** | An import written in batches of whole records (a person, a programme, a course), one transaction each, each re-checking the person who committed; a stopped one resumes at the first batch not done ([spec 0044](specs/0044-staff.md) Q24, Q25) | `ImportJob.batches`, `ImportRow.doneAt` |
| **Institution-type profile** | The data a university, polytechnic or college of education starts with: unit types, level labels, qualification families, staff catalogues, governance bodies, approval defaults. Copied at provisioning; the institution owns its copy (ADR-039) | `InstitutionProfile` |
| **Office / appointment** | A position of authority (HOD, Dean, Director, coordinator) / a person holding it for a period. An appointment grants the office's role, scoped to its unit or programme, for its dates | `Office`, `Appointment` |
| **Category / cadre / rank** | Separate staff attributes: academic or non-academic / a career stream (lecturer, technologist, accountant) / a step in it (Senior Lecturer, Chief Lecturer, Professor). A rank is not an office | `staffCategory`, `staffCadre`, `staffRank` |
| **Governance body** | A council, Senate, Academic Board, Faculty Board or committee: a decision-making body, not a level of the org tree | `GovernanceBody` |
| **Staff profile** | A member of staff's record: names, staff number, category, cadre, rank, grade, employment type and status, their units. Its account's username is the staff number ([spec 0044](specs/0044-staff.md) Q4, Q8) | `StaffProfile` (`staff_profile`) |
| **Grade** | A salary grade or step (CONUASS, CONTISS…) the institution keeps as a catalogue; separate from rank (spec 0044 Q3) | `StaffGrade` |
| **Acting cover** | An acting appointment covering a substantive holder who is away or suspended; while it runs only the acting holder's grant counts, and it ends the day before the holder returns (spec 0044 Q12) | `Appointment.coversAppointmentId` |
| **Membership** | A staff member's seat on a governance body: chair, secretary or member, for dates, ex officio or not (spec 0044 Q17) | `GovernanceMembership` |
| **Invitation** | The email telling a staff member their account exists and how to activate it: sent by a person, step-up, at most once per account per 24 hours; creating staff sends none (spec 0044 Q9) | `POST /staff/{id}/invite` |
| **Status class** | What an employment status does: in service, away, suspended or separated. Chosen when the status is made and never changed once used (spec 0044 Q5) | `EmploymentStatus.statusClass` |
| **Account hold** | A reason an account is disabled (a suspension, a separation, an administrative hold), kept until lifted; the account comes back as it was only when the last is lifted (spec 0044 Q5) | `AccountHold` (`account_hold`) |
| **Bearing authority** | Holding a current or future appointment, direct grant or membership. An email change on such an unactivated account waits for a second person (spec 0044 Q10) | — |
| **Qualification / family** | An award the institution may offer (B.Sc., ND, NCE) / the kind of award it is, which is what a rule reads, never the institution's type ([spec 0047](specs/0047-programmes-and-courses.md) Q3) | `Qualification`, `QualificationFamily` |
| **Programme** | One award, in one discipline, studied one way. A part-time version is its own programme, and so are the ND and the HND in one discipline (spec 0047 Q5) | `Programme` |
| **Owner / participant** | The academic or research unit a programme belongs to, whose head has authority over it / a unit that helps teach it, with no authority over it (spec 0047 Q7) | `Programme.ownerId`, `ProgrammeParticipant` |
| **Entry mode / entry route** | A way into a programme (UTME, Direct Entry, HND Admission) / that mode on one programme, with the level it enters at and the duration from there (spec 0047 Q4, Q9) | `EntryMode`, `ProgrammeEntryRoute` |
| **Phasing out** | A programme that admits no one while its students finish; closed afterwards, and kept (spec 0047 Q10) | `ProgrammeStatus` |
| **Accreditation record / standing** | What a regulator decided, as the institution entered it: never edited, voided once if it was a mistake / where the records leave a programme on a day, worked out and never stored (spec 0047 Q14, T47) | `AccreditationRecord`, `standingOn` |
| **Programme Coordinator** | The first office held on a programme. Its role covers that programme only (spec 0047 Q22, Q26) | `PROGRAMME_COORDINATOR` |
| **Curriculum version** | A programme's curriculum for an admission cohort and the ones after it, until a newer one: immutable once published; a change is a new version | `CurriculumVersion` |
| **Curriculum entry** | A course in a curriculum, at a level and a period, as compulsory, required (set for every programme: General Studies) or elective | `CurriculumEntry` |
| **Elective group** | A level and period's electives, with how many courses or units to choose | `CurriculumGroup` |
| **Approval chain** | An institution's stages that a curriculum goes through, in order, each held by an office or a governance body and each on or off ([spec 0048](specs/0048-curricula.md) Q16) | `ApprovalChain`, `ApprovalStage` |
| **Stage** | One step of an approval chain: decided by the office's holder nearest the programme, or recorded by a body's chair or secretary (Q17) | `ApprovalStage` |
| **Submission** | One pass of a curriculum version through the chain, with the stages as they were when it was submitted; a returned version's next submission starts at the first stage | `CurriculumSubmission` |
| **Course** | One body of learning with one code for ever (`CSC 101`), whoever uses it. Retired, never deleted ([spec 0047](specs/0047-programmes-and-courses.md) Q15) | `Course` |
| **Course tag** | What kind of course it is (General Studies, Practical, SIWES). Never core or elective, which is the curriculum's to say (spec 0047 Q16) | `CourseTag` |
| **Equivalence** | An approved decision that courses count for one another (one to one, one to several, several to one), both ways unless it says one way, from a session; never inferred from names or from two others (spec 0047 Q19) | `CourseEquivalence` |
| **Window override** | A calendar window's dates for one unit (a faculty or school, a department) or one programme, with a reason. The most specific one wins | `CalendarWindowOverride` |
| **Which window applies** | For a programme: its own override, otherwise the nearest unit's above its owner, otherwise the window itself; always said with what decided | `whichWindowApplies` |
| **Rollover** | The guided move from one session to the next: a dry run, then an idempotent, audited execution | `RolloverRun` |
| **Step-up** | Re-authentication (password + MFA) needed before a sensitive action |
| **Outbox** | Table where domain events are written in the same transaction as the change, then published asynchronously |

## Product, teaching and assessment terms

| Term | Meaning | Code identifier |
|------|---------|-----------------|
| **CA** | Continuous assessment: tests, assignments and other in-semester work that make up part of a course's total score (the rest is the exam) | `assessmentScheme` CA components |
| **CBT** | Computer-based testing. In scope for **CA tests only**. CBT for examinations is deferred | `assessment` module |
| **CA test** | A timed, auto- or manually-marked continuous-assessment test taken on UniVarse | `CaTest`, `TestAttempt` |
| **Question bank** | A course's versioned pool of questions from which CA test papers are drawn | `QuestionBank`, `Question` |
| **Paper** | The concrete, seeded set of questions one candidate receives for one attempt | `GeneratedPaper` |
| **Integrity event** | A logged signal during an attempt (device/IP change, focus loss, paste, timing anomaly). For human review, never an automatic penalty | `IntegrityEvent` |
| **Course space** | The Teaching & Learning area for one course offering: materials, announcements, assignments, live sessions | `CourseSpace` |
| **Live session** | A lecture's real-time engagement session: attendance check-in, polls, Q&A | `LiveSession` |
| **Product** | One independently enabled part of the UniVarse suite (Core, Admissions, Bursary, Academics, Teaching & Learning, Assessment, Student Affairs, Helpdesk & Comms, Reporting) | `@Product('…')` |
| **Entitlement** | A product being enabled for a tenant within its plan | `tenant_product` |
| **Runtime role** | A process type started with `PRODUCTS=…` (api, api-learning, realtime, worker) | `PRODUCTS` env |
| **Campus embassy** | Future: a UniVarse institution hosting classes or tests for students of another UniVarse institution, under a federation agreement (ADR-021) | — (deferred) |
