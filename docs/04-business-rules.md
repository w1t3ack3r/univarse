# 04 — Business Rules (Nigerian Academic Regulations)

These rules drive the domain engines in `packages/domain`. **Practice varies by institution and changes over time.** Every rule below is a `[CONFIG]` tenant setting with the listed default unless it says otherwise. Before a tenant goes live, its Senate-approved *Students' Handbook / Academic Regulations* MUST be mapped onto these settings and recorded as **golden test fixtures** ([12](12-testing-strategy.md) §4).

> `[VERIFY]` Defaults reflect common NUC-aligned practice. Confirm them against the pilot institution's regulations and the current NUC CCMAS guidance.

---

## 1. Grading

### 1.1 Default grading scheme (5-point)

| Score | Grade | Grade point | Pass? |
|-------|-------|-------------|-------|
| 70–100 | A | 5 | ✔ |
| 60–69 | B | 4 | ✔ |
| 50–59 | C | 3 | ✔ |
| 45–49 | D | 2 | ✔ |
| 40–44 | E | 1 | ✔ `[CONFIG]` |
| 0–39 | F | 0 | ✘ |

- Some institutions have **removed the E grade** (pass mark 45). Model this as a *different grading scheme*, never as an edit to the existing one.
- **Grading schemes are pinned by cohort.** A student keeps the scheme that was in force at their admission (`Student.gradingSchemeId`) unless the tenant explicitly migrates the cohort. Migrating a cohort is an audited platform operation.
- A scheme becomes **immutable** once any `CourseResult` references it.

### 1.2 Score composition
- `total = Σ continuous-assessment components + exam score`. Each component is capped at its maximum, and the maximums sum to 100 (`AssessmentScheme`). Default: CA 30, Exam 70.
- **Rounding of totals** `[CONFIG results.scoreRounding]`: default **round half up to an integer** before grading (69.5 → 70 → A). Alternatives: truncate, or no rounding (grade on the decimal).
- Entries are stored as `numeric(5,2)`. Never use floats.

### 1.3 Remark codes `[CONFIG]`

| Code | Meaning | Default grade treatment |
|------|---------|------------------------|
| `ABS` | Absent from exam without approval | Treated as **F (0 GP)**, counts in GPA |
| `INC` | Incomplete (approved absence / deferred exam) | **Excluded** from GPA until resolved; shows as pending |
| `SICK` | Approved medical absence | Excluded; deferred exam |
| `MAL` | Exam malpractice under investigation | Result withheld (excluded) until the case is decided |
| `NR` | Result not received | Excluded; flagged on broadsheet |

Outstanding `INC/SICK/MAL/NR` codes MUST be resolved before a student can be on a graduation list.

## 2. GPA and CGPA

### 2.1 Formulas
- **Credit points** for a course: `CP = CU × GP`.
- **GPA** (semester) = `Σ CP / Σ CU` over courses counted in that semester (including failed courses).
- **CGPA** = `Σ CP / Σ CU` over **all counted attempts** up to and including the semester.
- **Carryover treatment** `[CONFIG results.repeatPolicy]`: default **`ALL_ATTEMPTS_COUNT`**. The original F stays and the new attempt is added. Alternatives: `BEST_ATTEMPT`, `LATEST_ATTEMPT`.
- **Precision:** compute with exact decimals (`decimal.js`), and store `tcu`, `tcp` as integers and `gpa`, `cgpa` as `numeric(4,2)`.
- **Display/classification rounding** `[CONFIG results.gpaRounding]`: default **round half up to 2 dp**. Some institutions truncate (3.499 → 3.49). This matters at class boundaries, so it MUST be confirmed.
- Courses flagged `excludeFromGpa` (e.g. some GST/pass-fail courses `[CONFIG]`) count toward units earned but not GPA.

### 2.2 Worked example (fixture `gpa-basic-01`)

| Course | CU | Score | Grade | GP | CP |
|--------|----|-------|-------|----|----|
| CSC 101 | 3 | 72 | A | 5 | 15 |
| MTH 101 | 3 | 55 | C | 3 | 9 |
| PHY 101 | 2 | 38 | F | 0 | 0 |
| GST 111 | 2 | 64 | B | 4 | 8 |
| **Total** | **10** | | | | **32** |

