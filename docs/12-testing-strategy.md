# 12 — Testing Strategy & Definition of Done

## 1. Principles

- **Correctness of academic and financial numbers is non-negotiable.** Domain engines have the densest tests in the codebase.
- **Tenant isolation is tested automatically, for every table and every repository**, not by hand.
- Test the behaviour at the lowest level that gives confidence. E2E is for journeys, not for every branch.
- A bug fix starts with a failing test.

## 2. Test pyramid

| Layer | Tool | Scope | Runs |
|-------|------|-------|------|
| Unit (domain) | Vitest + **fast-check** (property-based) | `packages/domain`: grading, GPA/CGPA, standing, degree audit, fee rule matching, matric generator, state machines, policy engine | Every commit (< 30 s) |
| Unit (app) | Vitest | Use cases with in-memory ports, mappers, validators | Every commit |
| Integration | Vitest + **Testcontainers** (Postgres 18, Valkey, SeaweedFS for S3, ClamAV) | Repositories, use cases with the real DB + RLS, migrations, outbox, job processors | Every PR |
| Contract | Generated OpenAPI + schema tests; oasdiff against the PR base; real-response conformance ([spec 0011](specs/0011-openapi-and-api-client.md)) | Stale generated files (CI regenerates and diffs); breaking API changes (reported, and acknowledged in the PR description); every integration response checked against the document as sent. Event schemas: tracked | Every PR |
| E2E | **Playwright** against the compose stack | Critical journeys ([§5](#5-critical-e2e-journeys)) on desktop + mobile viewport | PR (smoke subset), `main` (full) |
| Load | **k6** | Peak scenarios ([§6](#6-performance--load-testing)) | Before each phase exit & release; weekly on staging |
| Security | ZAP, Semgrep, CodeQL, Trivy, gitleaks | [08 §11](08-security.md) | PR / nightly / pre-release |
| Accessibility | axe (Playwright) | Key pages | `main` |

Coverage gates (line/branch):
- `packages/domain` **≥ 95% / 90%**
- API application layer ≥ 80%
- Overall ≥ 75%

Mutation testing (Stryker) on `packages/domain` runs nightly with a mutation score ≥ 80%.

## 3. Tenant isolation test suite (mandatory)

1. **Static:** the RLS checker (`tools/rls/check.ts`, [07 §3.3](07-data-and-database.md)) runs after migrations in CI.
2. **Dynamic (generic):** a test iterates all tenant tables and, with seeded tenants A and B:
   - context A: `SELECT` returns no B rows; `UPDATE/DELETE … WHERE id = <B row>` affects 0 rows; `INSERT` with `tenant_id = B` fails.
   - no context: `SELECT` returns 0 rows; `INSERT` fails.
3. **API level:** for each resource route (generated from the route table), request B's resource IDs with A's session on A's host → expect 404. Use A's session cookie on B's host → expect 401 + a security event.
4. **Jobs:** a job enqueued for A processes only A's data (assert via a spy on the tenant context).
5. **Caches/files:** keys and object paths are prefixed. A presigned URL for B's file can't be obtained by A.

Any failure here is a release blocker.

### 3.1 Current coverage of the five layers (update as modules land)

| Layer | Status | Where | Gap to close |
|-------|--------|-------|--------------|
| 1. Static (RLS checker) | ✅ Complete for current tables. Negative control verified (flags missing RLS, FORCE, policy, non-tenant unique, non-tenant FK) | `packages/db/scripts/rls-check.ts` (CI gate) | — |
| 2. Dynamic DB | ✅ **Complete.** Generic sweep over every tenant table discovered from `pg_catalog`, in two fresh tenants: read, update, move, delete, insert and no-context checks ([spec 0004](specs/0004-isolation-sweep.md)). A tenant table without a fixture fails the build. Hand-written FK and grant cases remain | `packages/db/test/isolation-sweep.int.spec.ts`, `isolation.int.spec.ts` | — (new tables are covered automatically, or the sweep fails) |
| 3. API | ✅ **Complete for today's routes** ([spec 0009](specs/0009-api-route-sweep.md)). The route table is captured from Fastify `onRoute` and cross-checked against Nest; every route is declared, and an unknown route fails the build.<br>**Current evidence** (CI run 38163384385, 2026-10-11): 46 Fastify registrations, 32 declared in Nest, **30 real routes swept**. Per route, the sweep checks:<br>• the legitimate operation first (RS0, 30);<br>• tenant hints (RS3, 72);<br>• credentials by kind, including the exact M8 allow-list (RS2: 22 credential, 1 restricted-session and 28 suspended-host probes);<br>• collections (RS4, 4) and keyed items (RS5, 3);<br>• account actions, with the same username in both tenants plus a second user (RS7, 5).<br>**Real resource-by-id routes: 4** (files, spec 0010 FU2), each swept by RS6 (4 checks), plus 2 synthetic controls that the sweep must detect on every run (RS8), and a production-build check that serves none of them | `apps/api/src/route-sweep.int.spec.ts` (+ the earlier hand-written cases) | RS6 for each new resource-by-id route: the sweep refuses to pass without its declaration |
| 4. Jobs | ✅ **Complete for today's jobs** ([spec 0014](specs/0014-job-isolation.md)).<br>• **Outbox worker: covered.** A pass for tenant A never claims B's events, and B's rows are invisible under A's context (live RLS). Inactive products' events wait. One pass across both tenants attributes every delivery to its own tenant and trace (spec 0012 OB8).<br>• **File-scan worker: covered** (JI1–JI4). A pass for A claims and finishes only A's uploads. A tenant-context spy and a storage spy show every call and object is A's, and in the production pass every storage operation carries its own tenant's log context. Cleanup never reaches B's objects. RLS blocks the claim even with B's id in its filter.<br>• **Key sweep: covered** (JI5–JI7). Only the claimed request's tenant is re-encrypted, and the other tenant's ciphertexts stay byte-for-byte unchanged. Each pass's tenant-context calls name only that tenant. Every column operation under A's context reaches none of B's rows, even with the tenant filters removed | `apps/api/src/shared/outbox/outbox.int.spec.ts` (B8, B10), `shared/observability/propagation.int.spec.ts` (OB8), `modules/files/file-scan.isolation.int.spec.ts`, `shared/crypto/key-sweep.isolation.int.spec.ts` | Each new job type adds the same claim test (a tenant-context spy, per pass) |
| 5. Caches / files | ✅ **Complete for today's caches and files.** **Files: complete for the first slice** ([spec 0010](specs/0010-file-uploads.md)): server-generated tenant-prefixed keys, private buckets, own-files-only with no existence oracle (RS6 on 4 real routes), presigned POST bound to one key, lease-unique clean keys. **Caches:** rate-limit keys are tenant-prefixed and settings cache keys are tenant-scoped (spec 0007). **Products and keys on the invalidation bus** ([spec 0015](specs/0015-cache-isolation.md)): an invalidation or forget reaches every API and worker instance within 2 s, and a message for A never evicts B. The keyring never returns or caches a stale key, and zeroes each key at its deadline. Future writers of tenant hosts/status and entitlements are bound by a guard test. **Platform invalidation capture** ([spec 0016](specs/0016-platform-invalidation-outbox.md)): every write to `tenant`, `tenant_domain` and `tenant_product`, by any writer (a raw connection, the migrator, a stored function, dynamic SQL, a type that lies), reaches both API instances within 2 s; the relay publishes at least once with a bounded pass; the resolver evicts negative entries and guards in-flight lookups with a global generation; cache deadlines are monotonic; the capture's integrity is a `pnpm rls:check` gate. The shred ledger isn't a cache-isolation check; it's tracked under crypto-shredding and restore safety (spec 0006, with backups) | `modules/files/files.int.spec.ts`, `route-sweep.int.spec.ts`, `shared/infra/rate-limiter.ts`, `shared/infra/cache-isolation.int.spec.ts`, `shared/infra/cache-writers.spec.ts`, `packages/crypto/src/keyring.spec.ts`, `packages/db/test/cache-invalidation.int.spec.ts`, `shared/infra/platform-invalidation-relay.int.spec.ts`, `shared/tenancy/tenant-invalidation.int.spec.ts`, `shared/tenancy/tenant-resolver.spec.ts` | Each new cache of tenant-scoped state goes on the bus, with the same tests |

**Authorization ([spec 0018](specs/0018-policy-service.md)):** the policy's matrix covers every permission × scope type × MFA × step-up (`modules/identity/policy.spec.ts`); each of the five resource scopes is refused end to end, with an institution control and a cross-tenant case (`modules/identity/policy.int.spec.ts`); a static guard keeps grant reads inside the policy (`modules/identity/policy-guard.spec.ts`). **`ORG_UNIT` ([spec 0042](specs/0042-org-tree.md) Q13):** its containment rule in the matrix (`policy.spec.ts`), and end to end in `modules/org/org.int.spec.ts`: a grant on a faculty covers its units and no sibling, a list carries only the scope, a move needs both ends, out of scope is 404; the route sweep's RS6 shows B's unit answers like an unknown one on every org route. **Staff ([spec 0044](specs/0044-staff.md)):** `modules/staff/staff.int.spec.ts` runs every row of the status table, appointments and covers at the Africa/Lagos day edges (the policy's own grant query at the instant before and at each edge), grant history, role scopes through the use case, the trigger and the policy, visibility by permission, a faculty-scoped manager inside and outside its scope, the emails, and changes made at the same moment (two appointments, an extension against an appointment, a separation against an office, a role and a seat), in rounds that meet at different points; `staff-migration.int.spec.ts` migrates a scratch database holding an institution as the release before left it; `migration-drift.spec.ts` holds the migration's SQL to the code's defaults; the isolation sweep covers the 18 new tables and the route sweep the 31 routes, with B's records answering like unknown ones. **`PROGRAMME` ([spec 0047](specs/0047-programmes-and-courses.md) Q22):** its rule in `policy.spec.ts`, both ways; end to end in `modules/catalogue/catalogue.int.spec.ts`: a coordinator, an HOD, a Dean, a participating unit's HOD, and a programme grant that carries a unit's id and opens nothing. The same file tests every refusal in Q3 to Q14, history as at a day, the Lagos day edge of an expired accreditation, and the races (one key used twice at once, two of the same programme, two coordinators, a unit archived while it's given a programme). `catalogue-migration.int.spec.ts` migrates a scratch database as the release before left it, and holds the migration's SQL to the code's defaults. `courses.int.spec.ts` covers courses and equivalences: one code however it's written, its lock, history as at a day, who reads and changes, every refusal in Q15 to Q20, and the races (one key or one code used twice at once, the same equivalence proposed three times at once, a unit archived while it's given a course). It also writes to the database as the app would, and as the tables' owner, to show that the database alone refuses a proposer's own approval, a change to an approved equivalence, and several to several.

### 3.1a The console and the tenants ([spec 0027](specs/0027-console-shell.md))

The platform console is walled off from the tenants at three places, each tested on its own:
- **The edge:** only the console's host reaches the platform API. The dev edge's routing is unit-tested (`tools/dev-edge/route.test.mjs`), and Caddy's on the stack by `stack:smoke` after every deploy: a tenant host's `/api/platform/*` gets 404, and the allowlist is proved at both layers with two throwaway containers (one on the `edge` network refused by Caddy, one on the `app` network claiming the allowed address refused by the platform API, which logs it).
- **The tenant API** refuses `/api/platform/*` with 404 before tenant resolution (`platform-refusal.spec.ts`, and `app.int.spec.ts` in the full app).
- **The platform API** serves only `/api/platform/v1/*` and `/health/*`, and only to its allowlist, answering 404 otherwise, in the same shape as an unknown route (`platform-walls.spec.ts`, `platform.int.spec.ts`).

The images carry the same walls: the image smoke runs the platform API from the API image with the console role's URL only (ready, its 404s, and a refusal to start when handed a tenant credential), and the console image's frame; the console's E2E runs against its image in CI and in every release. The migrate image creates the role, and the smoke reads from the catalogue that it can connect to the platform database only.

**Platform identity** ([spec 0028](specs/0028-console-identity.md)): `platform-routes.spec.ts` sweeps every platform route (each declares its access; the public ones are exactly health and sign-in, each rate-limited; nothing creates a member but an OWNER's invite; every staff change needs `platform.staff.manage`). `permissions.spec.ts` tests the whole role × permission matrix. `platform-identity.int.spec.ts` drives sign-in, enrolment, sessions, lockout, new-browser mail, step-up, staff changes, recovery codes and password reset through the platform API's own HTTP stack against the real database, as the console role. The console's E2E (`apps/console/e2e/journeys.e2e.ts`) drives the same journeys through a browser, the dev edge and the platform API: the first sign-in and setup, an invite with a step-up, an activation, and a password alone opening nothing. **Seeing what happened** ([spec 0031](specs/0031-seeing-what-happened.md)): tampering is proved on the pure chain walk, with rows in memory (`platform-audit.spec.ts`), and never against the real chain, which is append-only and shared with development. `observe.int.spec.ts` drives the audit viewer, verification, the rollups and the access review as the console role; what would stick is dated in the far future, and the integration tests' teardown removes it as the migrator. `rls-event.int.spec.ts` proves `db.rls_violation` with a real cross-tenant insert.

**The Shards page** ([spec 0039](specs/0039-shards-and-migrations.md) PR D): `shards.int.spec.ts` checks who may read it (SUPPORT, FINANCE and READ_ONLY are 404), its budget and counts against the database, every warning, that no connection string or variable's name is ever in the response, and the inbox's two shard items, which appear and leave with their cause. `shards.e2e.ts` reads the page, the inbox item and an institution's level on desktop and phone with axe.

**Placement and dedicated databases** ([spec 0039](specs/0039-shards-and-migrations.md) PR C), in the API's integration suite:
- `placement.int.spec.ts`:
  - the claim: one database per request; two requests at once never the same one; none ready refused with nothing written; a refused request giving its claim back;
  - the pool's capacity: its last place, two requests racing for it, a purged institution's place;
  - `tenant_place` for the console's and the app's roles;
  - the runtime roles' grants.
- `dedicated.int.spec.ts`:
  - a real dedicated database, made as `stack:shards ready` makes one (`testing/dedicated-shard.ts`), with an institution provisioned onto it through the console and the worker;
  - its rows there and none on the pool; each host signing in only its own people; each institution's id reading nothing on the other's shard;
  - the backup's facts and chain check covering it, and passing over it while it is in maintenance.
- `second-server.int.spec.ts` (Q14): a second PostgreSQL started with `docker run` (`postgres:18`, a random port and superuser password, removed afterwards). It gets UniVarse's roles from the bootstrap's own code and is registered as a server of its own; an institution is provisioned there, and its rows are on that server only. The repository doesn't use the Testcontainers library, and one CLI call needs no new dependency.
- `shard-health.int.spec.ts`, and the purge's own suite on a dedicated institution.

The route sweep's institution A is **its own, made for each run and removed after it** (`testing/sweep-institution.ts`, slug prefix `swp-`): a university made as the seed makes `demo-uni`, with the same plan, profile lists, approval chain and small tree. Its start also removes any a stopped run left. So the sweep's records (about 50 units a run, and the staff, appointments and programmes its routes make) never land in the development data; they once filled `demo-uni` toward spec 0042's 5,000 units (2026-12-17). Institution B stays `test-poly`, seeded, which a run grows by a staff member and an appointment. Both are on `pool-01`; the tests above cover the dedicated side.

The platform API's role, `univarse_console`, is checked in the real database: `CONNECT` on the platform database only, read from the catalogue for every UniVarse database, and a real connection to a tenant database refused. A reserved name (`console`, `api`…) never resolves to a tenant.

### 3.2 Through PgBouncer, in transaction mode ([spec 0017](specs/0017-pgbouncer-isolation.md))

Every layer above also holds through the intended pooling mode. Two CI jobs, both meant to be required on `main`, prove it:

- **`pgbouncer-isolation`:**
  - **The probes,** in the probe profile (2 server connections), where sharing and saturation are certain:
    - PB1, real transaction pooling, and a session canary that leaks;
    - PB2, 1 000 interleaved tenant reads with exact ids and values, and no leftover context on a shared backend;
    - PB5, UTC in two independent halves;
    - PB6, no reliance on named prepared statements;
    - PB7, PgBouncer's queue timeout shed as `503 server.busy` through the API;
    - PB9, authentication, a read-only owner-only auth file, and a real password rotation.
  - **The three isolation suites,** unchanged (DB isolation, crypto, API integration), in the suite profile (10).
- **`pgbouncer-compare`:** it joins that run with `build-test`'s direct run. It requires the same test files, the same tests, every test passing through PgBouncer, and the same skips. It fails unless both runs succeeded, so a skipped comparison never reads as a pass.
- **The static half (PB4):** `apps/api/src/shared/db/session-sql.spec.ts` shows that production code uses no session-scoped SQL ([07 §3.5](07-data-and-database.md)).

**Evidence (CI run 38876851157 on `f4442fe`, 2026-10-16):**
- **The probes:** PB7 3/3 and the others 13/13.
- **Through PgBouncer:** DB 31/31, crypto 10/10, API 369 passed + 1 skipped.
- **The comparison:** `PASS` against the direct run.
- **PB11's mutations** each fail their probe, run on an isolated stack:
  - session pooling;
  - `set_config(…, false)` in `withTenantTx`;
  - each PB5 half, and a skipped server reset;
  - the PB6 mutant;
  - no PB7 mapping;
  - a forced `user=`.

Mutation checks were run on the auth slice (2026-09-30). Disabling the permission check, CSRF, session expiry, or Host-based tenant resolution each made the suite fail.

## 4. Domain engine testing

- **Golden fixtures:** `packages/domain/fixtures/<tenant-or-generic>/*.json`. Real (anonymised) result sheets and broadsheets from the pilot institution, with the Senate-approved GPA/CGPA/class values. The engine output MUST match to the last digit. These fixtures are the contract with the institution.
- **Property-based tests (fast-check):**
  - 0 ≤ GPA ≤ 5
  - CGPA is a weighted mean of the semester GPAs by units
  - adding an A never lowers the CGPA; adding an F never raises it
  - permutation of course order doesn't change results
  - `ALL_ATTEMPTS_COUNT` vs `BEST_ATTEMPT` ordering properties
  - classification is monotonic in CGPA
  - rounding boundary cases (4.495, 3.4999, 1.495)
- **Configuration matrix:** tests run across grading schemes (with/without E), rounding modes and repeat policies.
- **State machines:** exhaustive transition tables (every state × every action → allowed/denied), generated from the machine definition.
- **Fee rule matching:** specificity ordering, overlap detection, instalment maths (sums exactly equal the total in kobo; the remainder goes to the last instalment).

## 5. Critical E2E journeys

| # | Journey |
|---|---------|
| J1 | Platform: create tenant → provisioning completes → institution admin activates account + sets up MFA → the checklist passes → live ([spec 0034](specs/0034-provisioning.md) Q15; the backend's steps, resume and cross-tenant digest in `provisioning.int.spec.ts`, the journey in PR B) |
| J2 | Institution setup ([spec 0040](specs/0040-phase-2-institution-setup.md)): import org units, staff, programmes, courses and a curriculum → approve and publish the curriculum through its chain → create and activate a session and semester with windows. Plus: a pilot's anonymised spreadsheets import without code changes; all three institution types provision from their profiles |
| J3 | Applicant: sign up → fill form → pay form fee (gateway test mode + simulated webhook) → submit → appear on merit list → accept offer → pay acceptance fee → enrolment → matric number issued |
| J4 | Student: activate → pay school fees → register courses (with carryover) → adviser approves → print course form |
| J5 | Exams: timetable with a clash warning → docket available only when eligible |
| J6 | Results: lecturer uploads CSV scores → submit → HOD returns → resubmit → HOD → Dean → Senate → publish → student sees GPA/CGPA matching the fixture |
| J7 | Amendment: request → approvals → student result + CGPA updated, audit shows before/after |
| J8 | Graduation: clearance (auto bursary check) → degree audit → graduation list approved → transcript requested, paid, generated → `/verify/{code}` shows valid |
| J9 | Hostel: apply → allocated (hold) → hold expires without payment → bed released |
| J10 | Security: cross-tenant access attempts, step-up required on approve, suspended tenant login blocked (spec 0037 PR B: `suspension.int.spec.ts` suspends, sees 423 and the sessions ended, resumes and finds no old session working; `suspended.e2e.ts` shows the "temporarily unavailable" page). Notices (spec 0037 PR C): `notices.int.spec.ts` and `notice-fan-out.int.spec.ts` (each institution sees only its own banners; markup stays text; one email per IT Admin through its outbox; the counts), `notices.e2e.ts` in the web app and the console. Incidents (PR D): `incidents.int.spec.ts` (only the affected institutions see the latest public text; never a note; the timeline append-only; the inbox) and `incidents.e2e.ts` in both apps. Offboarding (spec 0038 PR A): `offboarding.int.spec.ts` (the window, the warnings once each and never a backlog, the archive and its 410, the extension, a suspension within the window) and `offboarding.e2e.ts` in both apps. The export (PR B): `exports.int.spec.ts` (who may ask, the passphrase once and sealed, the archive opening only with it and matching every table's rows at its snapshot, no secret anywhere in it, the download for this institution's IT Admins only, the 7 days, a closed institution's export failed, retries and a lost lease), `export-catalogue.int.spec.ts` (every tenant column classified), 7-Zip opening it in CI, and `export.e2e.ts` in the web app. The purge (PR C): `purge.int.spec.ts` (two people, the authorisation's 7 days and single use, each step in order and recorded once, every tenant row and object gone and another institution's untouched, the tombstone and its reserved slug, the certificate's hash), `purge.spec.ts` and the ledger's tests in `tools/stack` (the order, resuming, keys first, the last backup's date from the pruning rule), and `purge.e2e.ts` in the console. A restore after a purge is the drill's existing check. The test clock (PR D): `offboarding.int.spec.ts` (only an institution leaving that never went live; the real time recorded and the audit marked; no warning; another institution untouched; the job's slug twice and its exit codes) and `clock.spec.ts` in `tools/stack`. Shards and migrations (spec 0039 PR A): `apps/migrate`'s `shards.spec.ts` and `job.spec.ts` (the platform first, every shard after it, a failure put in maintenance while the next goes on, the exit codes), `shards.int.spec.ts` on real databases (a scratch dedicated database made to fail its first migration, recorded and put in maintenance, then resolved and retried back to READY; a failed migration measured as not rolled back; the run's trigger; the grants), `shard-url.spec.ts` (the URL rules and their refusals), and `maintenance.int.spec.ts` in the API (the 503 in the institution's name and colours, a suspension's precedence, the worker's filter, readiness). Ready dedicated databases (spec 0039 PR B): `apps/migrate`'s `shard-ops.int.spec.ts` (`ready` makes a database with pool_01's privileges, registered, migrated and reached as the app; the budget refuses past its limit; the drill fails and recovers one; `retire` refuses while an institution lives there and drops it once allowed), `shard-ops.spec.ts` (the budget, the arguments, the retire rule, the minimum), and `shards.spec.ts` in `tools/stack` (the host command's arguments and messages) |

## 6. Performance & load testing

k6 scenarios in `tools/load/`, run against staging with a large-tenant dataset (60k students):

| Scenario | Profile | Pass criteria |
|----------|---------|---------------|
| Result release | Ramp to 10k VUs in 5 min, each: login → results → statement PDF (10%) | p95 < 800 ms, errors < 0.5%, no DB CPU > 80% |
| Registration opening | 5k VUs registering concurrently | p95 submit < 1.5 s, no lost/duplicate registrations |
| Payment webhook storm | 200 webhooks/s for 5 min | All processed, zero double credits |
| Staff steady state | 500 staff users, mixed workloads | p95 < 300 ms reads |
| Soak | 4 h at 30% peak | No memory growth > 10%, no connection leaks |

## 7. Test data management

- **Imports** ([spec 0043](specs/0043-import-framework.md)):
  - the readers' fixtures are workbooks built by the tests themselves (title rows, merges, hidden sheets, formulas, a zip bomb, a `DOCTYPE`, macros). The owner's pilot set stays local and is checked against its answer key by hand;
  - the import flow's integration tests drive the worker's runner step by step, from a clean file written straight to storage;
  - a marker value is fed through a refused file to prove it reaches no log;
  - the template we write is read back by our own reader, and its recognition is tested on near misses (reordered, renamed, short, lower, hidden);
  - the E2E (`imports.e2e.ts`) uploads through the scanner, so it needs ClamAV, and adds units to `demo-uni` that it archives at the end.
- **The staff importer** ([spec 0044](specs/0044-staff.md) PR B):
  - `staff-plan.spec.ts` tests the plan as a pure function;
  - `staff-import.int.spec.ts` runs a worker writing batches of 3 rows, so a joint appointee crosses a batch boundary; it kills a batch mid-write, makes a group taken meanwhile, and revokes the committer's grant or holds their account between batches;
  - `staff-import.speed.int.spec.ts` reads and checks 50,000 rows in under 5 minutes, and annotates its run with the workbook's part sizes against the scanner's limits;
  - `staff-import.leak.int.spec.ts` starts tracing first, captures the API's and the worker's logs at debug, and finds no marker name, email or phone in any line or span;
  - the owner's pilot staff list is checked against its answer key locally, by a scratch script that prints no value from the files.
- **The programme and course importers** ([spec 0047](specs/0047-programmes-and-courses.md) PR C):
  - `programme-plan.spec.ts` and `course-plan.spec.ts` test the plans as pure functions, mutation-checked;
  - `catalogue-import.int.spec.ts`, on `testing/import-harness.ts`, imports both from a file to its records: a second import, a worker stopped between batches, a workbook's second sheet, struck-through rows, both templates filled in, someone limited to their part of the structure, and another institution;
  - `catalogue-import.speed.int.spec.ts` reads and checks 20,000 course rows in under 3 minutes;
- **The programme screens** ([spec 0047](specs/0047-programmes-and-courses.md) PR D1): `programmes.e2e.ts`, on desktop and phone with axe, sets a programme up, gives it its routes and makes it active, sees it on the desk with none recorded and then ending once an interim decision is recorded, imports the template filled in (a study mode matched on the way), appoints a coordinator who reads their programme's accreditation and can change nothing, and shows a lecturer the programmes with no desk. `catalogue.int.spec.ts` tests the desk and `?attention=` (who sees counts, scope, another institution); `programmes/words.spec.ts` the desk's 180-day rule, mutation-checked;
- **Settings and the IT Admin's guardrails** ([spec 0050](specs/0050-settings-integrations-branding.md) PR A): `setting-form.spec.ts` (web) draws every kind of form, and checks each registered key's stated bounds against its own schema; `session-limits.int.spec.ts` shortens limits under running sessions; `guardrails.int.spec.ts` has a block for each line of [01 §5.4](01-product-brief.md), trying the change through the API as an IT Admin and at the database as the institution side's own role, always rolled back; the storage limit and import retention are in `tenant-registry`, `files` and `imports`' suites; the browser journeys are `apps/web/e2e/settings.e2e.ts` and the console's `institutions.e2e.ts`.
- **Payment connections and messaging identity** (spec 0050 PR B): `integrations.spec.ts` and `messaging.spec.ts` (contracts) test what each provider's formats accept and refuse; `integrations.int.spec.ts` drives both through the API, with step-up, stale versions, another institution, someone without the permission, and the database's own checks against the app's role; `integrations.leak.int.spec.ts` plants keys and searches answers, logs, spans, emails and rows for them; `decrypt-sites.spec.ts` lists every place that decrypts; `mailer.spec.ts` reads the headers a real SMTP server receives; `integrations.e2e.ts` is the browser journey, on desktop and phone with axe.
- **Branding, the letterhead and the setup checklist** (spec 0050 PR C): `branding.spec.ts` (contracts) and `checklist.spec.ts` (domain) test what's accepted and when an item passes; `branding.int.spec.ts` drives the colour, logo and letterhead through the API and against the database's own rules, with a failed audit, two people at once and another institution; `setup.int.spec.ts` checks an empty, a half-set and a complete institution; the `Letterhead` story holds the template to scale at two widths; `setup.e2e.ts` is the journey from the checklist to a published letterhead, on desktop and phone with axe.
- **The training sandbox** ([spec 0051](specs/0051-training-sandbox-and-import-monitor.md) PR B), on `testing/sandbox-harness.ts`, which fills an institution of each type with every kind of record and plants names, addresses, notes and secrets in it:
  - `sandbox-catalogue.int.spec.ts` fails when a tenant table or column isn't classified, or a link isn't pointed at the sandbox's own row;
  - `sandbox-copy.int.spec.ts` builds a sandbox of each type through the real worker, compares it with its institution table by table, and searches every table of it for what was planted;
  - `sandboxes.int.spec.ts` drives the console's side: who may make one, a failure at the end of each step, every step run again, following the institution, closing, replacing and purging;
  - `sandbox-copy.spec.ts` holds that one file crosses institutions, and that its reading part never writes.
- **The academic calendar** ([spec 0049](specs/0049-calendar-and-rollover.md) PR A): the domain's rules (`packages/domain/src/calendar`) as unit tests, with a window's edges by a fixed clock and which window applies by a fixture tree; `calendar.int.spec.ts` drives sessions and their lifecycle, periods, windows, step-up and reasons once opened, overrides and which window applies, "current" from the active session, another institution and someone without the permission, and the database's own guards against the app's role; `calendar-migration.int.spec.ts` runs the migration on institutions already live (their types from their profile, their roles, forced RLS). **The rollover** (PR B): `rollover.spec.ts` (domain) tests the plan a year on, what's kept and what's left out, the report and the activation; `rollover.int.spec.ts` drives it through the API and the worker's runner: the dry run compared table by table before and after, step-up, digests, key replays and one open run, an operation that fails and the run resumed without repeating one, a lapsed lease taken up and a held one left, preparation onto a target set up by hand, activation in one transaction, a run whose source changed, a runner who lost the permission, and the database's guards against the app's role. **The screens** (PR C1): `ribbon-layout.spec.ts` tests where the ribbon puts each day, span and band, its month ticks and lanes, and the Lagos-time words; `calendar.e2e.ts` (acceptance 13) drives a Registrar through a session, its semesters and SIWES period, a window, an override for a department, which times apply to a programme, scheduling, activation and the second semester, then a lecturer's read-only view, on desktop and phone with axe. Each run's session is a far-future year on `demo-uni` (spec 0049 C3). `rollover.e2e.ts` (acceptance 14) drives the wizard: a dry run (nothing changes), confirmed with step-up, the worker followed until it waits, the new session reviewed and a window adjusted on its page, activated with step-up. **J2** (spec 0040's exit 1, acceptance 15) is `curriculum-journey.e2e.ts`: the structure and staff imported, a programme, its courses and a curriculum imported, the curriculum approved through Senate and published, and the next session made by the rollover; both share `calendar-helpers.ts`.
- **Curriculum versions** ([spec 0048](specs/0048-curricula.md) PR A): `curricula.int.spec.ts` creates, labels, replays, copies, compares and deletes drafts; refuses each contents rule; checks who reads a draft, another institution and Academics off; and drives the database's own guards as the app's role (a version in review, approved and published, the publishing exception, the one published version per cohort). `curriculum-migration.int.spec.ts` runs the migration on live institutions' roles, on a scratch database. `curriculum/curriculum.spec.ts` tests the cohort rule, the prerequisite evaluator and cycles, the checks before submission and what changed. The service's scope and freeze, and the migration's RLS lift, are mutation-checked. The route sweep expects an Academics route to answer 404 on a host whose institution lacks Academics, before any credential is read;
- **The curriculum review** ([spec 0048](specs/0048-curricula.md) PR B): `review.int.spec.ts` projects the chain for a university and a polytechnic and applies a change only to later submissions; takes a version through the department's HOD, the faculty's Dean and Senate's secretary; refuses the submitter and a second stage by one person through the API and the database; returns, restarts at the first stage, rejects and withdraws; lets an acting HOD decide while the HOD is away; leaves a vacant stage waiting on the desk; refuses a submission whose checks fail; publishes (the snapshot, the code locks, the cohort, step-up); records regulators' decisions; and shows each person's desk, with another institution's left out. `curriculum-migration.int.spec.ts` projects live institutions' chains. The stage holder's check and the submitter's check are mutation-checked;
- **The curriculum importer** ([spec 0048](specs/0048-curricula.md) PR C): `curriculum-plan.spec.ts` reads the four layouts (side by side, a title's prerequisites, one long table with another sheet's prerequisites, stacked blocks with an asterisk), the words for levels, semesters, statuses and prerequisites, strict headings, the holds, and the contents' own refusals; the heading's strictness, the level heading's reset and the elective hold are mutation-checked. `curriculum-import.int.spec.ts` takes a sheet through the engine to a draft, holds its commit, makes nothing new the second time, writes nothing when a change meets the commit, maps a template, refuses a programme out of scope or of another institution, and hides the importer while Academics is off; the product and scope checks are mutation-checked. The owner's pilot curricula are checked against their answer key locally, by a scratch test that isn't committed;
- **The curriculum screens** ([spec 0048](specs/0048-curricula.md) PR D1): `curricula.e2e.ts`, on desktop and phone with axe, has the administrator switch Academics on (and back off), the Registrar set up a programme and its courses, and the department's HOD start a draft from the programme's levels, edit it one semester at a time (courses found by code, an elective group refused without a bound and then bounded, a prerequisite), make a new version from it, change that, and read what changed. `curricula/words.spec.ts` tests the words (conditions, bounds, periods, cohorts) and the whole contents written back. The checks' level span (D1.2) is mutation-checked;
- **Acceptance 14, one journey across S4 and S5** ([spec 0048](specs/0048-curricula.md) PR D2b): `curriculum-journey.e2e.ts`, on desktop and phone with axe and the width check, has the Registrar import a programme and its courses through S4's screens; the programme's coordinator import its curriculum from the programme's page (the columns guessed, the elective bounds asked and given) and make the draft, then add a course and submit it; the appointed HOD approve and the appointed Dean return it; the coordinator correct and resubmit it; the HOD and the Dean approve; Senate's secretary record Senate's approval with its day and reference; the Registrar publish it; and a lecturer read every course with nothing to change. Each person finds it on their desk. Senate's stage is switched on for the run, and the chain is put back as found. `curriculum-import.int.spec.ts` checks `held.electiveGroups` (both waiting, then one), mutation-checked;
- **The curriculum review's screens** ([spec 0048](specs/0048-curricula.md) PR D2a): `curriculum-review.e2e.ts`, on desktop and phone with axe and a check that no screen is wider than the phone, has the Registrar switch the chain's body stage on and off again (an older tab's save then gets a 412 and shows the saved chain), a preparer submit (a second, older tab then gets a 412 and shows the review), the appointed HOD find it on the desk and approve it with a scanned document, the appointed Dean return it with a comment, the preparer correct and resubmit it, both approve, the Registrar publish it and record the regulator's decision, and a lecturer read the outcome without names, comments, documents or actions; it puts the chain back as it found it. `review.int.spec.ts` attaches documents, holds them (deleting one answers 409), downloads one as a reviewer and refuses it (404) to a reader who isn't one; the route sweep has the download. Mutation-checked: the detailed-reader check, the held-file guard and the hold's own-file condition;
- **The course and equivalence screens** ([spec 0047](specs/0047-programmes-and-courses.md) PR D2): `courses.e2e.ts`, on desktop and phone with axe, is one journey across D1 and D2: a programme imported, then the course template filled in (a semester matched on the way, a retired course found among the retired), an equivalence between two of those courses proposed by the department's HOD and limited to the programme, found on the Registrar's desk and approved with the Senate's decision, the unit page listing the department's programme and courses, and a lecturer who reads the course and the approved equivalence and can change nothing. `courses.int.spec.ts` tests `show=TO_DECIDE` and the desk's count together (never one's own, an end proposed, a withdrawal, those who don't approve, another institution). The struck-through question is the API's import tests' (E12);
  - the owner's pilot files are checked against their answer key locally, by a scratch test that isn't committed.
- **The Staff screens** ([spec 0044](specs/0044-staff.md) PR C):
  - `staff.int.spec.ts` [12] tests the desk's counts at their edges and in each scope, vacancies, role options and the `invitable` filter, mutation-checked;
  - `offices/under.spec.ts` tests Offices' unit filter (a unit with the units under it), mutation-checked;
  - the E2E (`staff.e2e.ts`) imports the template through the scanner (so it needs ClamAV), invites after a step-up, appoints an HOD who then signs in, and covers them while on leave. Staff are never deleted, so its people stay in `demo-uni` under its run's tag, in a department of its own that it archives; it ends their terms through the screens and disables the account it activated (`activateStaff`, standing in for the invitation's activation).

