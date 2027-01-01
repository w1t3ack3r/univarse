# Spec 0051: Phase 2's P2-S8, the training sandbox and the import monitor

**Status:** **Approved by the owner on 2027-01-01, all as written** (Q1 to Q24, the threat rows T53 to T55, ADR-044). The questions for the pilot institution wait for the owner's official meeting. **PR A is built** ([below](#pr-a-as-built); A1 to A9 approved 2027-01-01). **PR B is built** ([below](#pr-b-as-built); B1 to B18 approved 2027-01-01).
**Phase:** 2, slice **P2-S8** of [spec 0040](0040-phase-2-institution-setup.md) ("The console"), the phase's last.
**Builds on:**

- [spec 0025](0025-phase-1-control-plane.md) E17 (the sandbox) and E21 (the monitor), A2 (the console holds no tenant credential), A7 (two people for destructive actions);
- [spec 0034](0034-provisioning.md): provisioning's job and steps, and the computed go-live checklist;
- [spec 0038](0038-offboarding-and-purge.md): archiving, the purge, and the export's catalogue, which classifies every table and column;
- [spec 0039](0039-shards-and-migrations.md) Q7: pools, their capacity, and dedicated databases;
- [spec 0043](0043-import-framework.md) Q16 and [spec 0044](0044-staff.md) Q24: the platform's copy of each import's counts, and commits in batches;
- [spec 0030](0030-institution-billing.md) B15: a sandbox is never billed.

## Why

**The sandbox.** Publishing a curriculum, rolling a session over or importing 2,000 staff can't be practised on the real institution: published records never change, and a rollover runs once. Staff need somewhere that looks like their own institution, where a mistake costs nothing.

**The monitor.** Onboarding is mostly imports. Today UniVarse learns that one has failed when the institution calls.

## What exists today, and what the code showed

- **Provisioning makes an empty institution:** its key, roles, root unit, settings and institution-type profile. Nothing copies one institution's configuration to another, and no code reads one institution to write to another.
- **Nothing marks an institution as "not real".** Lists, notices, pool counts and go-live would treat a sandbox as a customer.
- **The database's own rules apply to a copy too:** a curriculum and a session must start as drafts and move one step at a time; nobody decides a stage of their own submission. A copy can't insert a published curriculum.
- **Closing an institution takes 60 days and two people,** because its data is real. A sandbox's isn't.
- **The monitor's table exists** (`platform_tenant_import`) and the worker fills it. Nothing reads it. Two things are missing:
  - **progress:** it holds no batch counts and no failure code, so a long commit shows only "committing";
  - **when the import last moved:** its `updated_at` is when the row was copied, not when the import changed, so a stuck import can't be told from a slow one.

## Decisions

### The sandbox: what it is

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q1 | **What S8 builds:** the sandbox (made, filled, marked, closed), its go-live item, and the import monitor. | The slice's own list (spec 0040). |
| Q2 | **A sandbox is an institution of its own kind.** `tenant` gains `kind` (`INSTITUTION` or `SANDBOX`) and `sandbox_of`. Both are set when it's created and **never change** (a trigger). Code asks for the kind, never for a name. (ADR-044) | It gets its own key, rows and addresses, so row-level security already keeps it apart. If the kind could change, a real institution could lose its protections (T55). |
| Q3 | **One open sandbox per institution,** at `<slug>-training`. Endings `-training` and `-training<n>` become reserved, so no real institution can take one. | Staff can guess the address and see what it is. |
| Q4 | **UniVarse staff make it, in the console:** `platform.tenant.provision`, with step-up, for an institution that's onboarding or active. Provisioning's own job runs it. Three steps replace the `template` step, in this order: `copy` (structure, lists, programmes, courses, settings), `people` (Q11), then `records` (curricula and sessions, which need people to approve them). | The same queue, resume and audit. An institution's own button can come later if they ask often. |
| Q5 | **It always goes in a shared pool,** even when its institution has a dedicated database, and it takes one of the pool's places. | A dedicated database is bought to keep real data apart. A sandbox has none. |