GPA = 32 / 10 = **3.20**. PHY 101 becomes an outstanding carryover.
Next semester: PHY 101 is retaken (CU 2, B → 8 CP) with other courses totalling 14 CU / 50 CP. Under `ALL_ATTEMPTS_COUNT`: CGPA = (32 + 50 + 8) / (10 + 14 + 2) = 90 / 26 = **3.46**.

### 2.3 Engine contract
```ts
computeSemesterResult(input: {
  scheme: GradingScheme;
  policy: ResultPolicy;            // repeat policy, rounding, remark treatments
  priorCourseResults: CourseResult[];
  semesterCourseResults: CourseResult[];
}): { tcu; tcp; gpa; cumulativeTcu; cumulativeTcp; cgpa; outstanding: CourseRef[]; standing }
```
It is pure and deterministic. `engineVersion` is stored with each `SemesterResult` so historical numbers can be explained later.

## 3. Academic standing, probation and withdrawal

| Rule | Default `[CONFIG]` |
|------|--------------------|
| Good standing | CGPA ≥ 1.00 |
| **Probation** | CGPA < 1.00 at the end of a session |
| **Withdrawal** | CGPA < 1.00 at the end of the probation session (two consecutive sessions below threshold) → recommend withdrawal / change of programme (a human decision records the actual status change) |
| Standing evaluated | End of session (after second-semester results are published) |

The engine produces a **recommendation**. The status change (`WITHDRAWN`) needs an authorised human action with a reason. It's never automatic.

## 4. Degree classification

| Class | CGPA range (default) |
|-------|----------------------|
| First Class | 4.50 – 5.00 |
| Second Class (Upper) | 3.50 – 4.49 |
| Second Class (Lower) | 2.40 – 3.49 |
| Third Class | 1.50 – 2.39 |
| Pass | 1.00 – 1.49 `[CONFIG]` (abolished at some institutions) |

- Classification uses the **final CGPA after configured rounding** (§2.1).
- Professional programmes (MBBS, BDS, etc.) often don't classify. Set `programme.classifies = false` and the award text is used instead.
- Carryover-affected students: some institutions cap the class (e.g. no First Class if any course was repeated) `[CONFIG graduation.repeatClassCap]`, default: no cap.

## 5. Course registration

| Rule | Default `[CONFIG]` |
|------|--------------------|
| Minimum units per semester | 15 |
| Maximum units per semester | 24 |
| Final-year extra units | Up to 30 with HOD approval |
| Carryovers first | Outstanding compulsory failed courses MUST be registered before new courses, and they count toward the maximum |
| If carryovers exceed the max | Register carryovers first. Lower-level courses take priority over higher-level ones |
| Prerequisites | `PASSED` prerequisites must be passed. `TAKEN` ones must have been registered and sat |
| Higher-level courses | Not allowed without HOD approval |
| Fee gate | Registration submit requires `paidKobo ≥ threshold` of the session's school-fee invoice. Default threshold **100%**, or the configured first instalment |
| Window | Only inside `COURSE_REGISTRATION`. `LATE_REGISTRATION` adds the late fee item automatically |
| Approval | Level adviser approves. HOD can override |
| Elective groups | Chosen units within the group's [min, max] |
| Deferred / suspended students | Cannot register |

## 6. Level progression and duration

- **Progression is a rule evaluated per student, never a blanket promotion** ([spec 0040](specs/0040-phase-2-institution-setup.md) Q6). The default rule: students move up one level at the start of each new session **regardless of carryovers**, unless on a withdrawal recommendation or in a non-active status. `[CONFIG progression.requireMinUnitsPassed]` optionally requires a minimum number of units passed.
- **Direct Entry** starts at 200 level by default; each programme's entry route says which level it enters at and how long is left from there ([spec 0047](specs/0047-programmes-and-courses.md) Q9). Credit for 100-level courses follows the tenant's DE curriculum rules.
- **Maximum duration** = normal duration × 1.5 (default, e.g. 4-year → 6 years) `[VERIFY]`. After the normal duration, the student is flagged **spillover**. Spillover fee rules apply (often reduced, per unit registered `[CONFIG]`).
- Exceeding the maximum duration → recommendation for withdrawal. Near-maximum and exceeded students are **flagged for the institution's decision**, never withdrawn automatically.
- **Level labels are configurable** per qualification: 100–600 (degrees), ND1/ND2 and HND1/HND2 (polytechnics), NCE 100–300 (colleges of education), or Year 1… Durations are per programme, never assumed.
- **ND completion is not HND admission.** An ND student's completion is recorded, and HND is a separate programme entered through its own admission route and checks (Phase 3).