- Factories (`packages/db/test/factories`) build valid aggregates with sensible defaults. Tests override only what matters.
- Each integration test runs in a transaction that's rolled back, or on a per-worker schema clone. Tests don't depend on order.
- Time is injected (`Clock` port). Tests never call `Date.now()` directly. Time-window tests freeze time in `Africa/Lagos`.
- **An E2E on a seeded institution** (`demo-uni`, `test-poly`) shares that institution with development and with earlier runs.
  - It finds its own records by its run's tag, and never assumes how much else is there. For example, the Structure journey searches for its tag before it drags, so both cards are on screen however big the tree has grown.
  - What it can't delete (org units are never deleted), it archives in `afterAll`, whether the run passed or failed.
- External providers are **faked at the port boundary** (payment gateway fake with scripted outcomes, SMS/email sinks). There's also a nightly contract test against real gateway **sandbox** environments.

## 8. Definition of Done (every feature/PR)

- [ ] Behaviour matches the acceptance criteria in [05](05-modules-and-features.md). Rules match [04](04-business-rules.md)
- [ ] Unit + integration tests, including unauthorized and cross-tenant paths
- [ ] Domain changes: fixtures/property tests updated
- [ ] API contract updated (`@Contract` → `pnpm contracts:gen`), both generated files committed; any breaking change acknowledged under `## API breaking changes`
- [ ] Migration follows expand/contract. The RLS checker passes
- [ ] Audit events + outbox events for consequential changes
- [ ] Logs/metrics/traces for new flows. No PII in logs
- [ ] UI: loading/empty/error states, accessible, responsive, printable where relevant
- [ ] Security checklist ([08 §13](08-security.md)) ticked
- [ ] Docs updated (this blueprint, runbooks, ADR if a decision changed)
- [ ] CI green. Reviewed (human + `/code-review`)

## 9. Pilot acceptance (UAT)

For each pilot institution before go-live:
- Replay **one full past semester** (real anonymised data): registrations → scores → approvals → GPA/CGPA. Compare with the institution's official broadsheet: **100% match or an explained, institution-accepted difference**.
- Bursary replays one month of payments with reconciliation.
- Registry generates 20 transcripts and compares them with historical ones.
- Sign-off recorded in `docs/ops/uat/<tenant>.md`.