### What is copied

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q6 | **Copied:** the structure and its rules; the staff, programme and course lists; offices and governance bodies; programmes, courses and their links; the newest published curriculum of each active programme; the approval chain; the calendar's types, and the current and next sessions; settings; products; colour and logo. | What a person needs to recognise their own institution and practise Phase 2's work and Phase 3's. |
| Q7 | **Never copied:** accounts, staff, appointments, students, files, imports, audit, history, emails, payment connections and their secrets, the sender ID, the reply address and the letterhead. **Nor any free-text note, reason or description,** or who did something and when. | "Never a copy of real data" (E17). Free text is where a person's name would slip through. |
| Q8 | **Every table and column is classified, and a test holds it:** copied, pointed at the copy's own row, made up, or left out with its reason. A new column that isn't classified fails the build. | The export's catalogue already works this way. |
| Q9 | **The worker copies in two separate transactions:** it reads the institution under that institution's context, then writes the sandbox under the sandbox's. Every row gets a new id. This one file is the only place allowed to do it, and a test holds that. | Invariant 1 stays true: no transaction ever sees two institutions. |
| Q10 | **No database rule is relaxed.** Curricula and sessions are written as drafts and moved through their real steps, decided by the made-up office holders (Q11). | A way round the guards, even for a sandbox, would be a way round them. |

### The made-up data, and who signs in

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q11 | **Made-up staff:** a few in each department, with every office and committee filled, so that approvals have somebody to go to. Names come from a fixed list, staff numbers start with `TRN`, addresses end in `.invalid`, and none can sign in. Later phases add their own (applicants, students, fees). | `.invalid` can never belong to anyone. The same sandbox comes out the same each time, so tests can check it. |
| Q12 | **Real people practise with a separate account in the sandbox:** its own password and authenticator. The institution's IT Admin is invited first, then invites colleagues there, in any role. | The normal rules, with no shared logins and no switching from one institution to the other. **This means trainees' names and work addresses are real personal data,** the only such data a sandbox should hold. |
| Q13 | **Practice files for each importer,** made from the sandbox's own structure, with a few deliberate mistakes. The import page offers them, and asks people not to upload a real file. | Practising an import is the likeliest way for real data to get in. We can discourage it, not prevent it. |

### Keeping it apart from the real thing

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q14 | **Every page says so,** sign-in included: a fixed bar, "Training: nothing here is real", which can't be dismissed. Page titles and email subjects start with "Training". Not by colour alone. | T54. People keep both open at once. |
| Q15 | **What a sandbox can never do:**<ul><li>email anyone except people with an account there, and then only messages about that account;</li><li>send an SMS, or hold a live payment key;</li><li>request the full export;</li><li>hold more than 100 MB of documents.</li></ul>**A rule for later phases:** its documents carry a "TRAINING" mark and never pass verification. | A practice admission letter must never pass for a real one. |
| Q16 | **It isn't counted as a customer:** left out of institution lists and totals, notices, release rings and billing. It appears on its own institution's page. Maintenance notices still reach it. | The numbers UniVarse runs on stay true. |
| Q17 | **It follows its institution:** suspending or archiving the institution closes its sandbox too; resuming reopens it. | Otherwise a suspended institution would still have a working copy. |