## 7. Graduation requirements

A student is eligible for a graduation list when **all** of these hold:
1. All `COMPULSORY` and `REQUIRED` curriculum items for their pinned curriculum version (or equivalents) are **passed**.
2. Elective group minimums are met.
3. Total units passed ≥ `programme.minUnitsToGraduate`.
4. Final CGPA ≥ minimum pass CGPA (default 1.00, or 1.50 if Pass degree abolished).
5. No outstanding `INC/SICK/MAL/NR` remark codes.
6. Within maximum duration, unless Senate waiver.
7. Graduation clearance case `CLEARED`.
8. No active disciplinary case with a pending sanction.

The `DegreeAudit` engine reports each rule's result with reasons, so staff can see exactly why a student isn't eligible.

## 8. Result approval workflow

- Default stages: `SUBMITTED → HOD_APPROVED → FACULTY_APPROVED → SENATE_APPROVED → PUBLISHED` `[CONFIG results.approvalStages]`.
- **Score entry** only happens while the offering's sheet is `DRAFT` or `RETURNED` and inside the `SCORE_ENTRY` window (HOD can extend it).
- **Submission locks** all entries, and a `snapshotHash` is recorded.
- **Separation of duties:** an actor who submitted a sheet can't approve it at the next stage. If the HOD is the course lecturer, the approval goes to the Dean or an acting HOD `[CONFIG]`.
- A **return** requires a comment and goes back to the lecturer.
- **Senate approval** is recorded by the Registry (Exams & Records) with the Senate meeting reference and date. It can be done in bulk per faculty/level/semester.
- **Publication** turns entries into immutable `CourseResult` rows, recomputes `SemesterResult`s, invalidates caches and emits `results.published`.
- **Provisional publication** after faculty approval is allowed if `[CONFIG results.allowProvisional]`. Results are then labelled "Provisional, subject to Senate approval".
- **Amendments after publication** need a `ResultAmendment` with reason and evidence, passing through the same stages. Both old and new values are kept and audited forever.

## 9. Admissions

| Rule | Default `[CONFIG]` |
|------|--------------------|
| UTME cut-off | Tenant/programme-level minimum (e.g. 160 national minimum for universities `[VERIFY]` per year) |
| O'level | 5 credits (C6 or better) incl. English & Mathematics plus programme-specific subjects, in ≤ 2 sittings |
| Aggregate score | Configurable weighted formula, e.g. `UTME/8 + PostUTME/2` (→ /100), or `UTME 50% + Post-UTME 30% + O'level points 20%` |
| O'level points | Configurable grade → points map (e.g. A1 = 6 … C6 = 1) |
| Quotas | Federal default: **Merit 45% / Catchment 35% / ELDS 20%** `[VERIFY]`. Private: merit only |
| Ranking | Per programme by aggregate desc. Tie-breakers: UTME score, then English score, then DOB (younger first `[CONFIG]`) |
| Second choice | Unplaced candidates may be considered for their second choice if eligible |
| Acceptance deadline | 14 days from offer (default). Lapsed offers can be reissued |
| CAPS | UniVarse **does not** admit. It produces recommendation lists for upload to CAPS and imports CAPS status back ([15](15-integrations.md)) |

Age rule: minimum age at admission (16 `[VERIFY]`) is a warning, not a hard block.

## 10. Fees and payments

