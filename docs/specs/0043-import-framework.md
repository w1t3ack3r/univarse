# Spec 0043: Phase 2's P2-S2, the import framework

**Status:** **Approved by the owner on 2026-11-30, all as written** (Q1 to Q18, ADR-040). **PR 0 merged** (#212; its decisions Q-01 to Q-04 approved by the owner on 2026-12-01). **PR A merged** (#215; Q-A1 approved 2026-12-01, Q-A2 to Q-A6 on 2026-12-02). **PR B merged** (#216; Q-B1 to Q-B7 approved by the owner on 2026-12-04). **Done (2026-12-04):** released as `95ab35e`, deployed, and criterion 13 checked on the stack by the owner (see "Done", below).
**Phase:** 2, slice **P2-S2** of [spec 0040](0040-phase-2-institution-setup.md) ("The import framework").
**Builds on:**

- [spec 0040](0040-phase-2-institution-setup.md) (approved 2026-11-26):
  - Q13, one generic import framework;
  - T42, a bulk import becoming the attack;
  - acceptance 2, a pilot institution's real spreadsheets importing **without code changes**.
- [spec 0042](0042-org-tree.md) (done 2026-11-30): the org tree, its rules and the use cases that write it. The first importer writes through them.
- [spec 0010](0010-file-uploads.md): uploads through a presigned slot, the scanner, magic bytes, and authenticated downloads.
- [ADR-037](../19-decision-log.md): `@zip.js/zip.js`, already a dependency, which can read a ZIP as well as write one.
- [spec 0038](0038-offboarding-and-purge.md) Q8: the platform's mirror of an institution's export, written by the worker. The import monitor's mirror copies it.
- [spec 0025](0025-phase-1-control-plane.md) E21: the console's import monitor ("progress and error counts, never rows"). Its screen is P2-S8; S2 writes what it will read.
- **The owner's synthetic pilot set (2026-11-26), kept locally.** Its structure sheet:
  - has title rows above the header;
  - has a faculty's name and code in one merged cell (`Faculty of … (SCI)`), spread down its departments;
  - has blank spacer rows;
  - has a department with no code yet;
  - puts the non-faculty units in their own block, with a dash for the faculty;
  - ends with a free-text note row.

  Its other files add a BOM and CRLF, several layouts in one workbook, `=SUM` rows, strike-through, a hidden legacy sheet, and conflicts to flag rather than fix. Its answer key is the importer's local test: 4 faculties, 20 departments (one without a code) and 2 non-faculty units.
- **The owner's decision (2026-11-30):** two P2-S1 follow-ups ship alongside S2 (Q18).

## Why

Every institution arrives with its structure, staff, programmes, courses and curricula in spreadsheets, typed by different offices over years. Typing them into UniVarse one at a time is weeks of work and a source of mistakes. Asking each institution to reshape its files into our template first is the same work in another place.

S2 builds the one engine every later import uses (staff, programmes, courses, curricula, then JAMB lists, legacy results and fee schedules):
- upload the file through the scanner;
- read it the way people actually keep spreadsheets;
- map its columns once, and reuse that mapping next time;
- see every row's outcome before anything is written;
- commit it in a way that can't half-happen or happen twice.

Its first importer is the org tree's, so the Registrar can bring in faculties, departments and units from the sheet they already have.

## What exists today

- **Uploads** ([spec 0010](0010-file-uploads.md)): `POST /files/uploads` reserves quota and returns a presigned POST; the worker sniffs magic bytes against an allowlist (PDF, PNG, JPEG), scans with ClamAV (fail-closed), and promotes clean bytes. Files are their uploader's. The limit is 5 MB; [08 §7](../08-security.md) already names "import file 20 MB `[CONFIG]`".
- **`@zip.js/zip.js` 2.24.0** (ADR-037) writes the institution's export. **No XML parser** is a dependency.
- **The org tree** (spec 0042): `OrgUnitsService` creates units with every rule (types, "may contain", codes and their reservations, the deferred tree check, history, audit).
- **[03](../03-domain-model.md)** plans `ImportJob` (type, file, status `UPLOADED`→`DONE`/`FAILED`, totals, error report); **[05](../05-modules-and-features.md) §1** asks for a template download, async validation, a preview, a row-level error report, idempotent re-upload, and 50,000 rows in under 5 minutes; **[06 §8](../06-api-guidelines.md)** sketches `POST /api/v1/imports` → 202; **[06 §7](../06-api-guidelines.md)** limits export and import to 10 an hour per user.
- **The export mirror** (spec 0038): the worker copies an export's state and counts to the platform, never its content.

## Decisions (approved)

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q1 | **What S2 builds:** the engine, the org-units importer, the institution's import screens, and the platform mirror of each import's counts. **Not:** the other importers (each comes with its own slice: staff in S3, programmes and courses in S4, curricula in S5), the console's monitor screen (S8), or reading Word documents (Q3). | One engine proved end to end by one real importer, before four more depend on it. |
| Q2 | **Files: CSV and XLSX only.**<ul><li>**CSV** in UTF-8, with or without a BOM, any line ending, comma-separated. Anything that isn't valid UTF-8 is refused with "Save it as CSV UTF-8" (Excel's own wording).</li><li>**XLSX** (an Office Open XML workbook). Refused: `.xls`, `.xlsm` and `.xlsb` (macros, binary), `.ods`, and an XLSX holding a macro part.</li><li>**Up to 20 MB** (`IMPORT_MAX_BYTES`, [08 §7](../08-security.md)'s `[CONFIG]`), and **a row limit per importer**: 5,000 for org units (the institution's unit limit, spec 0042 Q3), 50,000 by default.</li></ul> | What registries export and save. Old binary formats and macro workbooks are where spreadsheet attacks live, and every office can save as XLSX or CSV. |
| Q3 | **Word documents aren't read.** A curriculum held only in a Word table (as the pilot set's handbook extract) is copied into a spreadsheet first. S5 revisits this if real pilot files need it. | Word tables have no reliable structure to map, and the file type adds parser risk for one case. |
| Q4 | **The file is checked before it's read, and read safely** (T42, ADR-040):<ul><li>**through the existing upload path**, with CSV and XLSX added to the allowlist **for import uploads only**: the type check, the scanner, then the importer. An XLSX must be a ZIP whose content types name a workbook. A CSV, which has no magic bytes, must be UTF-8 text with no NUL byte;</li><li>**XLSX through our own small reader:** zip.js (already pinned) for the archive, and one new XML parser, `sax`;</li><li>**the ZIP's limits are checked before inflating:** at most 1,000 entries, 200 MB uncompressed in all, and a compression ratio of 100:1;</li><li>**any `DOCTYPE` is refused, and nothing outside the workbook is fetched;**</li><li>**formulas are never evaluated:** a formula cell is read by the value Excel saved with it, and one without a saved value reads as empty, with a warning.</li></ul> | A spreadsheet is a ZIP of XML: zip bombs and XML entity attacks are the known routes, and a full spreadsheet library brings far more code than reading cells needs. |
| Q5 | **Messy spreadsheets are read as people keep them:**<ul><li>**sheets:** every sheet is listed; hidden ones are marked and never chosen unless the person picks one;</li><li>**the header row** is suggested (the first of the top 20 rows matching the importer's field names) and confirmed or changed by the person;</li><li>**a merged cell's value fills its whole range**, so a faculty merged down its departments belongs to each of them;</li><li>**blank rows are skipped;**</li><li>**"none" markers** (`—`, `–`, `-`, `N/A`, `Nil`, `None`, alone in a cell) read as empty;</li><li>**a row without the importer's key field** (for org units, a name) isn't data: a title, a note or a total row. It's skipped and listed with why.</li></ul>**Nothing is dropped silently:** every source row appears in the preview, as created, already there, skipped (with why) or in error. | The pilot set has every one of these. "Without code changes" means the reader copes, and the person sees what it decided. |
| Q6 | **Columns are mapped by the person, once, and the mapping is kept.**<ul><li>For each of the importer's fields, the person picks a column (or none). The screen suggests columns from header names and the importer's synonyms.</li><li>**A fixed set of clean-ups per field**, chosen from a list, never typed as code: trim and collapse spaces, upper-case, split "Name (CODE)" into a name and a code, and tidy a code (`CSC-101`, `csc  101` → `CSC101`).</li><li>**Value maps:** a cell value to the value meant (for example a faculty spelt two ways).</li><li>**A mapping is saved per institution and importer**, and applied automatically to a new file whose headers match. It can be changed before each preview.</li></ul>No formulas or scripts in a mapping. | This is what lets one institution's own sheets import without a code change, and the second import of the term take seconds. |
| Q7 | **The org tree reads two layouts:**<ul><li>**a list:** one unit per row, with its parent named by code or by name;</li><li>**levels:** one column per level (as the pilot's sheet: a faculty column and a department column). Each row is a path; each level column has a type, and a cell is a unit at that level under the cell to its left. A level's code comes from its own code column, or from the cell itself ("Name (CODE)").</li></ul>Parents named in the file, or already in the tree, may come in any order. | The two shapes registries use. A levels sheet never lists faculties as rows of their own, so the importer creates them from the column. |
| Q8 | **A new unit's type comes from, in order:**<ol><li>a mapped type column (a type's name or key, ignoring case);</li><li>the unit's name, when it starts with a type's name ("Directorate of …", "Centre for …");</li><li>the level's type (Q7), or for a list, the importer's default chosen in the mapping.</li></ol>The preview shows each row's type and where it came from. The tree's rules (what may contain what, the limits, the code format and reservations) are checked as the Structure page checks them; a failure is that row's error. | The pilot's General Studies and Entrepreneurship units sit in a department column but are a directorate and a centre. |
| Q9 | **Matching, so a re-import changes nothing:**<ul><li>a row with a code matches the unit holding that code (or once holding it);</li><li>a row without one matches a unit of the same name under the same parent, ignoring case and spacing;</li><li>**a match is "already there". The import never renames, moves, retypes or re-codes an existing unit.** Differences are warnings ("named Computer Science in UniVarse", "sits under Faculty of Engineering in UniVarse"). Those changes are made on the Structure page, where they're dated, scoped and stepped up.</li></ul>**The same file imported before** (by its SHA-256, for the same importer) shows a notice with the earlier import's date. It isn't refused. | Idempotent by content, as [05 §1](../05-modules-and-features.md) asks ("re-uploading the same file is idempotent"), and an import can't quietly restructure the institution (T41). |
| Q10 | **Commit:**<ul><li>only from a preview;</li><li>with **no rows in error**, or the person's explicit choice to **skip the rows in error and the rows that depend on them** (counted in the confirmation);</li><li>with **one "Takes effect" date** for the import, never later than today (spec 0042's rule);</li><li>with **step-up** and an `Idempotency-Key`;</li><li>**through the same use case as the screen**, never around it: each unit is created by `OrgUnitsService`, with its rules, history and audit (`org.unit.created`, marked with the import's id).</li></ul> | Bulk creation is a bigger change than one unit, so it's confirmed once with step-up. Writing through the use case means an importer can't break a rule the screen keeps. |
| Q11 | **Two ways to commit, chosen by the importer:**<ul><li>**all at once** (org units): one transaction; a failure leaves nothing written;</li><li>**in batches** (staff and later): each batch is a transaction that also marks its rows done, so a restart resumes at the first row not done and never writes one twice.</li></ul>**One commit per importer per institution at a time** (an advisory lock); a commit runs in the worker under a lease, as the file scan does. | A half-built tree is worse than none, and 5,000 units fit one transaction. 50,000 staff don't, and must survive a worker restart. |
| Q12 | **Checked again at commit:** inside the commit, every row is validated against the data as it is then. If a row now fails (someone added a unit with that code meanwhile), an all-at-once commit is rolled back and the import goes back to its preview with the new errors. A batched one stops before that batch. | The preview may be hours old; what's written must be right at the moment it's written. |
| Q13 | **Who can do what:**<ul><li>**using an importer needs the permission its records need** (org units: `org.unit.manage`). Each row is checked against the person's scope on its parent, as the Structure page checks it; a row outside it is an error ("not in your part of the structure");</li><li>**an import is seen by its creator, and by anyone holding the importer's permission across the institution;**</li><li>**no new permission.**</li></ul> | The importer is a faster way to do what the person may already do, never a way round it. |
| Q14 | **What's kept, and for how long:**<ul><li>the file and the staged rows are deleted **30 days after the import ends** (done, cancelled or expired; `IMPORT_RETENTION_DAYS` `[CONFIG]`). A file with several imports goes with the last of them ([spec 0047](0047-programmes-and-courses.md) C8);</li><li>an import left unfinished **expires after 7 days**;</li><li>the import's record (who, when, the importer, its counts and state) is kept, as audit is.</li></ul> | Staged rows are a copy of the institution's data. For staff they're personal data (NDPA's storage limitation), so they're not kept longer than the job needs. |
| Q15 | **Values never reach logs, errors or traces** (T42):<ul><li>a row's problem is a fixed code and a row number, and the message is built from the code on screen;</li><li>the worker logs only ids and counts;</li><li>**the error report** is a CSV the person downloads (audited). It holds the rows in error with their values and messages, and **every cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return is written with a leading `'`**, so it can't run as a formula when reopened.</li></ul> | The report is the institution's own data, for the person fixing it; logs and traces are seen by others. |
| Q16 | **The platform mirror** (E21): for each import, its importer, state, dates and counts (rows, created, already there, skipped, in error), copied by the worker as the export mirror is. **Never a row, a value or the file's name.** P2-S8 builds the console's screen on it, and adds the batches, the fixed failure code and when the import last changed ([spec 0051](0051-training-sandbox-and-import-monitor.md) Q22). | The console helps with onboarding without seeing the institution's data. |
| Q17 | **Products (ADR-020):**<ul><li>the engine is Core's;</li><li>an importer is defined by the module that owns its records: its fields, synonyms, checks, and the use case it commits through;</li><li>the engine never reads or writes another product's tables;</li><li>reading, checking and committing run on the worker's import queue at low concurrency, never on the request path.</li></ul> | A heavy import can't slow the screens, and a later product adds its importer without touching the engine. |
| Q18 | **The two P2-S1 follow-ups** (owner, 2026-11-30):<ul><li>**PR 0, before the engine:**<ul><li>the code stops using `org_unit`'s old `kind`, `type` and `status`, and their migration gives them defaults;</li><li>a data fix corrects the invalid codes left in development databases by old test runs;</li><li>the two `NOT VALID` code checks are validated (spec 0042 Q16, Q-A10).</li></ul>**Step 2** drops the columns and their enums once both of the stack's rollback releases are PR 0's or later, about two releases on.</li><li>**In PR B:** the workspace top bar's height becomes a shared token, and the Structure panel's `top: 96px` uses it.</li></ul> | As decided. The import screens are the next panel to stay in view beside a long list. |

## ADR-040 (accepted): spreadsheets are read by our own XLSX reader, on zip.js and sax

- **Context:** S2 reads XLSX from institutions' staff. The common libraries (SheetJS, ExcelJS) read and write every feature, formulas included, and bring a large dependency tree. SheetJS's npm releases are no longer maintained there.
- **Decision:** a reader of what an import needs, in the API's import module:
  - the workbook's sheets, and which are hidden;
  - the shared strings, and cells as text, numbers, dates and booleans;
  - merged ranges;
  - a formula's saved value, never the formula;
  - strike-through, for importers that treat it as "retired" (courses, S4).

  It's built on `@zip.js/zip.js` (already pinned, ADR-037) and **`sax`** (1.6.x), pinned exactly:
  - a streaming XML parser with no dependencies;
  - BlueOak-1.0.0, on the licence allowlist;
  - maintained, with its last release in July 2026;
  - run in strict mode.

  `saxes` was considered: it has a dependency, and no release since 2022. **Limits:** entries, uncompressed size and ratio checked from the central directory before anything is inflated; a `DOCTYPE` is refused; external parts are never fetched; a `vbaProject` part refuses the file.
- **Consequences:**
  - a few hundred lines we own and test, with fixtures for every messiness in the pilot set, and the bomb and entity cases;
  - one new dependency, `sax`, reviewed and pinned.
  - **CSV is read by our own RFC 4180 parser:** quotes, escaped quotes, embedded line breaks, BOM, CRLF.

## The flow

1. **Start:**
   1. The person chooses an importer (Structure → "Import units", or Imports → "Import units"). UniVarse's template for it can be downloaded (Q-B1).
   2. They upload the file through the scanner.
   3. `POST /imports` creates the import (`READING`).
2. **Read:** the worker reads the file into staged rows, as the cells say, row by row with each row's number, 5,000 to a transaction. A read that stops part-way clears what it staged and starts again. Then `MAPPING`.
3. **Map:**
   1. The person chooses the sheet, confirms the header row, and maps columns (applying a saved mapping when the headers match).
   2. For org units, they also choose the layout and each level's type.
   3. `PUT /imports/{id}/mapping`. Then `VALIDATING`.
4. **Check:**
   - the worker applies the clean-ups and value maps;
   - it decides each row's outcome (create, already there, skipped, error) with codes and warnings, against the current tree;
   - it writes the outcomes 5,000 rows to a transaction, and one that stops part-way is done again;
   - then `PREVIEW_READY`.
5. **Preview:**
   - counts, and every row with its outcome, its type and messages, filterable;
   - the error report to download;
   - the person may change the mapping and check again.
6. **Commit:**
   1. The person chooses the date, confirms the counts (and whether to skip rows in error), and steps up. Then `COMMITTING`.
   2. The worker re-validates and writes. The import ends `DONE` with its counts, or goes back to `PREVIEW_READY` with new errors (Q12).
7. **Afterwards:** "See them in the Structure". Cancelled or expired imports end `CANCELLED` or `EXPIRED`; the file and staged rows go after the retention (Q14).

**States:** `READING` → `MAPPING` (or straight to `VALIDATING` for the template filled in, Q-B2) → `VALIDATING` → `PREVIEW_READY` → `COMMITTING` → `DONE`. Each of the first five may also end `FAILED` (with a code) or `CANCELLED`, and `READING` to `PREVIEW_READY` may end `EXPIRED`. [03](../03-domain-model.md)'s planned states grow to these.

## The API (Core)

| Route | Permission | What it does |
| --- | --- | --- |
| `GET /api/v1/importers` | signed in | The importers the caller may use, with their fields and synonyms. |
| `GET /api/v1/importers/{key}/template` | the importer's | UniVarse's workbook for the institution (Q-B1), or `?format=csv` for the headings alone. |
| `POST /api/v1/imports` | the importer's | `{ importer, fileId }`; the file must be the caller's, clean, and an import upload. 202 with the import. |
| `GET /api/v1/imports`, `GET /api/v1/imports/{id}` | the importer's (Q13) | The caller's imports (or all, with the importer's permission across the institution); one with its state, counts and mapping. |
| `GET /api/v1/imports/{id}/sheets` | the importer's | The sheets (with "hidden") and the first 50 rows of the chosen one, for the mapping screen. |
| `PUT /api/v1/imports/{id}/mapping` | the importer's | Sheet, header row, columns, clean-ups, value maps, layout; `If-Match`; optionally saved as the institution's mapping. |
| `GET /api/v1/imports/{id}/rows` | the importer's | The preview's rows, by outcome, cursor-paged. |
| `GET /api/v1/imports/{id}/report` | the importer's | The error report (CSV, Q15); audited. |
| `POST /api/v1/imports/{id}/commit` | the importer's, step-up | `{ takesEffect, skipRowsInError }`, `Idempotency-Key`, `If-Match`. 202. |
| `POST /api/v1/imports/{id}/cancel` | the importer's | Any state before `COMMITTING`. |
| `GET /api/v1/import-mappings`, `DELETE /api/v1/import-mappings/{id}` | the importer's | The institution's saved mappings. |

Every route declares `@Product('CORE')` and its permission. Out of scope or another person's import answers 404. Rate limit: `import`, 30 an hour per user ([06 §7](../06-api-guidelines.md)), on `POST /imports` and the commit. It was `export/import`, 10 an hour, until [spec 0047](0047-programmes-and-courses.md) C10 raised it.

## The data (tenant, forced RLS)

- **`import_job`:** importer, file, its SHA-256, state, mapping (JSON), counts, creator, dates, lease, version.
- **`import_row`:** the import, the source row's number and sheet, its cells as read (JSON), its outcome, its codes and warnings, the record it created (once committed). Deleted with the retention (Q14).
- **`import_mapping`:** importer, name, the header signature it applies to, the mapping (JSON), who saved it and when.
- **Platform:** `import_mirror` (Q16).

Each is in the export catalogue, deleted by the purge, covered by the isolation sweep, and checked by `pnpm rls:check`. `import_row` is classified with the data it holds: for org units, institutional; for staff (S3), personal.

## Threats

No new rows. **T42 (a bulk import becomes the attack)** takes effect here:
- **the file:** the scanner, magic bytes, CSV and XLSX for import uploads only, macro workbooks refused, ZIP limits before inflating, no `DOCTYPE`, formulas never evaluated (Q2, Q4);
- **the volume:** row limits per importer, the rate limit, and one commit per importer at a time (Q2, Q11);
- **the values:** never in logs, errors or traces; the error report neutralises formulas (Q15);
- **the console:** counts only (Q16);
- **mass account creation** is S3's: staff are imported `PENDING_ACTIVATION` with invites, and S2's engine gives the importer a step-up commit and a preview to make it on.

**T41 (authority widening through the structure):** an import only creates units. It can't move, retype or re-code one (Q9), and each row is checked against the person's scope (Q13).

## Acceptance criteria

1. **The reader** (Q2, Q4, Q5), as unit tests with fixtures built in the tests (the pilot set stays local):
   - title rows, a merged cell spread down its range, blank rows, none markers, a BOM, CRLF, a formula's saved value, a hidden sheet;
   - each read as Q5 says;
   - a ZIP bomb, too many entries, a `DOCTYPE`, a `vbaProject` part, non-UTF-8 CSV, `.xls` bytes named `.xlsx`: each refused with its code.
   - Mutation-checked.
2. **The mapping** (Q6): each clean-up and a value map as pure functions; a saved mapping applied to a file with the same headers and not to one without.
3. **The org-units importer** (Q7 to Q9):
   - both layouts;
   - types from a column, from a name, and from a level;
   - parents in any order;
   - a match by code and by name, with its warnings;
   - every tree rule's failure as a row error;
   - a row outside the person's scope as an error;
   - **re-importing the same file creates nothing.**
4. **The commit** (Q10 to Q12), integration tests against the real database:
   - all at once, or nothing;
   - with skipped rows and their dependants;
   - a change between preview and commit sends it back to the preview;
   - two commits at once: one waits;
   - step-up, `Idempotency-Key` and `If-Match` enforced;
   - the units, their history and audit exactly as the Structure page makes them.
5. **Batched commits** (Q11), with a test-only importer: a worker killed mid-commit resumes at the first row not done and writes no row twice.
6. **Isolation and permissions:**
   - a cross-tenant test for each new table;
   - every route in the route sweep with its permission;
   - another person's import is 404;
   - `pnpm rls:check` passes.
7. **No values outside the data** (Q15):
   - a test feeds a row with a marker value through every failure, and asserts it appears in no log line, error response or span attribute;
   - the error report neutralises each formula prefix.
8. **The mirror** (Q16): counts and states only, written by the worker; a test asserts the platform row holds no file name or value.
9. **Speed** ([05 §1](../05-modules-and-features.md)): reading and checking 50,000 rows with the test-only importer takes under 5 minutes on the CI runner.
10. **PR 0** (Q18):
    - the code no longer reads or writes the old columns;
    - the migration gives them defaults;
    - the two code checks are validated;
    - a rollback to the P2-S1 release still reads every unit.
11. **The screens** (PR B, through `/impeccable` with `--target apps/web`):
    - Imports (list and new);
    - the mapping step, with sheets, header row, columns, clean-ups, levels and types;
    - the preview with filters, the report and the commit with step-up;
    - progress, and the result linked to the Structure;
    - "Import units" from the Structure page;
    - the top-bar token.

    E2E on desktop and phone with axe, using a levels-layout XLSX and a list-layout CSV built by the test.
12. **Met locally on 2026-12-17** (counts only): 4 faculties, 20 departments (one uncoded), General Studies a directorate and Entrepreneurship a centre, the note rows skipped. **Locally, not in CI:** the pilot set's structure sheet imports into a fresh institution as its answer key says (4 faculties, 20 departments with one uncoded, General Studies as a directorate and Entrepreneurship as a centre under the institution; the note row skipped). The result is reported in the PR.
13. Released, deployed and checked on the stack by the owner: in `demo-uni`, import a small structure sheet in the levels layout; see the preview, commit, and find the units on the Structure page; import the same file again and see nothing new.

## The PRs

- **PR 0, the old columns' first step** (Q18): code, migration, data fix, validation, tests, docs.
- **PR A, the engine and the org-units importer:**
  - the migrations (`import_job`, `import_row`, `import_mapping`, the platform's `import_mirror`), grants and RLS;
  - the CSV and XLSX readers (ADR-040);
  - the mapping's clean-ups in `packages/domain`;
  - the engine (states, the queue, leases, both commit modes, retention and expiry);
  - the org-units importer through `OrgUnitsService`;
  - the routes, the contract and `contracts:gen`;
  - the upload allowlist for imports;
  - the mirror;
  - the export catalogue, the purge and the isolation sweep;
  - the tests and the docs.
- **PR B, the screens:** Imports, the mapping, the preview and the commit, through `/impeccable`; "Import units" on the Structure page; the top-bar token; E2E and axe. With them, UniVarse's own template, recognised on upload (Q-B1, Q-B2).

## PR 0: what was built

- **The code no longer reads or writes `org_unit`'s old `kind`, `type` and `status`.**
  - The schema marks them `@ignore`, so they're kept in the schema for the later migration that drops them, but they're absent from the generated client.
  - `legacyColumns` is gone from `packages/domain`.
  - The service, the seed, the institution's root, the test helper and the E2E clean-up no longer set them.
  - **The institution's export** no longer carries them: they're classed as plumbing, since they hold only defaults now.
- **The migration** (`20261130120000_org_unit_legacy_step1`):
  - gives `kind` and `type` defaults (`ACADEMIC`, `UNIT`; `status` already had `ACTIVE`);
  - clears a code that isn't in the format, or that has no reservation of its own and can't be given one. This applies only to an unlocked unit;
  - validates `org_unit_code_check` and `org_unit_code_reserved_fkey`.
  - It lifts `FORCE` row-level security for its fix and puts it back, as the org tree's migration did.
- **On the development database:** none of the platform's institutions had a unit the fix would touch (3 institutions in pool 01, 97 units). The migration applied, and both checks validated against every row.
- **Tests:**
  - `org.int.spec.ts` gains "the old columns' first contract step": units created by the API hold, in every old column, a value the earlier client knows, and both checks are validated;
  - the org, purge, profiles, provisioning, export and route-sweep integration suites pass, as do the database's isolation sweeps;
  - the route sweep's two file cases need ClamAV, and run in CI.
- **Rollback:** neither the P2-S1 release (`0460be6`) nor the one before it (`e94e732`) reads the old columns except as part of the whole row, so the defaults keep a rollback working.

### Decisions made while building PR 0 (approved by the owner on 2026-12-01)

| # | Decision | Why |
| --- | --- | --- |
| Q-01 | **`@ignore` in the schema, rather than removing the three fields.** | The schema still describes the database, and the drop stays a migration of its own (Step 2). |
| Q-02 | **Plain defaults, not values that follow each unit** (a new root's old `type` is `UNIT`, not `INSTITUTION`). | Neither image a rollback can run reads them beyond loading the row, so any valid value works. A trigger keeping them in step would be code to remove again in Step 2. |
| Q-03 | **The migration clears a code the checks refuse, rather than failing.** It applies only to an unlocked unit, and it touches no row on the stack. | Old test leftovers mustn't block a developer's `db:migrate`; no unit's code is locked before Phase 3. |
| Q-04 | **The export drops the three columns now, not at Step 2.** | Since Step 1 they hold defaults, not the institution's data; exporting them would suggest a meaning they no longer have. |

## PR A: what was built

- **The pure pieces** (`packages/domain/src/imports/`):
  - `cells.ts`: none markers, the clean-ups, value maps, the header row's suggestion and a mapping's header signature (Q5, Q6);
  - `org-plan.ts`: the org importer's plan (Q7 to Q9, Q13). Both layouts; types from a column, a name or a level; matching by code or by name, never changing what exists; the tree's rules and the person's scope as row errors; dependants of a failed unit failed too; parents first.
  - 19 unit tests, and a mutation check (14 mutants, all caught).
- **The readers** (`apps/api/src/modules/imports/read/`, ADR-040):
  - **CSV:** RFC 4180, strict UTF-8.
  - **XLSX:** `zip.js` and `sax` 1.6.1 (pinned, with `@types/sax` 1.2.7 for its types).
    - The archive's limits are checked before inflating; each entry is capped at its declared size, and all of them at 200 MB.
    - Refused: encryption, macros, a `DOCTYPE`.
    - Read: sheets and their hidden flag, shared strings without phonetic guides, dates, a formula's saved value (never run), strike-through, and vertical merges (Q-A1).
  - 11 tests, with every workbook built by the test. Mutation check: 18 mutants, all caught.
  - **Locally, against the owner's pilot structure sheet:** 4 faculties, 20 departments (one without a code), General Studies as a directorate and Entrepreneurship as a centre under the institution, the note and heading rows skipped (acceptance 12).
- **Uploads for imports:** `purpose: 'import'` takes CSV or XLSX up to 20 MB, marks the file as an import's, and the scan checks its bytes against the import types. Documents are unchanged, and an import's file isn't listed among them.
- **The data:** `import_job`, `import_row`, `import_mapping` (forced RLS, tenant-scoped keys, column grants, a trigger keeping the steps in order) and the platform's `platform_tenant_import`. A `commit_problem` column says why a commit went back to its preview.
- **The engine:**
  - `ImporterRegistry`: importers are registered by the modules that own them;
  - `ImportsService`: the request path;
  - `ImportRunner`: the worker, every `IMPORT_INTERVAL_MS` (2 s), one import at a time under a Postgres lease. A batched commit takes turns with the other imports ([spec 0044](0044-staff.md) F1). It reads, checks, commits all at once after re-checking every row (Q12), expires, deletes rows and files after retention, and mirrors.
  - `OrgUnitsImporter`, in the org module, commits through `OrgUnitService.createWithin`, the Structure page's own create moved into a method that runs inside the caller's transaction.
- **The API:** 13 routes (the table above), the contract, words for every code, and `IMPORT_NOTE_MESSAGES` for the row notes (the report and the screens build messages from codes). `contracts:gen`.
- **Everywhere a tenant table must appear:**
  - the export: `import_job` and `import_mapping`, with `import_row` left out as plumbing (a staged copy, deleted after 30 days);
  - the purge, with the platform mirror among its platform tables;
  - the test clean-up (`imp-` added), the isolation sweep, the route sweep (every route, legitimate and with tenant hints, and each path parameter's 404), and the OpenAPI document's tests.
- **Integration tests** (`imports.int.spec.ts`), against the real database and storage:
  - the whole flow, end to end;
  - commits: skipped errors, step-up, one at a time, a replayed key, data changed under the preview;
  - who sees what: scope, another registrar, a lecturer, another institution;
  - formulas neutralised in the report, no value in the logs, expiry and retention.
  - Mutation check: 6 mutants, all caught.
- **Not in PR A:** the batched commit and the 50,000-row speed test (Q-A4), and the screens (PR B).

### Decisions made while building PR A (Q-A1 approved by the owner on 2026-12-01, Q-A2 to Q-A6 on 2026-12-02)

| # | Decision | Why |
| --- | --- | --- |
| Q-A1 | **Merged cells fill down a column only.** A merge across columns is a title or a note, and its value stays in its first cell. *Approved by the owner on 2026-12-01.* | The pilot's title and note rows are merged across every column; filling them across would make a note a unit. |
| Q-A2 | **An XLSX is held to the scanner's limits too:** each part 25 MB unpacked, 100 MB in all (ClamAV's `MaxFileSize` and `MaxScanSize`, fail-closed). | Enough for 5,000 units; S3's 50,000 staff may need them raised, which S3 will measure. |
| Q-A3 | **The worker acts as the person who committed:** their grants as they are at the commit, and the MFA and step-up their commit request passed, at the moment the API accepted it. The check uses the creator's grants for scope. | The write happens on the worker, but it's still that person's change, checked against their scope. |
| Q-A4 | **The batched commit, and its 50,000-row speed test, come with their first importer** (S3's staff). PR A builds the all-at-once commit, which the org tree uses. The importer interface already declares both modes. | Building a batch mode for a test-only importer would design it without its real consumer. Acceptance 5 and 9 move to S3. |
| Q-A5 | **The import routes are for a signed-in person, and the use case decides by the importer's permission** (not usable, or not theirs to see: 404). The commit asks for step-up on the route and MFA in the use case. | An import's permission is its importer's (Q13: no new permission), so no route can name one fixed permission. |
| Q-A6 | **The sweep's file fixtures are written as the database client,** with the file already clean. | The scan is spec 0010's and already tested; the import's tests start from a clean file. |

**Closed in S3** ([spec 0044](0044-staff.md) PR B): Q-A4's batched commit and its 50,000-row test (acceptance 5 and 9: 50,000 staff rows read in 11.8 s and checked in 9.1 s locally). Q-A2's measurement: such a workbook as Excel saves it needs 14.1 MiB a part at most, so the limits stay. Q-A3 is refined for batched imports by spec 0044 Q25: each batch re-checks the committer as they are then.

## PR B: what was built

- **The UniVarse template (Q-B1, Q-B2):**
  - `GET /importers/{key}/template` answers UniVarse's own workbook for the institution, written by our own small XLSX writer (`xlsx-write.ts`, on zip.js: inline strings only, never a formula). `?format=csv` gives the headings alone, as before.
  - The workbook's sheets:
    - **Units:** the headings, frozen, with the Type column a drop-down of the institution's types.
    - **How to fill this in:** the instructions and an example in the institution's own types.
    - **Unit types:** each type and what it may contain.
    - **Units already in UniVarse:** the units the person may see, for "Sits under".
  - A file with a visible sheet headed in row 1 exactly as the template is checked straight after reading, with the template's own mapping. The import guard allows `READING` → `VALIDATING` (migration `20261202120000_import_template`, expand only); the view's `mapping.fromTemplate` says so, and `import.read`'s audit records it.
- **The domain (Q-B3):** the list layout's default type is optional. Without one, a row whose type neither its column nor its name gives is in error (`import.org.type_missing`).
- **The screens** (`apps/web/src/app/(workspace)/workspace/imports`, through `/impeccable`: the owner locked "the bridge"):
  - **Imports:** recent imports, and "Import units".
  - **A new import:** the template card, and the drop zone (upload, then the virus check).
  - **One import, following its state:** the bridge (match columns: the file's columns joined by connector lines to UniVarse's fields, the levels layout, a saved matching applied and saving one), the check (filters by outcome, every row with why, the report, the add with its day and a step-up), done, and the ended states.
  - **On the Structure page:** "Import units". The nav's "Imports".
  - **The top-bar height token (Q18):** `--ws-top-h`; the Structure panel and the add card sit under the top bar by it.
- **Links:** `importerTemplateUrl` and `importReportUrl` in the API client (only a key or a UUID makes a URL).
- **Tests:**
  - the writer read back by our reader, recognition, and the type-missing outcome (mutation-checked: 6 of 6 caught);
  - the integration test (download, fill in, upload, straight to the check; the guard still refuses a skipped step; a lecturer gets 404);
  - E2E on desktop and phone with axe (the template filled in and added after a step-up; a sheet of their own matched on the bridge; a lecturer has no Imports). The E2E needs ClamAV: uploads are scanned.

### Decisions made while building PR B (approved by the owner on 2026-12-04)

| # | Decision | Why |
| --- | --- | --- |
| Q-B1 | **UniVarse's template is a workbook made for the institution** (four sheets, above), the default download; the CSV of headings stays. It lists only the units the person may see. | The owner asked for a sheet of UniVarse's own for IT Admins to fill in, instead of a random messy one (2026-12-02). Their own types in a drop-down keep the Type column clean. |
| Q-B2 | **A file headed exactly as the template is recognised and checked without the mapping step**, with the template's mapping (case and spacing aside; the headings in order). The person can still match the columns themselves. Messy sheets go through the bridge as before. | "Works perfectly with UniVarse": the template needs no matching, and a reordered or renamed heading is no longer the template. |
| Q-B3 | **The template never gives a row a default type:** a row without one is in error and says so. The bridge offers the same choice ("Show the row as one to fix", or a type). | A silent default would turn a forgotten Type into a wrong unit. |
| Q-B4 | **The bridge applies the fixed clean-ups itself** (names and parents: collapse spaces; codes: tidy), guesses the first matching from the headings (the importer's synonyms), and doesn't offer value maps yet. The API takes both. | The pilot's sheets need no value map for units; value maps come with the first importer whose values need one (S3's staff). |
| Q-B5 | **The nav's "Imports" needs `org.unit.manage`,** the only importer's permission today. The page lists recent imports: the person's own, and everyone's for an importer they hold across the institution (Q13). | No new permission (Q13). The next importer adds its own. |
| Q-B6 | **Rows in error hold the add until the person chooses to leave them out**, and the report of those rows downloads from the add card. | Q10's choice made visible where the decision is taken. |
| Q-B7 | **The top bar's height is a token** (`--ws-top-h`: 68px on a phone, 80px from 900px, as the bar's minimum height); sticky panels sit under it by it. | Q18. A second sticky panel (the add card) would otherwise repeat the Structure page's hard-coded 96px. |

## Later additions: spec 0048 PR C (curricula)

The curriculum importer is the first outside Core, and the first that makes one record of a whole sheet. The engine gained, without changing what the other importers do:
- **an importer's product** (ADR-020): while it's off for the institution, the importer isn't listed, its template, a new import and an existing import's page are 404, and the worker ends the import with `import.importer_unavailable`;
- **the file beyond the rows checked:** an importer may read its sheet's rows above the header row and any other sheet's;
- **a template without a mapping of its own:** a filled-in one is still mapped by the person;
- **three more holds:** units that differ from the catalogue's, an asterisk's meaning, and elective bounds (`held.units`, `held.asterisk`, `held.electives`).

**PR D2b** added which elective groups wait: `held.electiveGroups`, each level and period still without bounds with its courses and units, in the curriculum's order, present while some wait. It's kept in the import's `held` (JSON), so nothing in the schema changed, and the screen asks each one's bounds.

## The owner's steps

- ~~Approve or change Q1 to Q18 and ADR-040.~~ Approved 2026-11-30.
- ~~Approve or change Q-01 to Q-04 (PR 0).~~ Approved 2026-12-01.
- ~~Approve or change Q-A2 to Q-A6 (PR A).~~ Approved 2026-12-02.
- ~~Approve or change Q-B1 to Q-B7 (PR B).~~ Approved 2026-12-04.
- ~~After the release and deploy: criterion 13 on the stack.~~ Passed 2026-12-04.
- **Still needed for Phase 2's exit (spec 0040 acceptance 2):** a real institution's anonymised spreadsheets. S2 is built and tested on the synthetic set until they arrive.

## Size

**M–L, about 2 weeks** (spec 0040 said M): the mapping step (Q6) and the reader (ADR-040) are larger than a template-only import, and they are what "without code changes" needs.

## Affected docs

- [00](../00-glossary.md): import, importer, mapping, staged row, preview, commit.
- [03](../03-domain-model.md) §8: `ImportJob` as built, with its states; `ImportRow` and `ImportMapping`.
- [05](../05-modules-and-features.md) §1 and §3: the import framework's and the org importer's acceptance, as built.
- [06](../06-api-guidelines.md) §8: the import routes, replacing the sketch.
- [07](../07-data-and-database.md): the new tables, their retention, and the old `org_unit` columns' first contract step.
- [08](../08-security.md) §7: CSV and XLSX for import uploads, the reader's limits, and T42's controls as built.
- [12](../12-testing-strategy.md): the reader's fixtures, the no-values test, the resumable commit.
- [18](../18-roadmap.md): P2-S2's progress, and Step 2 of the old columns as an open item.
- [19](../19-decision-log.md): ADR-040.

## Out of scope

- **The other importers:** staff (S3), programmes and courses (S4), curricula (S5), and later phases' (JAMB lists, legacy results, fee schedules).
- **Reading Word documents** (Q3).
- **Updating existing records by import** (Q9). An importer that updates comes with its own spec and decisions.
- **The console's import monitor screen** (S8).
- **Scheduled or recurring imports, and imports by API from other systems.**

## Done: the release, the deploy and criterion 13

- **Released and deployed on 2026-12-04** as `95ab35e` (record `releases/2026-12-04-95ab35e.json`), with the 2026-12-01 base images (#213) and PR 0, PR A and PR B:
  - five images built, scanned, signed, attested and verified offline;
  - the five running on the stack are the release's own digests;
  - every shard has the tenant migrations through `20261202120000_import_template`, and the platform's through `20261201120000_tenant_import`;
  - the stack's five Vault tokens were renewed, to 2027-01-05.
- **Criterion 13, the owner's check on the stack, passed (2026-12-04):** a small structure sheet imported into `demo-uni`, checked in the preview, added, and found on the Structure page; the same file again added nothing. The stack's ClamAV was started for the check and stopped after (spec 0019 D10); since [spec 0045](0045-stack-scan-and-backup-drive.md), with `pnpm stack:scan up` and `down`.
- **Step 2 (Q18), built 2026-12-06:** the migrations drop `org_unit`'s old columns and their enums, with the two retired platform columns (docs/07 §4). It ships in the release after `0722cf7`, whose rollback releases are `0722cf7` and `95ab35e`, both PR 0's or later (when this section was written they were `0460be6` and `e94e732`). Q-A4's batched commit and 50,000-row test are S3's ([spec 0044](0044-staff.md) Q19).