### Renewing and closing

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q18 | **No reset in place.** "Replace" closes the old sandbox and makes a new one from today's configuration, at the next address (`-training2`). | Resetting would mean deleting an audit chain in place, which only a purge may do. |
| Q19 | **One person can close a sandbox, at once, and purge it without a second approval:** `platform.tenant.offboard`, step-up, and the host's purge command with its steps, ledger and certificate. Only when the kind is `SANDBOX`. An institution can't be purged while its sandbox remains. | The 60 days and the two people protect real data. **This narrows A7, for sandboxes only** (the owner's decision). The alternative was two people here as well. |

### Go-live

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q20 | **"Staff have practised" joins the go-live checklist, computed:** the sandbox is ready, and its administrator and at least one other person have signed in to it. It applies to institutions still onboarding. | Spec 0034 Q9: computed, never ticked. It shows people were there, not that they learned. **The alternative** was a training date recorded by hand, as the data agreement is. |

### The import monitor

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q21 | **An Imports page in the console,** and a section on each institution's page: what was imported, its state, rows created, already there, skipped and in error, batches done, and when it last moved. Filters by institution, kind and state. Sandboxes' imports are hidden unless asked for. `platform.tenant.read`. | That permission already means "no personal data". |
| Q22 | **The worker's copy gains** the batch counts, the failure's fixed code, and when the import itself last changed. Still never a row, a value or a file name. | What the page needs to show progress and say what went wrong. |
| Q23 | **Three groups:** *waiting for the institution* (columns to match, a preview to confirm), *working*, and *needs attention* (failed, or working with no change for 10 minutes). Failures and stuck imports from the last 7 days also appear in the console's inbox. | Most imports that look stuck are waiting for a person. Staff should see which. |
| Q24 | **The page only shows.** UniVarse staff can't cancel, retry or open an import. | The console holds no tenant credential (A2). The institution's own page has those actions. |

## Threats

| # | Threat | How | Defence |
| --- | --- | --- | --- |
| T53 | **Real data reaches the sandbox** | A new column copied by default; a name in a note; a secret carried across; the wrong institution read | Q7 to Q9: everything classified and tested; free text left out; planted names and secrets searched for in every sandbox table; the source comes from `sandbox_of`, never from a request |
| T54 | **The sandbox is taken for the real thing** | Real work entered in it; a practice letter shown to someone as genuine | Q13 to Q15: the bar, the titles, practice files, no outside email, the "TRAINING" mark and no verification |
| T55 | **A sandbox's looser rules reach a real institution** | The kind changed after creation; one person purging a real institution by this route | Q2's trigger; Q19 checked in the database as well as in the command; mutation tests on both |

## The API (`/api/platform/v1`)

| Route | Permission | Notes |
| --- | --- | --- |
| `POST /tenants/:id/sandbox` | `platform.tenant.provision` | Step-up, `Idempotency-Key`; 409 if one is open. Takes the administrator's details, sealed as spec 0034 Q7 does |
| `GET /tenants/:id/sandbox` | `platform.tenant.read` | Its state, address, steps, counts copied, and how many people have signed in |
| `POST /tenants/:id/sandbox/close` | `platform.tenant.offboard` | Step-up |
| `GET /imports`, `GET /tenants/:id/imports` | `platform.tenant.read` | Paged and filtered |

On the institution's side, the public profile gains `training: true`, and the import page gains its practice files.

## The data

- **Platform `tenant`:** `kind`, `sandbox_of`, a partial unique index (one open sandbox per institution), and the trigger that fixes both.
- **Platform `tenant_onboarding`:** when the sandbox's people first signed in, as counts and dates.
- **Platform `platform_tenant_import`:** `batches`, `batches_done`, `failure`, `changed_at`, `version`.
- **Tenant:** no new table.

Every change only adds, so the previous release keeps working.

## Acceptance criteria

**PR A, the import monitor:**

1. The worker's copy carries the batches, the failure code and the last change; a planted file name, value and error message appear nowhere on the platform side.
2. Each state lands in its group; an import with no change for 10 minutes is "needs attention", and one waiting for a person never is.
3. The page, the institution's section and the inbox agree; the filters and paging work with 1,000 imports.

**PR B, the sandbox and its copy:**

4. A sandbox of a full institution of each type (university, polytechnic, college of education) matches it, table by table, for everything Q6 names.
5. **Nothing from Q7 is in it:** names, addresses, notes and secrets planted in the institution are searched for in every sandbox table and not found. An unclassified column fails the test.
6. A copy stopped at any step resumes without duplicates. A failure leaves the institution untouched.
7. Nobody can change a kind, in the API or the database, as any role the apps use. The one-person purge refuses a real institution.
8. Suspending, resuming and archiving carry over; closing and replacing work; an institution can't be purged while its sandbox remains.
9. Neither side can read the other, through the API or the database.
10. The made-up staff fill every office and committee; none can sign in or be emailed. The copied curricula are published through their whole chain, decided by them.

**PR C, practising, and the screens:**

11. Each practice file imports, with exactly the mistakes it was given.
12. Each limit in Q15 holds on its own, and its test fails when the limit is removed.
13. The training bar is on every page, sign-in included.
14. The go-live item follows the facts, for an institution with no sandbox, an unused one and a used one.
15. **E2E, desktop and phone, with axe:** UniVarse staff make a sandbox; its administrator signs in, imports a practice file and publishes a curriculum; the console shows the import and the go-live item passing.

**Every PR:** each new route is in the sweep with its permission; unauthorised and cross-tenant cases are tested.

**After the release:**

16. **Released, deployed and checked on the stack by the owner:** make a sandbox, practise an import in it, watch it in the monitor, then close and purge it.

## The PRs

| PR | What | Size |
| --- | --- | --- |
| A | The import monitor (Q21 to Q24) | S |
| B | The sandbox: its kind, provisioning, the copy, the made-up staff, following its institution, closing and purging (Q2 to Q11, Q16 to Q19) | L |
| C | Signing in to practise, practice files, the limits, the training bar, the console's screens and the go-live item (Q12 to Q15, Q20) | M |

A is separate from the sandbox, so it can go first. **B isn't released without C:** until C's limits and training bar exist, a sandbox could be mistaken for the real institution.

## PR A, as built

What the code settled, beside Q21 to Q24. **Approved by the owner on 2027-01-01.** A3 goes past Q23's words.

| # | Decision | Why |
| --- | --- | --- |
| A1 | **Paused, not stuck:** an unfinished import at an institution that's suspended or closed, or whose database is in maintenance, shows as "Paused" and never as needing attention. | The worker doesn't touch those institutions, so nothing is wrong. Both read one list of states. |
| A2 | **An import moves when something in it changes** (its version), not when the worker picks it up or tries it again. An ended one last moved when it ended. | An import that crashes the worker each time would otherwise never show as stuck, and the clean-up after the retention would bring an old failure back. |
| A3 | **A stuck import stays in the inbox until it moves,** even past 7 days. Failures leave after 7 days, as Q23 says. | Leaving by its age would look like someone had dealt with it. |
| A4 | **Only a listed code is copied** (`IMPORT_FAILURES` in `@univarse/contracts`, held by a test to what the importers write). Anything else becomes "it failed", and the table's own check refuses a text that isn't shaped like a code. | A file's name or a value that reached that field by mistake stops there. |
| A5 | **Newest first, by when the import started.** | That never changes, so a page can't repeat or skip an import that moves meanwhile. |
| A6 | **One inbox item for each import,** for everyone with `platform.tenant.read` (every role has it). The Imports page keeps every failure under "Needs attention", with no time limit. | Nothing in the console marks a failure as dealt with; the institution starts it again. |
| A7 | **The console shows the worker's copy.** While the worker is down, working imports show as stuck after 10 minutes, and a change the institution makes isn't shown until it's back. It then copies every import the copy still holds as unfinished, however old the change. | The console holds no tenant credential (A2 of spec 0025). |
| A8 | **Failures copied before this release** say their reason wasn't recorded, unless the worker copies them again. | The old copy never held it. |
| A9 | **"Hidden unless asked for" (Q21), for sandboxes,** comes with PR B. | PR B brings their kind. |

## PR B, as built

What the code settled, beside Q2 to Q11 and Q16 to Q19. **B1 to B18 approved by the owner on 2027-01-01.** B4, B7 and B12 go past the decisions' words.

| # | Decision | Why |
| --- | --- | --- |
| B1 | **A sandbox's own record is a small platform table,** `tenant_sandbox`: what was copied (counts), who closed it and when, and when its sessions had ended. Each is written once. | "Its sessions have ended" also means nothing is still writing to it, which the purge needs to know. |
| B2 | **A sandbox goes straight to active** when it's built. | It has nothing to go live with. |
| B3 | **Its name is its institution's, with "(Training)".** The next one's address is `-training2`, then `-training3`; an address is never used again. | Lists, emails and the certificate then say what it is. |
| B4 | **The console's actions on an institution refuse a sandbox:** suspending it, its departure, going live, its agreement, its record. | It follows its institution (Q17). One changed on its own would drift from it. |
| B5 | **Suspending the institution suspends its active sandbox too, with the same reason.** One still being built stops at its next step, and can be resumed once the institution is back. | Q17, for every state a sandbox can be in. |
| B6 | **A sandbox whose sessions are still being ended doesn't hold up its institution's return.** It stays suspended until somebody resumes it, which they can a moment later; nothing resumes it automatically. | The real institution comes first. |
| B7 | **While the institution is leaving (offboarding), its sandbox stays open,** and closes in the same moment as the archive. No new one can be made then. | Its people still work there until the archive. |
| B8 | **Closing names the sandbox being closed,** and a sandbox still being built may be closed too. | A page left open can't close the next one by mistake. |
| B9 | **One that closes before it has a key is given one.** | A purge starts by destroying a key. Without one, the sandbox could never be purged, and nor could its institution. |
| B10 | **An idempotency key used for something else is refused,** not answered with that other thing. | Making an institution and making a sandbox share one table of keys. |
| B11 | **Equivalences are made in the `records` step,** with the curricula and sessions, and not in `copy`. | Each needs somebody to propose it and somebody to record the decision. |
| B12 | **A curriculum nobody in the sandbox can decide is left waiting in its review,** and counted. So is a record added to the institution between two steps: it's left out, and counted. | Q10: no rule is relaxed. The console can then say what didn't come across. |
| B13 | **Left out, beside Q7's list:** calendar overrides, accreditation records, and the edition of a regulator's document a course cites. | Overrides and accreditation are decisions about the real institution. The edition is free text. |
| B14 | **The made-up staff:** three in each academic unit and two in each other one, four in the Registry, and one more for each office, chair and secretary. Two of the Registry's prepare and record, and hold no office. | No stage of an approval falls to somebody who decided another. |
| B15 | **Usernames `TRN` and a number are kept for them,** so an administrator can't be given one. | A real person would take a made-up one's place. |
| B16 | **Nothing is ever sent to an address ending `.invalid`,** from any institution. | The made-up staff are ordinary accounts, so a later feature that emails staff would otherwise try. |
| B17 | **Incidents, announcements and release notes don't reach a sandbox;** maintenance notices do, when they reach its institution. | Q16. People work in both, and read them in the real one. |
| B18 | **The one-person purge still needs a written reason,** and its certificate says it was a training sandbox. | It's still a deletion, and the record should explain itself. |

## Not in S8

- Made-up applicants, students, fees and results: each arrives with its phase.
- Lessons or step-by-step guides (the help centre, E27).
- An institution making its own sandbox, or one person playing several made-up people.
- Dropping the old storage setting (spec 0050 Q7): it must come in the release after the one that carries S7.

## For the pilot's official meeting

- Who should practise first, and on which process?
- Would they rather record a training date than have it computed (Q20)?

## Docs this changes

With the approval: [08](../08-security.md) (T53 to T55), [18](../18-roadmap.md) and [19](../19-decision-log.md) (ADR-044). With the code:

[00](../00-glossary.md) (sandbox), [01](../01-product-brief.md), [03](../03-domain-model.md) (`tenant`), [05 §1](../05-modules-and-features.md), [06](../06-api-guidelines.md), [07](../07-data-and-database.md) (the copy), [12](../12-testing-strategy.md), and notes in specs 0034 (the steps and the checklist) and 0038 (the one-person purge).