- **All money is integer kobo (`bigint`).** ₦1 = 100 kobo. Never use floats. Format only at the UI edge.
- A **fee schedule** is resolved by matching the rules in order: `(session, programme | faculty | all, level, entryMode, studentCategory {FRESH, RETURNING, SPILLOVER}, residency {INDIGENE, NON_INDIGENE, INTERNATIONAL})`. The most specific match wins, and ties are a configuration error caught on approval.
- **Instalments** `[CONFIG]`: e.g. 60% / 40% with due dates. Registration gate threshold refers to them.
- **Late payment / late registration** penalties are added as separate invoice lines automatically after the deadline.
- **Payment truth:** a payment is `SUCCEEDED` only after a **server-to-server verification** with the gateway, or a **signature-verified webhook**, matching amount, currency (NGN) and reference. Redirect URLs are never trusted.
- **Idempotency:** the same gateway reference can never be applied twice (unique constraint + idempotent handler).
- **Overpayment** becomes a credit ledger entry, applied to the next invoice or refunded.
- **Waivers/scholarships** reduce via `WAIVER` ledger entries, with requester ≠ approver.
- **Refunds** need Bursar approval plus step-up auth. They're executed through the gateway where it's supported, otherwise recorded as manual with evidence.
- **Receipts** get sequential numbers per tenant (`Sequence`) and a QR verification code.
- **Reconciliation:** a daily job compares gateway settlement reports with local transactions and raises items for mismatches. Anything unresolved for 48h alerts the bursary.

## 11. Identifiers and numbering

