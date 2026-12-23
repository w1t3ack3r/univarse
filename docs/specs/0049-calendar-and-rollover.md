# Spec 0049: Phase 2's P2-S6, the academic calendar and the session rollover

**Status:** **Approved by the owner on 2026-12-18, all as written** (Q1 to Q24, the threat row T50). The questions for the pilot institution use the defaults from public practice set out here, until the owner's official meeting with it.
**Phase:** 2, slice **P2-S6** of [spec 0040](0040-phase-2-institution-setup.md) ("Calendar and rollover").
**Builds on:**

- [spec 0040](0040-phase-2-institution-setup.md) (approved 2026-11-26):
  - Q6, the rollover is **framework first**: the orchestrator (stages, dry run, explicit confirmation, idempotency key, execution record, resumable, every stage audited) and its Phase 2 operations; student progression, carry-forward and duration flags are registered as operations later, with no placeholder records;
  - T44, a calendar window reopened or bent;
  - the phase's exit: J2 ("create and activate a session and semester with windows") and acceptance 6 (the rollover's dry run changes nothing; its execution is idempotent, resumable and audited);
- [docs/04 §13](../04-business-rules.md) (time and calendars), §6 (progression, a rule per student) and §15 (rollover);
- [docs/03](../03-domain-model.md): `AcademicSession`, `AcademicPeriod`, `CalendarWindow`, `CalendarWindowOverride`, `RolloverRun`;
- [docs/05 §5](../05-modules-and-features.md): the academic calendar's features;
- [spec 0041](0041-institution-profiles.md): the profile snapshot holds each type's **semesters** (First and Second), **special period types** (a university's summer and SIWES; a polytechnic's SIWES and industrial attachment; a college of education's Teaching Practice and SIWES) and **window types** (eleven common ones; a polytechnic's SIWES application and assessment, which need a SIWES period). **S6 projects them;**
- [spec 0042](0042-org-tree.md): the org tree and its paths, which hold every ancestor's id (it noted that S6 overrides a window per school);
- [spec 0047](0047-programmes-and-courses.md) Q21 and E6: sessions written `2025/2026` until S6, which "creates the sessions and links these to them"; lists of sessions guessed around today with a September start `[VERIFY]`;
- [spec 0048](0048-curricula.md) A5 and A6: a programme's "current" curriculum guessed with a September start, and special period types read from the profile snapshot, both until S6;
- **the owner's Phase 2 guidance documents (2026-11-26), kept locally:** their parts on academic sessions, semesters and special periods, calendar windows, overrides, server time, and the session rollover wizard (its stages, the Phase 2 boundary, idempotency and auditability).

## Why

The calendar decides **when** things may happen: when students register, when fees are due, when lecturers enter scores, when results are processed. Every product after Phase 2 asks it one question ("is this window open, for this student, now?"), and the answer must come from the server's clock, in Lagos time, never from a device.

The rollover moves an institution from one session to the next. In Phase 2 there are no students, so it moves the calendar and checks the academic structure; promotion, carry-forward and duration flags join it as operations when Phase 4 and 5 give them something to work on.

## What exists today

- **No session, period or window exists.** Sessions are names (`2025/2026`, checked as two years in a row) in three places: a programme's first session (and its history), an equivalence's first and last session, and a curriculum version's cohort. A September start is guessed in two places (spec 0047 E6, spec 0048 A5).
- **The profile snapshot** holds each type's semesters, special period types and window types (spec 0041). The curricula read a special period's type from the snapshot (spec 0048 A6); nothing else reads them.
- **The org tree** (S1) has paths that hold every ancestor's id, so "the nearest unit above a programme's owner" is a read, not a walk.
- **Programmes** (S4) have an owning unit; **curricula** (S5) have cohorts and are published by the Registrar.
- **The Academics product** has one setting (`registration.unitLimits`). **Core** holds institution structure, programmes, courses and, by the product brief, the academic calendar.
- **The import engine** (S2) is the pattern for a staged, resumable worker job with a preview before its commit.

## Decisions (approved)

### The boundary

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q1 | **What S6 builds:**<ul><li>sessions, their periods (semesters and special periods) and their lifecycle;</li><li>windows, of the institution's window types, for a session (and a period where one is needed);</li><li>window overrides for a unit or a programme, and "which window applies" to a programme, with what decided it;</li><li>the period and window types, projected from the profile as the institution's own lists;</li><li>the rollover orchestrator and its Phase 2 operations;</li><li>the screens, and the phase's J2 journey.</li></ul>**Not:** a public calendar page (docs/05's "should": later, with Phase 3's public pages); "the window for this student" by student (Phase 4 adds the student to the same resolver, Q13); anything that consumes a window (registration, fees, score entry: their phases). | The phase's own list (spec 0040), and the guidance documents' Phase 2 boundary table, which defers course offerings and invoices. A window nothing consumes yet is still worth configuring and checking now: J2 needs it, and Phase 3 opens on it. |
| Q2 | **A new module, `calendar`, in Core** (`@Product('core')`). It owns sessions, periods, windows, overrides and the rollover. It reads programmes and units through their modules' exported services, never their tables. | The product brief puts the academic calendar in Core, always on: Admissions, Bursary and Academics all ask it. ADR-020's rule for cross-module reads. |

### Sessions and periods

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q3 | **A session** has a name (`2025/2026`, two years in a row), a start and an end day, and a status: **`DRAFT` → `SCHEDULED` → `ACTIVE` → `COMPLETED` → `ARCHIVED`**.<ul><li>`DRAFT`: being set up, seen only by those who manage the calendar;</li><li>`SCHEDULED`: its dates are set and everyone in the institution sees it;</li><li>`ACTIVE`: the current session; **at most one per institution** (the database holds it);</li><li>`COMPLETED`: ended, when the next is activated (Q6);</li><li>`ARCHIVED`: kept and readable, out of the default lists.</li></ul>**The name is unique and never changes** once the session is scheduled. Sessions don't overlap. A draft can be deleted; nothing else can. | The guidance documents' lifecycle, as docs/03 and docs/05 already list it. A fixed name is what lets the names written before S6 keep their meaning (Q5). |
| Q4 | **A period** belongs to one session: **a semester** (numbered 1, 2 or 3, its name editable: "First Semester", or "Harmattan Semester") or **a special period** of one of the institution's special period types (SIWES, industrial attachment, Teaching Practice, summer). Each has a start and an end day inside its session. Semesters don't overlap each other; **a special period may overlap a semester** (SIWES runs beside teaching). | The documents: "Don't force SIWES into an ordinary semester". The pilot set names its semesters Harmattan and Rain, so a semester's name is the institution's, and its number is what the rest of UniVarse reads (a curriculum's period is a semester number). |
| Q5 | **The names written before S6 stay names, and keep their meaning.** A programme's first session, an equivalence's sessions and a curriculum's cohort stay text; nothing points at a session row. **Where the institution has sessions, the screens offer them first** (with the guessed list after, for sessions before it joined); **"current" means the active session** where one exists, and only otherwise the September guess (spec 0047 E6, spec 0048 A5). | Spec 0047 Q21 said S6 "links these". A foreign key can't: a cohort admitted in 2019/2020, before the institution used UniVarse, has no session row, and never will. A session's name is unique and fixed (Q3), so the text is already a stable reference. This keeps every record written in S4 and S5 valid with no migration of data. |
| Q6 | **Activation:** activating a session makes it `ACTIVE` and the session that was active `COMPLETED`, in one transaction. **Its first semester becomes the active semester.** Moving to the next semester is its own action ("start the second semester"). **At most one active semester per institution, inside the active session** (the database holds both). A special period has no active state: it's in force between its dates. Activation and starting a semester need **step-up**, and are audited. | The documents' global active-state rule. A special period overlaps a semester (Q4), so giving it an active state would need a second "one active" rule for nothing: its dates already say when it runs. |
| Q7 | **Dates are days, judged in `Africa/Lagos`.** A session's and a period's start and end are calendar days. A window opens and closes at **instants**, stored in UTC and entered and shown in Lagos time; a window given only a closing day **closes at 23:59:59 that day, Lagos time** (`2026-03-15T23:59:59+01:00`). | docs/04 §13, word for word. Lagos has no daylight saving, so UTC+1 is exact. The institution's own time zone is fixed to Lagos in Phase 2: every pilot is in Nigeria. |

### Windows and overrides

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q8 | **The period and window types are the institution's own lists,** projected from its profile (at assignment, and by the migration for institutions already live), as S1 to S5 did: `calendar_period_type` (key, name, `SEMESTER` or special) and `calendar_window_type` (key, name, and the period type it needs, if any: SIWES application needs a SIWES period). The institution can rename and add types, and archive ones it doesn't use; a type in use isn't deleted. **The curricula read the period types from this table** (spec 0048 A6's snapshot read ends). | The pattern of every Phase 2 projection. An institution with no profile has semesters only. |
| Q9 | **A window** is one type, in one session, and (where its type needs one, or the institution wants it) one period. It opens and closes at an instant, `opensAt < closesAt`, inside its session's days. **Its state is read from the server's clock: upcoming, open or closed;** there is no stored "open" switch to forget. **There is at most one window of a type for a period** (or for the session, when it has no period). A window can be deleted before it opens; after that it's changed (with a reason) or closed early. | T44: a stored status can disagree with the clock; a computed one can't. One window per type and period keeps "the registration window" unambiguous; a second registration is "late registration", its own type. |
| Q10 | **Changing a window that has opened or closed needs step-up and a reason** (moving its close, reopening it, closing it early). Every change keeps the old and new times: `calendar_window_change`, append-only, shown on the window. Changing an upcoming window needs neither. | T44 ("an override that silently reopens registration or score entry, a back-dated change"). An upcoming window is still being planned; once students act on one, a change is a decision someone answers for. |
| Q11 | **An override** gives a window other times **for one unit or one programme,** with a reason. It changes that window only. At most one override per window per unit or programme. **The same step-up rule as Q10** applies to an override once the window it belongs to, or the override itself, has opened. Overrides are kept in the same history. | The documents' example: registration closes on 15 January, the Faculty of Science on the 17th, Computer Science on the 20th. |
| Q12 | **Which window applies** to a programme is: **its own override; otherwise the override of the nearest unit above the programme's owning unit** (its department, then its school or faculty, up the tree); **otherwise the window itself.** A department's override beats its faculty's. The answer always says which one decided, and why the others didn't. **A pure function in `packages/domain`,** tested with a fixture tree. | docs/04 §13's precedence, "programme > department > school/faculty > institution", read up the actual tree, so a college's School and a polytechnic's optional department level work without a special case. The polytechnic draft's "department, if enabled" is met by having no department override. |
| Q13 | **"The window for this student"** is the same function with the student's programme. **Phase 2 shows it for a programme** ("Which window applies", on a window and on a programme's page), because there are no students; Phase 4 adds a student's page that asks it with the student's programme, and the registration module's checks call it. | No placeholder students (spec 0040 Q6). The answer a student will get is exactly the programme's, so the logic and its tests are done now. |
| Q14 | **Windows are judged by `isWindowOpen(window, overrides, programme, now)` on the server's clock only.** The API takes no client time anywhere in the calendar; `now` comes from the server. | T44 and docs/04 §13. One function every later product calls. |