| Identifier | Default template `[CONFIG]` | Rules |
|------------|---------------------------|-------|
| Application number | `{YYYY}{SEQ:6}` | Per cycle |
| Matric number | `{YY}/{FACULTY_CODE}/{DEPT_CODE}/{SEQ:4}` (e.g. `25/SCI/CSC/0042`; a polytechnic's `25/SICT/CSC/0042`) | Generated at enrolment. **It keeps the unit codes it was issued with:** moving or renaming a unit never rewrites it, and a code used in an issued number is locked (a change is a new code, with history; spec 0040 Q11). Sequence per `(programme or dept, cohort)`. Unique and immutable |
| Invoice number | `INV-{YYYY}-{SEQ:7}` | |
| Receipt number | `RCT-{YYYY}-{SEQ:7}` | Gap-free within tenant/year (sequence updated in the same transaction as the payment) |
| Ticket number | `TKT-{SEQ:6}` | |
| Verification code | 12-char Crockford base32, random | Unguessable. Used in QR URLs `/verify/{code}` |

## 12. Hostel allocation

| Rule | Default `[CONFIG]` |
|------|--------------------|
| Eligibility | Active, school fees threshold met, no disciplinary bar |
| Priority | Fresh students, finalists, students with disabilities, then others by first-come or lottery |
| Hold | An allocated bed is `HELD` for 72h pending hostel-fee payment, then released |
| Sex constraint | Allocation respects the hostel's sex designation |
| One bed | At most one active allocation per student per session |

## 13. Time and calendars

- All timestamps are stored in **UTC** (`timestamptz`). All deadlines are **defined and displayed in `Africa/Lagos`** (UTC+1, no DST).
- A window "closes at 23:59 on 15 March" means `2026-03-15T23:59:59+01:00`: a window given only a closing day closes at 23:59:59 that day, Lagos time, and one given only an opening day opens at 00:00 ([spec 0049](specs/0049-calendar-and-rollover.md) Q7). A window is open from its opening instant to its closing instant, both included; its state is read from the server's clock, never stored.
- Session names follow `YYYY/YYYY`, and there's only one ACTIVE session and semester per tenant; the active semester belongs to the active session. Special periods (a SIWES period) may sit beside the semesters.
- **Window overrides:** a window may be overridden for a faculty or school, a department or a programme. **The most specific applies: programme > department > school/faculty > institution**, read up the actual tree: the programme's own override, otherwise the nearest unit's above its owner, otherwise the window (spec 0049 Q12). An override changes only its own window. The window that applies to a given student (their programme's, in Phase 2) can always be shown, with what decided it.
- **A window, or an override, that has opened** changes only with step-up and a reason, and keeps its old and new times; it's closed, never deleted (spec 0049 Q10, Q11, T44).
- Window decisions use **server time only**, never a device's clock.

## 14. Continuous assessment (CA tests and assignments)

| Rule | Default `[CONFIG]` |
|------|--------------------|
| CA weight | CA components sum to the scheme's CA total (default 30). Each CA test or assignment maps to **one** named component (`caComponentKey`) with its own maximum |
| Scaling | A test's raw score is scaled linearly to its component maximum: `component = raw / rawMax × componentMax`. Stored as `numeric(5,2)` with the same rounding rule as score entry (§1.2) |
| Multiple items per component | `BEST` / `AVERAGE` / `SUM_CAPPED` (default **AVERAGE**) when several tests or assignments feed one component |
| Attempts | 1 per test (default). If more are allowed, the score policy is `BEST` or `LATEST` (default **BEST**) |
| Missed CA test | Scores **0** unless the lecturer grants a make-up (audited, reason required). Medical/approved absence → make-up paper from the same bank |
| Late assignment | Window closes at `dueAt` (Africa/Lagos). Late policy: `REJECT` / `ACCEPT_WITH_PENALTY` (default penalty **10% per day, max 3 days**) / `ACCEPT` |
| Timer | Server-authoritative. Disconnection doesn't pause the clock (default). Approved accommodations add `extraTimeMin` per student |
| Release | CA scores can be released to the score sheet only while it is `DRAFT`/`RETURNED`. After submission, changes follow the result amendment path (§8) |
| Integrity findings | Never change a score automatically. The lecturer reviews the evidence, and any sanction (e.g. invalidating an attempt) needs a reason, is audited, and can be escalated to a malpractice case |
| Student visibility | Students see their own CA scores once released `[CONFIG]` (default: immediately for objective tests, after manual marking otherwise). Answer keys are shown only if the lecturer enables review after the window closes |

## 15. Sessions, carryovers and spillovers (summary)

Already defined in §5–§6. The operational expectation (from [01 §1](01-product-brief.md)) is that **session rollover is a guided, previewable, idempotent operation** ([05 §5](05-modules-and-features.md)). It:
- promotes levels,
- carries forward outstanding courses as carryovers,
- flags spillover students against their maximum duration,
- opens the new session's windows,

all with a dry-run report before commit, and all audited.

**Phase 2 builds the framework first** (spec 0040 Q6): the next session, its periods and windows, structure validation and activation, with the dry run and an execution record (idempotency key, resumable, never half-transitioned). **As built** ([spec 0049](specs/0049-calendar-and-rollover.md) PR B): the next session is the one after the active one, its days, periods, windows and overrides copied a year on (the same Lagos times), creating only what the target lacks and listing what didn't fit; without an active session the target is set up by hand and the run checks and activates it. The structure report warns (no semester, programmes without a curriculum for the cohort, curricula in review, window types without their period); only activation's own rule (a semester) stops it. A dry run is confirmed with step-up and the digest of the plan shown, refused if the calendar changed since; the run pauses before activation, which needs its own stepped-up confirmation of what activating does then. One open run per institution; an operation that fails leaves the run partial, resumed by confirming again. Promotion, carry-forward and duration flags join as operations when student records and results exist. Carry-forward uses **approved equivalences only** and keeps the original attempt history; a failed practical may need its practical assessment repeated, not only the theory.

## 16. Curricula and equivalences

From [spec 0040](specs/0040-phase-2-institution-setup.md):

- **A curriculum version applies by admission cohort:** from its cohort onward, until a newer version is published for a later cohort; two published versions of a programme never share a cohort ([spec 0048](specs/0048-curricula.md) Q4). **A course's units are the catalogue's,** and publishing keeps them as they were (Q10). Once published a version is immutable; a change is a new draft copied from it, approved through the chain and published, and the previous version stays. A student is never silently moved to a newer version; a migration is an explicit, authorised decision (a later phase).
- **Approval chain** `[CONFIG]` per institution, as stages held by offices or governance bodies. Defaults: universities **HOD → Dean (→ Senate)**; polytechnics and colleges of education **HOD → Dean → Academic Board**. A stage may return for correction or reject with a reason. **External approval** (NUC, NBTE, NCCE) is a separate recorded event: internal approval never stands in for it, and it never stands in for internal approval. A submitter can't approve their own submission. **As built** ([spec 0048](specs/0048-curricula.md) PR B): a stage is decided by the office's holder at the nearest unit up from the programme's owner, or recorded by a body's chair or secretary (Q17, B2); nobody decides two stages of one submission; a stage nobody holds waits, with no override; a submission keeps the chain it started with; a return restarts at the first stage. **Publishing** is the Registry's own step after approval: it keeps the courses' code, title and units, locks those codes and the programme's, and is refused while another published version has the cohort (Q19).
- **Elective groups** carry rules: minimum and maximum courses, minimum and maximum units (at least one bound), option restrictions. A course everyone takes is compulsory, not a mandatory pick in a group (spec 0048 Q11).
- **Prerequisites are rules:** pass a course; pass one of several; complete a course; a minimum of credit units; a completed level; combined with AND/OR. Evaluated by `packages/domain` (registration applies them in Phase 4).
- **Course classifications are tags, not one category** (a course can be Professional and Practical). **Core and elective are never tags:** they belong to a curriculum's item ([spec 0047](specs/0047-programmes-and-courses.md) Q16). Contact hours are recorded by component: theory, tutorial, practical, workshop, laboratory, studio, fieldwork.
- **Equivalences** (one-to-one, one-to-many, many-to-one) are explicit, approved, dated decisions with a reason, optionally restricted to programmes. **Never inferred from similar names or codes.** Their rules are in §20.
- **Requirements** in a curriculum (SIWES, Teaching Practice, project, practical) are configuration in Phase 2. SIWES is never marked complete because its dates passed; completion needs its evidence and an approved assessment (a later phase).
- **Regulatory specifics are `[VERIFY]` reference data, never universal rules:** NBTE's curriculum proportions, SIWES durations, CCMAS minimums, HOD rank requirements.


## 17. The org tree

From [spec 0042](specs/0042-org-tree.md) (P2-S1), as pure functions in `packages/domain/src/org/` (the database holds the structural ones again):

- **Unit types are the institution's**, projected from its profile and then edited: renamed, extended, archived. A type's key and kind never change. Each says which types it may contain; the root (the institution itself) may contain every type. **A changed rule applies to new placements and moves only**: a unit placed before stays, flagged "doesn't follow the current rules".
- **The tree:** one parent (except the root); never its own ancestor; an inactive or archived unit takes no new child and nothing moves under it; archiving is leaf first; **no unit is ever deleted**. Limits `[VERIFY]`: 8 levels below the institution, 5,000 units.
- **Effective dates:** every change takes effect on a calendar day in `Africa/Lagos`, today or earlier, never in the future. A unit's changes stay in date order; a new unit or a move takes effect no earlier than its parent's creation (the institution's root bounds nothing: the institution predates its account). "As at a day" is each unit's last change effective on or before it.
- **Codes:** 2 to 12 letters and digits, starting with a letter, upper-cased; optional until assigned; unique among every code the institution has ever used. Before an identifier uses it, an edit is a correction and frees the old code. **Once locked** (§11), a code is never corrected: a new one is a dated change with a reason, and the old one stays reserved for ever.
- **Retyping** keeps the unit's kind (academic, administrative, research) and must fit its parent and its children.

## 18. Staff, appointments and grants

From [spec 0044](specs/0044-staff.md) (P2-S3), as pure functions in `packages/domain/src/staff/` (the database holds the record rules again):

- **Status classes and the transition table (Q5).** Every employment status has a class: in service, away, suspended or separated. A change between classes does what the table says, in the change's transaction:

  | From → to | Effect |
  |---|---|
  | In service ↔ away | Nothing else. Away → in service ends acting covers of the person's appointments the day before |
  | → suspended | Step-up; a suspension hold; the account disabled; its sessions ended |
  | Suspended → in service | Step-up; the suspension hold lifted (`status_changed`); covers of them end the day before |
  | Suspended → away | Step-up; the suspension hold lifted; **covers of them stay** (they're still away) |
  | → separated | Step-up; a separation hold (a suspension hold lifted as `superseded_by_separation`); sessions ended; every current and future appointment, direct grant and membership ends on the effective date |
  | Separated → in service | Step-up; the separation hold lifted (`re_employed`); nothing else restored. Separated → away or suspended is refused |

  A final status (Deceased) changes only as a correction. A status's class never changes once anyone has held it. An administrative hold is never lifted by a status change.
- **History (Q7):** each field's change has its effective day (today or earlier, Africa/Lagos) and the moment it was recorded; the value as at a day is the latest change effective on or before it. A back-dated change between two others changes only its own days.
- **An appointment's grant periods (Q13):** its dates (from the start of its first day to the start of the day after its last, in Africa/Lagos; or to the moment it was ended "now"), minus every running acting cover of it. A change never rewrites a grant before its own moment (or before now, if it's still to come); a row no longer counting is revoked with both times.
- **Acting covers and vacancies (Q12):** a cover needs the covered holder away or suspended on its start; it ends the day before the holder returns to service, or with the covered appointment. A substantive appointment to a single-holder office ends an acting holder of the vacancy the day before it starts. A single-holder office has one substantive holder on any day, **also when two appointments or extensions are made at the same moment:** they're decided one at a time, and the second is refused. In the same way, someone being separated keeps nothing given to them at that moment: an office, a role or a seat on a body.
- **Role scopes (Q14, Q16):** a role is granted only at the scopes it lists, directly or through an office; DEAN and HOD come only through an office; a direct unit grant of a teaching role is on an academic or research unit the person belongs to, never the root, and is revoked when they leave it. Nobody grants, appoints or approves for themselves.

## 19. Programmes and accreditation

From [spec 0047](specs/0047-programmes-and-courses.md) (P2-S4 PR A), as pure functions in `packages/domain/src/catalogue/` (the database holds again the ones that must outlast a bug):

- **Rules read a qualification's family, never the institution's type** (ADR-039). A college with degrees holds NCE and degree programmes side by side.
- **Codes (Q6):** 2 to 20 letters, digits and hyphens, upper-cased; optional until assigned; unique among every programme code the institution has used; locked once an issued identifier carries one, as a unit's (§17).
- **Durations (Q8)** are whole semesters, minimum ≤ normal ≤ maximum. The maximum is suggested as 1.5 times the normal, rounded up `[VERIFY]` (§6). A programme's levels are the first of its qualification's labels, one for each year or part of one; a duration needing more than there are is refused.
- **Entry routes (Q4, Q9):** a mode is used only by programmes of its families, so Direct Entry never stands in for HND Admission. The same mode may enter one programme at two levels.
- **Statuses (Q10):** each move needs step-up, a date and a reason.

  | From | To |
  |---|---|
  | Planned | Active, or closed |
  | Active | Phasing out |
  | Phasing out | Active, or closed |
  | Closed | Planned, and nothing else about it changes until then. If its unit was archived meanwhile, it needs an active owner before it becomes active |

  To be active, a programme needs a code, a qualification the institution offers, an active owner and an entry route. Closing one ends its appointments the day before it takes effect and cancels those not yet started.
- **The qualification and the study mode** can be corrected until the programme has first been active, if what it already holds still fits. After that, another award or mode is another programme.
- **Options (Q12):** an NCE programme takes subject combinations, whose order counts `[VERIFY]`; every other takes named options. **ND → HND (Q13)** links an ND programme to an HND one, and admits no one.
- **Accreditation (Q14, T47) is worked out for a day, never stored.** For each regulator, the latest decision that has started stands, whatever an earlier one said. Its last valid day counts, and the next day (Africa/Lagos) reads "Expired". With no record it reads "None recorded", and nothing defaults to accredited. An active programme without a current one is warned about, not blocked.
- **A unit that owns something (Q27)** can't be archived while it owns or takes part in a programme that isn't closed, owns an active course, or has an active teaching subject; nor can a programme's owner become an administrative unit.
- Limits `[VERIFY]`: 2,000 programmes, 30 semesters, 12 levels.

## 20. Courses and equivalences

From [spec 0047](specs/0047-programmes-and-courses.md) (P2-S4 PR B), as pure functions in `packages/domain/src/catalogue/` (the database holds again the ones that must outlast a bug):

- **Codes (Q15):** 2 to 6 letters, 2 to 4 digits, and a last letter if there is one `[VERIFY]`. `csc-101`, `CSC101` and `CSC  101` are all `CSC 101`. A code belongs to one course for ever, a retired one included. A mistyped one can be corrected until a record depends on it: an approved equivalence now, a published curriculum from S5. From then, a renumbered course is a new course with an equivalence.
- **Credit units** are a whole number from 0 to 60 `[VERIFY]`; the usual semester, if given, is 1 to 3 `[VERIFY]`.
- **The owner** is any active unit except the institution itself, an administrative one too. A new owner needs the permission on both units.
- **Contact hours (Q17):** each component once, above 0, to one decimal place, per week or per semester as the institution's document states it. Never converted.
- **Retiring (Q18)** needs a reason, and nothing else about the course changes until it's brought back, under an active owner. An equivalence can still name it.
- **What an equivalence says (Q19):** passing **every** course on one side counts as each course on the other, both ways unless the decision says one way. One side is always a single course.
- **When it counts:** from the session it applies from until the one it ends from, for the programmes it's limited to, if any. **The session is the one the question is asked for,** not the one a course was passed in, so an old pass counts once the equivalence applies.
- **Never chained:** only a course really passed counts towards one. A with B and B with C never gives A with C.
- **Two people (Q20):** one proposes, for a course whose unit their permission covers; another decides, with an institution-wide permission and step-up. An approval names the academic body, its date and, if there is one, its reference. An approved equivalence never changes, and is ended once, by the same two steps.
- **The same thing isn't proposed twice:** the same courses the same way, for a session and a programme both cover, while one waits or is approved.
- Limits `[VERIFY]`: 30,000 courses; 10 courses on a side; 200 programmes.

## 21. The settings register

Every `[CONFIG]` rule above has a home here ([spec 0050](specs/0050-settings-integrations-branding.md) Q2). **A setting is registered with the code that reads it,** so an institution never meets a switch connected to nothing. A rule with its own rows, history or approval is a **record**, not a setting. Keys not yet built are the planned names.

| Rule | Where it lives | Built with |
|------|----------------|------------|
| Units per semester (§5) | Setting `registration.unitLimits` | Built (spec 0007) |
| Session limits, only stricter than [08 §3.3](08-security.md) | Setting `security.sessionLimits` | Built (spec 0050) |
| How long an import's file is kept, 7 to 30 days | Setting `imports.retentionDays` | Built (spec 0050) |
| Curriculum approval chain (§16) | Record, in Academic settings | Built (spec 0048) |
| Level labels, qualifications, entry modes, course tags | Records, in Academic settings | Built (spec 0047) |
| Maximum duration (§6) | Recorded on each programme | Built (spec 0047) |
| Calendar period and window types (§13) | Records, in Academic settings | Built (spec 0049) |
| UTME cut-offs, O'level rules, aggregate formula, quotas, tie-breakers (§9) | Records of an admission cycle | Phase 3 |
| Acceptance deadline (§9) | Setting | Phase 3 |
| Instalments, fee-gate threshold, late fees (§5, §10) | Records of a fee schedule | Phase 3 |
| Number templates: application, matric, invoice, receipt, ticket (§11) | Settings | With each number's first issue (Phases 3, 4 and 7) |
| Final-year extra units, higher-level courses, prerequisites' strictness (§5) | Settings | Phase 4 |
| Progression's minimum units, spillover (§6) | Setting `progression.requireMinUnitsPassed`; fee schedule records | Phases 4 and 5 |
| CA weights, scaling, attempts, late policy, score visibility (§14) | Records of an assessment scheme, with settings for its defaults | Phase 4b |
| Grading scheme (§1.1), remark codes (§1.3), degree classes (§4) | Records, pinned by cohort and fixed once used | Phase 5 |
| Rounding, repeat policy, provisional publication (§1.2, §2, §8) | Settings `results.*`, with effective dates | Phase 5 |
| Courses left out of the GPA (§2) | A flag on the course's record | Phase 5 |
| Result approval stages (§8) | Record, as the curriculum chain is | Phase 5 |
| Who approves when the approver is the course's lecturer (§8) | Part of the approval chain's record | Phase 5 |
| Standing thresholds, repeat class cap (§3, §4) | Settings, with effective dates | Phases 5 and 6 |
| Hostel priority and hold (§12) | Settings | Phase 7 |