### The rollover

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q15 | **The rollover orchestrator runs registered operations, in order, as stages.** A run has a source session (the active one), a target session (its name), an idempotency key, a dry-run report, the operations' results and failures, who started and confirmed it, and when. **Status: `DRY_RUN` → `CONFIRMED` → `RUNNING` → `AWAITING_ACTIVATION` → `RUNNING` → `DONE`, or `PARTIAL`/`FAILED`, or `CANCELLED`.** | Spec 0040 Q6 and docs/03's `RolloverRun`, with one added pause (Q18). Operations are registered so Phase 4 and 5 add promotion, carry-forward and duration flags without changing the orchestrator. |
| Q16 | **Phase 2's operations, in order:**<ol><li>**prepare the target session:** create it as `SCHEDULED` if it doesn't exist (its days a year after the source's); give it the source's periods a year on, if it has none; and the source's windows and overrides a year on, if it has none. **Nothing that exists is overwritten:** a target set up by hand keeps what it has;</li><li>**check the academic structure** (a report, never a change): the target has at least one semester; every active programme has a published curriculum for the cohort the target admits, or the list says which don't; curricula in review; windows whose type needs a period the target doesn't have;</li><li>**activate:** the target becomes `ACTIVE` with its first semester, the source `COMPLETED` (Q6).</li></ol>Student operations will sit between 2 and 3. | The guidance documents' Phase 2 table: create the next session and its semesters, configure windows, validate programmes and curricula, activate. Copying a year on is the documents' "configure new calendar windows" made quick: the Registrar adjusts the copies, never starts from blank. |
| Q17 | **The dry run changes nothing and says everything:** each operation's planned effect (the session, periods, windows and overrides it would create, with their dates; what already exists and stays), the structure report, and what activation would do. It's kept with the run. **Confirming** needs step-up and the idempotency key; the same key replays the same run; **one run per target at a time.** | Spec 0040's acceptance 6. The report is what the Registrar approves, so it's kept, not recomputed later. |
| Q18 | **The run pauses before activation** (`AWAITING_ACTIVATION`): the target session exists with its periods and windows, and the Registrar reviews and adjusts them on the calendar's own screens, then **activates with a second confirmation** (step-up), usually on the day the session starts. A new dry run of the remaining operations is shown before activation, because the target may have changed. | Preparing a session and starting it are weeks apart in practice. Without the pause, the Registrar would either activate a session they haven't reviewed, or skip the wizard and do it by hand. |
| Q19 | **Each operation runs in its own transaction with its own audit event** (`calendar.rollover.operation_done`), and records its result on the run. A run that stops (a failure, a stopped worker) is `PARTIAL`: **running it again resumes at the first operation not done**, and never repeats one that is. Operation 1 is safe to repeat anyway (it creates only what's missing). **The worker runs it** (as the import engine runs a commit), so a long Phase 4 operation fits the same model. | Spec 0040 Q6: resumable, never half-transitioned. Activation is one transaction, so the institution is never between sessions. |
| Q20 | **Rollover needs `calendar.rollover.run`** (privileged, step-up): the Registrar's. | The guidance documents: the Registrar or another authorised administrator. |

### Authority and the screens

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q21 | **Three permissions:**<ul><li>`calendar.view`: sessions (scheduled and after), periods, windows and which window applies. **Every role**, students and lecturers included. A window's override **reasons** and its change history are shown only with `calendar.manage`;</li><li>`calendar.manage` (privileged; step-up where Q6, Q10 and Q11 say): sessions, periods, windows, overrides, the period and window types. **The Registrar's;** the IT Admin reads;</li><li>`calendar.rollover.run` (privileged, step-up): the Registrar's.</li></ul>A Dean's or HOD's own overrides (an HOD extending score entry, docs/04 §8) wait for the results phase, which needs them. | Everyone needs to know when registration closes; only the Registry sets it. Who asked for an override and why is the Registry's business. |
| Q22 | **The screens** (through `/impeccable`, `--target apps/web`):<ul><li>**Calendar:** the active session at a glance (its semesters and special periods on a timeline, today marked; the windows open now and next); the sessions list;</li><li>**a session's page:** its periods, its windows by period (state now, times in Lagos), each window's overrides and history; add and edit, with step-up where Q10 says;</li><li>**which window applies:** on a window (pick a programme) and on a programme's page (its windows this session);</li><li>**the rollover wizard:** choose the target, the dry run, confirm, review the new session, activate;</li><li>**Academic settings** gain the period and window types.</li></ul> | What J2 and the documents' wizard need, with no placeholder sections. |
| Q23 | **No outbox event yet.** Activation and window changes are audited; an event (`calendar.session_activated`) is added when a module first needs to react to one. | Spec 0048 B15's rule. |
| Q24 | **J2, the phase's journey, comes with S6's last PR:** import the structure, staff, programmes, courses and a curriculum; approve and publish it; create and activate a session and semester with windows (by the rollover); desktop and phone, with axe. It reuses S3 to S5's journey helpers. | Spec 0040's exit 1. S6 adds its last step; S7 and S8 add nothing to it. |

## Threats

| # | Threat | How | Defence |
| --- | --- | --- | --- |
| T44 | **A calendar window is reopened or bent** (spec 0040) | A client clock; an override that silently reopens registration or score entry; a back-dated change | Q7, Q9, Q14: server time only, state computed from it, no client time accepted; Q10, Q11: a change to an opened or closed window or override needs step-up and a reason, keeps old and new, and is audited; overrides change only their own window and are shown with what decided |
| T50 | **The rollover leaves the institution between sessions, or runs twice** | A run stopped half-way; two Registrars confirming at once; a retried request repeating an operation; activation of a session nobody reviewed | Q17: one run per target, an idempotency key, a kept dry-run report; Q19: each operation its own transaction, resumed and never repeated; activation one transaction (Q6), with the database's one-active rules; Q18: a separate, stepped-up activation after a fresh dry run |

## The API (`@Product('core')`)

| Route | Permission | Notes |
| --- | --- | --- |
| `GET /calendar` | `calendar.view` | The active session, its periods, the windows open now and next |
| `GET /calendar/sessions`, `GET /calendar/sessions/:id` | `calendar.view` | Drafts with `calendar.manage` only |
| `POST /calendar/sessions`, `PATCH /calendar/sessions/:id`, `DELETE` (a draft) | `calendar.manage` | `Idempotency-Key`; `If-Match` |
| `POST /calendar/sessions/:id/schedule`, `/activate`, `/archive` | `calendar.manage` | `/activate` with step-up (Q6) |
| `POST /calendar/sessions/:id/periods`, `PATCH`/`DELETE /calendar/periods/:id`, `POST /calendar/periods/:id/start` | `calendar.manage` | `/start` (a semester) with step-up |
| `POST /calendar/sessions/:id/windows`, `PATCH`/`DELETE /calendar/windows/:id`, `POST /calendar/windows/:id/close` | `calendar.manage` | Step-up and a reason once opened (Q10) |
| `PUT`/`DELETE /calendar/windows/:id/overrides/:scope` | `calendar.manage` | `scope`: `unit:<id>` or `programme:<id>`; Q11 |
| `GET /calendar/windows/:id/applies?programmeId=` | `calendar.view` | Q12's answer, with what decided it |
| `GET`/`PUT /calendar/types` | `calendar.view` / `calendar.manage` | The period and window types (Q8) |
| `POST /calendar/rollover` (a dry run), `GET /calendar/rollover/:id`, `POST /calendar/rollover/:id/confirm`, `/activate`, `/cancel` | `calendar.rollover.run` | Step-up on confirm and activate; `Idempotency-Key` on confirm |

Errors are `calendar.*` codes (for example `calendar.session.name_invalid`, `calendar.session.overlaps`, `calendar.session.not_scheduled`, `calendar.period.outside_session`, `calendar.window.needs_period`, `calendar.window.duplicate`, `calendar.window.reason_needed`, `calendar.rollover.in_progress`). docs/06's conventions otherwise.

## The data (tenant, forced RLS)

- `calendar_period_type`, `calendar_window_type`: the projected lists (Q8).
- `academic_session`: name (unique), start and end day, status, scheduled, activated and completed at and by. A partial unique index: one `ACTIVE` per tenant.
- `academic_period`: session, kind (`SEMESTER` or a special period type), number (semesters), name, start and end day, status for a semester (`SCHEDULED`/`ACTIVE`/`COMPLETED`). A partial unique index: one active semester per tenant; a trigger: it's in the active session.
- `calendar_window`, `calendar_window_override`: as Q9 and Q11; unique per type and period (or session), and per window and scope.
- `calendar_window_change`: append-only (a trigger refuses update and delete), with the old and new times, the reason and who.
- `rollover_run`, `rollover_operation`: the run and each operation's status, result and failure; the dry-run report as `jsonb` (counts, dates and names only: nothing personal).
- **Database guards:** sessions don't overlap (an exclusion constraint on their day range); periods inside their session; windows inside their session's days; `opens_at < closes_at`; the one-active rules; a session's name fixed once scheduled. Every table gets `tenant_id` and forced RLS (`pnpm rls:check`).

## Acceptance criteria

**PR A, the calendar:**

1. **Sessions:** the name's format and consecutive years; unique; fixed once scheduled; days and no overlap; each lifecycle move allowed and refused; a draft deleted and nothing else; one active, through the API and the database.
2. **Periods:** inside their session; semesters numbered and not overlapping; a special period beside a semester; one active semester, inside the active session, through the API and the database; starting the next semester needs step-up.
3. **Windows:** of the institution's types; a type that needs a period refused without one; one per type and period; `opensAt < closesAt` inside the session; a closing day alone closes at 23:59:59 Lagos time; the state from the server's clock (tested with a fixed clock at each edge); a change after opening needs step-up and a reason, and keeps old and new.
4. **Overrides and which window applies:** the domain function passes a fixture tree (programme beats department beats faculty beats the window; an override of another window doesn't count; a unit outside the programme's path doesn't count); the route says what decided; a viewer sees no reasons or history.
5. **The types:** projected at assignment and, by the migration, for institutions already live; the curricula read them from the table.
6. **Sessions offered and "current":** with sessions, the screens offer them first and "current" is the active one; without, the guess as before.
7. **Every new table** has a cross-tenant test; **every new route** is in the sweep with its permission; unauthorised and out of scope are tested.

**PR B, the rollover:**

8. **The dry run changes nothing** (every calendar table compared before and after) and reports each operation's plan.
9. **Confirming** needs step-up; the same key replays; a second run for the same target is refused while one is open.
10. **Resuming:** a run stopped after operation 1 resumes at 2 and creates nothing twice; a failure in 2 leaves `PARTIAL` and names it; each operation is audited.
11. **Preparation copies a year on and overwrites nothing;** the structure report lists programmes without a published curriculum for the target's cohort.
12. **Activation** waits for its own stepped-up confirmation after a fresh dry run, then completes the source and activates the target and its first semester in one transaction.

**PR C, the screens and J2:**

13. **E2E, desktop and phone, with axe:** the Registrar sets up a session, its semesters and a SIWES period, windows and an override for a department, reads which window applies for a programme, and starts the second semester.
14. **E2E:** the rollover wizard: dry run, confirm, review and adjust a window, activate.
15. **J2** (spec 0040's exit 1), as Q24 says.

**After the release:**

16. **Released, deployed and checked on the stack by the owner:** roll the demo institution into the next session, with a window overridden for a department.

## The PRs and the size

- **PR A:** the calendar: types, sessions, periods, windows, overrides, which window applies, the API, Q5's offers (1 to 7).
- **PR B:** the rollover orchestrator and its three operations, and the worker (8 to 12).
- **PR C:** the screens and the journeys (13 to 15); split in two if it grows, as S5's D2 was.

**M–L, about 3½ weeks:** smaller than S5 (no importer, no approval chain), with the rollover's resumable worker as its hardest part.

## The owner's steps

- ~~Approve or change Q1 to Q24 and T50.~~ Approved 2026-12-18. **The ones hardest to undo later:**
  - **Q5:** names written before S6 stay names (no link to a session row);
  - **Q6 and Q9:** one active session and semester; a window's state read from the clock, never stored;
  - **Q12:** precedence read up the actual tree (nearest unit wins);
  - **Q16 and Q18:** what the rollover does in Phase 2, and its pause before activation.
- **For the owner's official meeting with the pilot institution** (until then, the defaults here stand):
  - when its session starts, and its semesters' usual dates (the September guess);
  - whether its faculties, departments or programmes ever get different window dates, and which windows;
  - whether any window differs by level (final-year clearance, for example): Q11 has no level scope yet;
  - what it calls its semesters (First and Second, or Harmattan and Rain).

  Nothing in S6 waits for these.

## Affected docs

- [00](../00-glossary.md): session, period, special period, window, override, "which window applies", rollover run.
- [03](../03-domain-model.md): the calendar entities as built (Q3, Q4, Q9's computed state, Q15's statuses).
- [04 §13 and §15](../04-business-rules.md): Q7's closing day, Q12's nearest-unit precedence, Q16 and Q18.
- [05 §5](../05-modules-and-features.md): what's built; the public calendar page deferred.
- [06](../06-api-guidelines.md): the routes.
- [08](../08-security.md): T44's defences as built, and T50.
- [12](../12-testing-strategy.md): the calendar and rollover tests, and J2.
- [18](../18-roadmap.md): P2-S6.

## Decisions made while building

**PR A (approved by the owner on 2026-12-18):**

| # | Decision | Why |
| --- | --- | --- |
| A1 | **A session's days belong to its name:** it starts in either of its two years and ends by the end of the year after its second (`2025/2026` starts in 2025 or 2026, and ends by 31 December 2027). | A session delayed by a strike starts in its second year; one that starts outside both is a mistyped year. |
| A2 | **A session only moves forward** (draft, scheduled, active, completed, archived): a scheduled one isn't taken back to draft. The database holds the moves. | Q3's lifecycle. Once scheduled, everyone sees it and its name is fixed; going back would hide what people have read. |
| A3 | **The type routes are one per type:** `PUT /calendar/period-types/{key}` and `/window-types/{key}` (If-Match `"v0"` adds one), not one `PUT /calendar/types`. A window type may need a special period, never a semester, and what it needs is fixed once added. A type in use (a period in a session not yet ended) isn't archived; the semester type never is. | Unit types and the catalogue's lists already work this way (Q8). Changing what a window needs would leave windows without the period they need. |
| A4 | **A window type that needs a period the institution has no type for is left out of the projection.** | Its foreign key would refuse it; an institution adds the period type first. |
| A5 | **A window is kept once it, or any of its overrides, has opened:** it's closed, not deleted. The database refuses the deletion of an opened window too. | T44: a window students may have acted on stays in the record, with its history. |
| A6 | **Closing a window now sets its close to the instant before now,** so it's closed from that moment. | A window is open up to and including its closing instant (Q9); closing it at "now" would leave it open for that instant. |
| A7 | **Overrides: `POST /calendar/windows/{id}/overrides`** sets one (a unit's or a programme's; set again, it changes), and **`POST /calendar/overrides/{id}/remove`** removes one with an optional reason, instead of `PUT`/`DELETE …/overrides/{scope}`. Both are guarded by the window's ETag. Step-up is needed once the window, the override or its new times have opened. | A removal carries a reason, which a `DELETE` body shouldn't. One ETag on the window keeps two overrides changed at once from both winning. |
| A8 | **An override is for a unit that isn't archived,** or a programme. | An archived unit has no programmes under it to apply to. |
| A9 | **A programme's windows in a session:** `GET /calendar/applies?programmeId=&sessionId=` answers every window with what decided it (the active session by default), beside the one-window route. The one-window route finds the window before reading its query. | A programme's page (PR C) shows all its windows in one call. The path's 404 comes first, as for every route (spec 0011 OA2). |
| A10 | **`calendar.view` is every role's** (on the list every role holds, beside the own-files permissions), applicants included. | Q21's "every role": when the application window closes is an applicant's business too. |
| A11 | **"Current" from the active session is also offered on the screens:** where a session is chosen (a curriculum's cohort, an equivalence's sessions), the institution's scheduled and later sessions come first, then the guessed ones it doesn't have; the default is the active session. | Q5. Drafts aren't offered: they aren't anyone's to choose yet. |

**Added to PR A after that approval (approved by the owner on 2026-12-20):**

| # | Decision | Why |
| --- | --- | --- |
| A12 | **The curricula read the special period types from the calendar's table** (Q8, acceptance 5), and the profile snapshot's reader is gone. **An archived type** isn't offered to a new curriculum and can't be used in one; a version that already names it keeps it, by its name today. | PR A was first opened still reading the snapshot, so a type the Registry added or renamed wouldn't have reached the curricula. The calendar is Core and can't see which curricula (Academics) name a type, so it can't refuse the archiving; keeping the type where it's named means archiving never breaks a draft. |

**PR B (approved by the owner on 2026-12-22):**

| # | Decision | Why |
| --- | --- | --- |
| B1 | **One open run per institution,** not per target (confirmed, running, awaiting activation or partial), held by a partial unique index; **no dry run is made while one is open.** Dry runs hold nothing. | Every run moves the active session: two open runs from the same source can't both be right. Stricter than Q17's "one run per target", and it covers it. |
| B2 | **The target:** one that doesn't exist yet is the session right after the active one (its days a year on); one that exists is a draft or scheduled session after it (a draft is scheduled). **Without an active session there's nothing to copy:** the target is set up by hand (its semesters and windows), and the run checks and activates it (`calendar.rollover.no_source` otherwise). | "A year on" needs a source; a fresh institution's first session (and J2's) is made this way. |
| B3 | **Confirming carries the plan's digest it was shown** (`planDigest`), and **a dry run is planned again** as it's confirmed: if the calendar changed since (or the plan no longer holds), it's refused (409 `calendar.rollover.plan_changed`) and a new dry run is made. **The activation likewise** carries the digest of what activating does now (the run shows it, fresh, while it waits). | Q17's "the report is what the Registrar approves", checked rather than trusted; Q18's fresh dry run before activation, enforced rather than only shown. |
| B4 | **Operation 1 plans again when it runs,** from the calendar as it stands, and creates only what's missing. **Each copy is checked as if the Registrar had entered it;** one that fails (a type archived since, an archived unit's or a closed programme's override, a day outside the target's days, a period the target doesn't have) is left out and **listed in its result,** for the Registry to add by hand. | Q16's "nothing that exists is overwritten", whatever happened between the dry run and the run; the Registrar finishes the session on the calendar's screens. |
| B5 | **Copies:** a window keeps its period by semester number, or by special period type and name; override reasons are copied; each copy's history says "Copied by the rollover to 2026/2027". **The kept report leaves the override reasons out** (counts, dates and names only). | Q11's history, kept for copies too; Q21 keeps reasons for those who manage the calendar, and the data section keeps the report impersonal. |
| B6 | **The structure report:** "active programmes" are those `ACTIVE`; one is covered by a published curriculum that applies to the target's cohort (the latest published for it or an earlier one, spec 0048 Q25); "in review" counts versions in review or approved, not yet published. Read through the curriculum module's directory **only while Academics is on;** otherwise the report says curricula weren't checked. **It warns; only activation's own rule (a semester) stops anything.** | ADR-020: Core asks Academics only through its published service, and an institution without Academics isn't held up by it. A missing curriculum is the Registry's to chase, not the calendar's to refuse. |
| B7 | **Stopping:** an operation that fails leaves the run `PARTIAL`, naming it and why; **confirming it again (step-up) resumes it,** asking for the activation's confirmation again when it gets there. **`FAILED` is final,** for a run whose source is no longer the active session (`calendar.rollover.source_changed`). The run runs **as its confirmer** (then whoever confirmed the activation), with their grants as they are now: one who can no longer run it leaves it `PARTIAL` (`calendar.rollover.runner_not_permitted`), and anyone with the permission resumes it. | Q19's resumable run; a plan made from another source can't be finished safely; the import engine's committer rule (spec 0044 Q25). |
| B8 | **`GET /calendar/rollover`** lists the institution's runs (newest 20), so the screens find an open one. Activating and cancelling take `If-Match`; **a running run isn't cancelled;** a cancelled run keeps what it did (a session it prepared stays, scheduled, the Registry's to change). | PR C's wizard resumes where the run is; an operation under way finishes in its own transaction. |
| B9 | **The worker** takes a due run every `ROLLOVER_INTERVAL_MS` (2 seconds; 0 turns it off) under a 5-minute lease, as the import engine does; a lapsed lease (a stopped worker) is taken up again. **The dry run is made on the API,** in the request (a read, small in Phase 2). | Q19. A Phase 4 operation that needs batches fits the same lease. |
| B10 | **Operations register with a place:** prepare 10, check 20, activate 90 (the one that needs its own confirmation). Phase 4's student operations take places between 20 and 90. | Q15: added without changing the orchestrator. |
| B11 | **Audit:** `calendar.rollover.planned`, `.confirmed`, `.resumed`, `.operation_done` (each operation, in its transaction), `.awaiting_activation`, `.activation_confirmed`, `.partial`, `.failed`, `.done`, `.cancelled`; the operations also write the calendar's own `calendar.session.created`, `.scheduled`, `.activated` and `.completed`, as the person the run runs as. | Q19 and CLAUDE.md's 12th rule: every step of a consequential change audited in its transaction. |

**PR C1, the calendar's screens** (the owner, 2026-12-23: PR C in two, C1 the screens and acceptance 13, C2 the rollover wizard and J2; Registry first on a desktop; a programme's windows on its page; the year ribbon chosen from three layouts drawn as screens):

| # | Decision | Why |
| --- | --- | --- |
| C1 | **The ribbon draws override bars only under the selected window;** every other bar shows its override count. | A session's view carries each window's override count, not its overrides: drawing them all would take a request per window or a change to the API. |
| C2 | **Choosing a window puts it in the address** (`?window=`): the panel opens on the server, survives a reload and can be shared. | The page stays a server page; nothing about the choice lives only in the browser. |
| C3 | **The journey's sessions are far-future years on `demo-uni`** (3000 onwards, after any a run left): a scheduled session is never deleted and sessions never overlap; the run's session ends as the active one, which no other journey reads. | The journey must schedule, activate and start a semester, which can't be undone. |
| C4 | **The panel sits beside the ribbon only from 1440px;** narrower, it goes under the ribbon and the page scrolls to it. | At 1280px the panel beside left the ribbon about 330px: months ran together and bars lost their words. |

C1 to C4 were approved by the owner on 2026-12-23.

**PR C2, the rollover wizard and J2** (C5 to C8 approved by the owner on 2026-12-23):

| # | Decision | Why |
| --- | --- | --- |
| C5 | **The wizard is two pages:** Rollover (the runs, and a dry run to the next session; while one is open, a way to it) and a run's page, whose step strip (Dry run · Prepare · Review · Activate · Done) follows the run's status. A dry run shows the new session **drawn on the ribbon** (still: nothing to choose yet), what's copied and what's left out with the reason in words, the structure report, then what activation will do and "Confirm the rollover". | The dry run is what the Registrar approves (Q17): the plan reads first, the action follows it. The ribbon is the session's picture everywhere. |
| C6 | **While the worker runs, the run's page reads the run again every two seconds,** and stops once it pauses or ends; a stopped run says which step stopped and why, with "Resume". | The worker takes a confirmed run up within one pass (B9); the Registrar watches it end, never reloads. |
| C7 | **J2 is the S4–S5 journey grown into S3 and S6** (spec 0048's acceptance 14 and spec 0040's exit 1 in one file): its faculty, department and staff now come through the structure and staff importers, and it ends with the rollover through the wizard. The wizard's steps are shared with its own journey (`calendar-helpers.ts`). | Q24's "reuses S3 to S5's journey helpers": one continuous story on one run's data, without a second copy of 250 lines. |
| C8 | **The calendar journeys set up their own source session through the API** (a far-future year, C3), with two semesters and two windows, and cancel any rollover a run left open. | The rollover moves from the active session: a journey can't depend on what another left active, and one run open at a time would block it. |

## Out of scope

- A public academic calendar page (Phase 3's public pages).
- A student's own "my windows" page, and any consumer of a window: registration, fees, score entry, hostel (their phases).
- Promotion, carry-forward, duration flags, SIWES status and ND completion in the rollover (Phases 4 and 5 register them as operations).
- A Dean's or HOD's own overrides (the results phase), and level-scoped windows (the pilot question).
- An institution time zone other than Lagos.
