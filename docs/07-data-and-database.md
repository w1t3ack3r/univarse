# 07 — Data & Database

## 1. Databases and roles

| Database | Contents | Schema source |
|----------|----------|---------------|
| `univarse_platform` | Control plane ([03 §1](03-domain-model.md)) | `packages/db/prisma/platform/schema.prisma` |
| `univarse_pool_NN` | Many tenants, RLS-isolated | `packages/db/prisma/tenant/schema.prisma` |
| `univarse_t_{slug}` | One dedicated tenant (same tenant schema) | same |

### PostgreSQL roles (per database)

| Role | Privileges | Used by |
|------|-----------|---------|
| `univarse_migrator` | Owner of schema objects. Runs DDL | Migration job only (CI/CD), never the running app |
| `univarse_app` | `SELECT/INSERT/UPDATE/DELETE` on tables, `USAGE` on sequences. **`NOBYPASSRLS`, not owner** | API + worker |
| `univarse_app_platform` | CRUD on platform DB only; **nothing** on `cache_invalidation_event`, and **nothing on staff identity** (the tables above: revoked in spec 0028's migration; the default privileges had given it full DML on `platform_user` and `platform_session`) | API/worker platform modules. It adds to `platform_security_event_rollup` (insert, update of its count and time, and the `SELECT` that `ON CONFLICT` needs), and holds nothing on the other two tables of [spec 0031](specs/0031-seeing-what-happened.md). [Spec 0034](specs/0034-provisioning.md): the worker runs provisioning as this role: it reads the jobs and their steps, writes the steps, updates a job's status, error and invite (to wipe it) by column, and reads and writes `tenant_onboarding`; nothing on `tenant_dpa` |
| `univarse_console` | `CONNECT` and schema usage on the platform DB only; **no `CONNECT` on any tenant DB**. S2 ([spec 0028](specs/0028-console-identity.md) Q2): `SELECT` and `INSERT` on the staff identity tables (`platform_user`, `platform_session`, `platform_mfa_factor`, `platform_recovery_code`, `platform_mfa_challenge`, `platform_one_time_code`, `platform_known_device`, `platform_mail_outbox`), `UPDATE` only on the columns its services change, and `SELECT`, `INSERT` on `platform_audit_event`. **No `DELETE` or `TRUNCATE` anywhere:** a factor, code or session is retired by a timestamp. Each later slice grants its own | The platform API ([spec 0027](specs/0027-console-shell.md) P5). S3 ([spec 0031](specs/0031-seeing-what-happened.md)) adds: reads and inserts on the verification runs and rollups, updates of their named columns, reads and inserts only on `platform_access_review` (a review can't be changed), and `SELECT` on `tenant`'s `id`, `slug` and `short_name`, nothing else of that table [Spec 0032](specs/0032-contact-details.md): `platform_contact_change` by `SELECT`, `INSERT` and column-level `UPDATE`, no `DELETE`; `UPDATE` on `platform_user.email`, `email_verified_at` and `password_reset_required`. [Spec 0033](specs/0033-tenant-registry.md): the tenant registry by named columns, never `shard.secret_ref`, `tenant_domain.verification_token` or `tenant_data_key.wrapped_dek`; `tenant_product`, `tenant_regulatory_profile` and `tenant_branding`, without `DELETE`. [Spec 0034](specs/0034-provisioning.md): `INSERT` on `tenant` by named columns only (never `status`, `tier` or `version`, so a new institution can only start REQUESTED), `UPDATE` of `tenant.status` (going live); `provisioning_job` by named columns (inserted QUEUED by default, never reading `invite_enc`, updated only to resume), `SELECT` on `provisioning_step` and `tenant_onboarding`, and `tenant_dpa` without `DELETE`. |
| `univarse_relay_platform` | Platform DB only: `USAGE` on the schema, `SELECT` and `UPDATE (attempts, next_attempt_at, status, last_error)` on `cache_invalidation_event`, `EXECUTE` on `cache_invalidation_max_ttl()` and `purge_settled_invalidation_events(integer)`. No `INSERT`, `DELETE`, `TRUNCATE` or `TEMPORARY`, nothing on any other table. Role settings: `transaction_timeout`, `statement_timeout` and `idle_in_transaction_session_timeout` of 5 s | The worker's invalidation relay only ([§6.1](#61-platform-invalidation-capture-spec-0016-adr-031)); its URL is in `.env.worker`, never the root `.env` |
| `univarse_readonly` | `SELECT` on a curated set of reporting views. RLS still applies | Reporting, read replica |
| `univarse_audit_writer` (optional) | `INSERT` only on `audit_event` | Audit writer path |

- Revoke `UPDATE, DELETE` on `audit_event`, `ledger_entry`, `course_result`, `score_sheet_event` and `outbox_event` (except `published_at`) from `univarse_app`. Append-only is **enforced by grants**, not by convention. [Spec 0041](specs/0041-institution-profiles.md) Q4 adds `institution_profile` (the institution's snapshot of its assigned profile): the app inserts and reads it, and only the purge (the migrator) deletes it. [Spec 0042](specs/0042-org-tree.md) adds the org tree's: `org_unit_change` (the structure's effective-dated history) is append-only; the app can't delete an `org_unit` (Q5: archived, never deleted) or an `org_unit_type` (archived); it adds and removes `org_unit_type_rule` rows and adds and releases `org_unit_code` reservations, never changing either. [spec 0044](specs/0044-staff.md) adds the staff tables: `staff_change`, `staff_number` and `appointment_change` are append-only; a `staff_unit` row changes only by its one end (four columns, written once, a trigger), an `account_hold` only by its lift, and a `role_assignment` only by its revocation (`revoked_at`, `revoked_effective_at`, `revoked_by_id`, `revoke_reason`, written once; a trigger refuses any other change, and a new row whose scope its role doesn't allow). The app deletes none of them, nor a staff profile, office, appointment, body or membership; it adds and removes an office's unit types only. **Grant rows are never rewritten:** a change to an appointment revokes the rows that no longer count and adds new ones, so the history of who held what, when, is the table itself. [Spec 0047](specs/0047-programmes-and-courses.md) adds the catalogue's: `programme_change` is append-only; an `accreditation_record` changes only by its one voiding (three columns, written once, a trigger); the app deletes no programme, option or list entry, and changes no `programme_code`: an unlocked programme's is released, a locked one's stays for ever (a trigger). `course_change` is append-only and no course is deleted; a locked course's code never changes (a trigger). An equivalence's courses and programmes are only added, before its first decision row; it and its decisions change only by being decided (their own columns, once, triggers), and **a check refuses a decision by the person who proposed it**.
- **Spec 0050 Q7, the plan's own columns:** `univarse_app_platform` can't `UPDATE` `tenant.storage_limit_bytes` or `tenant_product.entitled`, and can't `DELETE` a `tenant_product` row. Only `univarse_console` changes an institution's storage limit or entitlements. The role still inserts rows, because provisioning and the seed use it.
- **Spec 0050 Q17, an institution's branding:** `univarse_app_platform` inserts a `tenant_branding` row and updates its colour, logo and who-changed-it columns by name. It can't delete a row or move one to another institution. The platform database has one role for every institution and no RLS, so **which** row is changed rests on the API taking the institution from the web address.
- **Spec 0050 Q18, letterheads:** `univarse_app` can't delete a `letterhead_version`, and updates only its content, publishing and version columns. A trigger refuses any change to a published one, and a number that isn't the next.
- **Spec 0041 Q6, the platform's `tenant_profile_assignment`:** `univarse_app_platform` (the worker, and the seed) may `SELECT`, `INSERT` and `UPDATE` only `status`, `error_code`, `assigned_at` and `updated_at`, never `DELETE`; `univarse_console` may `SELECT`. A trigger keeps what was assigned (the institution, template, version and hash) unchanged for every login, and an `ASSIGNED` row unchanged entirely. Its foreign key to `tenant` cascades, as a configuration child's; the purge deletes it explicitly.
- `PUBLIC` has no privileges. `REVOKE ALL ON SCHEMA public FROM PUBLIC`.
- The superuser/admin credential is stored in the secret manager, used only for break-glass, and audited.

## 2. Naming & column conventions

- Table names: `snake_case`, **singular** (`course_offering`). Prisma models are PascalCase and mapped with `@@map`.
- Columns: `snake_case` (`@map`). Foreign keys are `<entity>_id`.
- Primary keys: `id uuid DEFAULT uuidv7()` (time-ordered, index-friendly, not guessable in sequence).
- Every tenant table: `tenant_id uuid NOT NULL` as the **first column of every composite index and unique constraint**, plus `UNIQUE (tenant_id, id)`.
- **Every foreign key is composite on `(tenant_id, …)`** and references `(tenant_id, id)`. PostgreSQL validates FKs *without* applying RLS, so a single-column FK would let a row reference another tenant's row by UUID. The RLS checker fails any FK that doesn't include `tenant_id`.
- **Every connection runs in UTC** (`packages/db/src/pool.ts`: `-c TimeZone=UTC`). Prisma's pg adapter exchanges `timestamptz` values as zone-less UTC strings, so a session in another zone (a local install in `Africa/Lagos`, say) would store every timestamp shifted by its offset and break comparisons with SQL `now()`. Found by the outbox retry test on 2026-10-05. CI's Postgres runs in `Africa/Lagos` so that a regression fails `packages/db/test/timezone.int.spec.ts`.
- **Idle connections are kept for 5 minutes** (`packages/db/src/pool.ts`: `idleTimeoutMillis: 300_000`, plus `connectionTimeoutMillis: 5_000`; these are Prisma 6's defaults). pg's own default closes a connection after 10 s idle. Every `forTenant` operation is a transaction, and Prisma gives a transaction 2 s (`maxWait`) to get a connection. So after any short lull, a request had to open a new connection inside those 2 s. On a loaded machine that took 1–13 s, and sign-in failed with P2028 ("Unable to start a transaction in the given time"). Found by the E2E suite on 2026-10-05; `packages/db/test/pool.int.spec.ts` guards it. Size `max` against the PgBouncer budget ([10 §6](10-infrastructure-and-deployment.md)) when PgBouncer arrives.
- **Connection pool capacity ([ADR-026](19-decision-log.md), measured 2026-10-07).** Each Prisma client (the platform DB, and each shard in each API or worker process) has **10 connections** (`POOL_OPTIONS.max`). A transaction waits **2 s** for one (`TRANSACTION_OPTIONS.maxWait`). Both are set explicitly in `packages/db/src/pool.ts`, so a Prisma upgrade can't change them silently.
  - **Load per request.** Every tenant operation is a transaction: `forTenant` runs a batch transaction per operation, and `tx` an interactive one. An authenticated request runs at least two on its shard: session authentication (`SessionService.authenticate`) and the handler's own.
  - **What happens when no connection frees up in time.** Prisma throws P2028 "Unable to start a transaction in the given time". The API answers **503 `server.busy` with `Retry-After: 2`** and logs `db.connection_unavailable` at `warn` (`isConnectionUnavailable` in `packages/db`). The same applies when pg can't open a new connection within 5 s. Before this, the API returned a 500 and logged an unhandled error.
  - **What the load test found** (`apps/api/scripts/load/session-auth.mjs`; figures in [10 §4.1](10-infrastructure-and-deployment.md)). Throughput was capped by the machine (CPU), not by the pool. Twenty connections gave no more throughput and failed *sooner*, because the extra connections were opened under load inside the 2 s wait. A 5 s wait removed the 503s but turned them into 4 s responses. About 70% of the P2028s came from the handler's single-operation (batch) transaction, not from session authentication: the queue is shared by every transaction on the shard.
  - **Postgres connection cost.** Connections to a shard = processes × 10 for that shard (API and worker replicas). At the [10 §6](10-infrastructure-and-deployment.md) maximums (30 API + 20 worker replicas) that is up to 500 client connections per shard, more than Postgres' default `max_connections` of 100. PgBouncer (transaction mode) has to multiplex them before staging ([ADR-015](19-decision-log.md)). Raising `max` multiplies this by the same factor. Change it only with a new measurement and an update to ADR-026.
  - **Guards.** `packages/db/test/pool.int.spec.ts` (size, wait, classification against real Prisma errors) and `apps/api/src/shared/errors/backpressure.int.spec.ts` (503 + `Retry-After`, log event, recovery).
- Standard columns: `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at`, `created_by uuid`, `updated_by uuid`, and `version int NOT NULL DEFAULT 0` for optimistically locked entities.
- Money: `bigint` kobo, with column names ending in `_kobo`. Scores: `numeric(5,2)`. GPA: `numeric(4,2)`. Never `float`/`real`/`double`.
- Enums: PostgreSQL enums via Prisma for stable sets. Lookup tables for tenant-configurable sets (remark codes, fee categories).
- Text search: `pg_trgm` GIN indexes on name/matric fields for fuzzy search.
- Soft delete: **avoid.** Use explicit `status` (`ARCHIVED`, `VOID`, `REVOKED`). Hard delete only for true drafts and via retention jobs.

## 3. Row-Level Security (tenant isolation)

### 3.1 Policy template (applied to every tenant table in a migration)
```sql
-- generated by tools/rls/apply.ts for each tenant table
ALTER TABLE {t} ENABLE ROW LEVEL SECURITY;
ALTER TABLE {t} FORCE ROW LEVEL SECURITY;
CREATE POLICY {t}_tenant_isolation ON {t}
  AS PERMISSIVE FOR ALL TO univarse_app, univarse_readonly
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
```

### 3.2 Setting the context (Prisma extension, simplified)
```ts
export function forTenant(base: PrismaClient, tenantId: string) {
  return base.$extends({
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          const [, result] = await base.$transaction([
            base.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`,
            query(args),
          ]);
          return result;
        },
      },
    },
  });
}
```
For interactive transactions, the `TenantTx` helper runs `set_config` as the first statement inside `$transaction(async tx => …)`. **All** tenant data access goes through `TenantPrismaService`, and an ESLint rule bans importing the raw tenant `PrismaClient` elsewhere.

**A tenant client is models only ([ADR-042](19-decision-log.md#adr-042--a-tenant-client-is-models-only-raw-sql-and-transactions-go-through-withtenanttx)).** Raw SQL and `$transaction` don't get the extension's `set_config`, so through `forTenant` they would run without the tenant: forced RLS would show them nothing, and they would silently read or change nothing. They aren't in `forTenant`'s type (`TenantClient`), and calling them through a cast throws `TenantClientMisuse`. **Raw SQL and multi-statement work go through `withTenantTx`** (`ShardRegistry.tx`), whose transaction sets the tenant transaction-locally (`set_config(…, true)`) before the callback runs. Never set it for the session (`false`): behind transaction pooling it would stay on the connection for the next institution's request.

### 3.3 Enforcement in CI (`tools/rls/check.ts`)
After migrations run on the test DB, the checker queries `pg_class` / `pg_policies` and fails the build if any table in the tenant schema (except an explicit allowlist, e.g. `_prisma_migrations`):
- lacks `tenant_id`, or
- has `relrowsecurity = false` or `relforcerowsecurity = false`, or
- lacks the `tenant_isolation` policy, or
- has a unique index/constraint not starting with `tenant_id`, or
- has a foreign key that doesn't include `tenant_id`.

Policies are applied with the SQL helper `univarse_enable_tenant_rls('<table>')` (created in the first tenant migration), which enables and forces RLS and creates the `tenant_isolation` policy.

### 3.4 Isolation tests
The integration suite creates two tenants with identical data shapes and asserts, for every repository, that tenant A's context can never read, update or delete tenant B's rows. It also asserts that no context at all returns zero rows. See [12 §3](12-testing-strategy.md).

### 3.5 Connection pooling: PgBouncer in transaction mode ([spec 0017](specs/0017-pgbouncer-isolation.md), [ADR-015](19-decision-log.md))

- **What goes through it:** the app roles' connections (`univarse_app`, `univarse_app_platform`). Under transaction pooling, a server connection belongs to a client only for one transaction, then passes to another.
- **What stays direct:** migrations, `db:setup`, seeding and `rls:check`, which use the migrator's and the superuser's URLs. Prisma Migrate takes a session advisory lock, which needs a session of its own.
- **The rule: no session state in production SQL.** Anything that outlives a transaction reaches the next client:
  - the tenant context is set only with `set_config('app.tenant_id', …, true)`, as the first statement of every transaction (§3.2);
  - nothing session-scoped is used: no `SET` without `LOCAL`, `RESET`, `set_config(…, false)`, session advisory locks (only the `_xact_` variants), `LISTEN`, `PREPARE`, temporary tables (`TEMP`, or a relation in `pg_temp`), `WITH HOLD` cursors or `DISCARD`;
  - Prisma's adapter names no prepared statements.
- **The rule's check (PB4):** `apps/api/src/testing/session-sql-guard.ts`, a type-aware static check over the production TypeScript of the API, `@univarse/db` and `@univarse/crypto`. It uses spec 0015's SQL lexer, so comments and literals can't hide a form.
  - It refuses SQL it can't establish: dynamic `EXECUTE`, non-literal raw SQL, an interpolation not proven a bound parameter, and a database client converted to a type that hides its SQL methods.
  - **Its limits:** SQL inside stored functions, and code outside those packages.
- **UTC, two ways (D6):**
  - every connection sends `-c TimeZone=UTC` (`packages/db/src/pool.ts`), and PgBouncer carries that option to the server;
  - `db:setup` also gives the app roles a `timezone = 'UTC'` default, for any session that sends nothing. It is a default, not a force.
- **Authentication (PB9):** PgBouncer's `auth_file` holds each app role's SCRAM verifier, copied exactly from `pg_authid` by `db:setup`, and is owner-only. There is no forced `user=`, and the admin console belongs to `pgbouncer_admin`, which is not a PostgreSQL role.
- **Dedicated databases ([spec 0039](specs/0039-shards-and-migrations.md) PR B):** PgBouncer lists the platform and `pool_01` explicitly, and serves every dedicated database (`univarse_t_…`) through one fallback entry (`* = host=postgres port=5432 pool_size=3`). A new dedicated database therefore needs no edit or reload. The fallback reaches only databases a role may connect to:
  - the bootstrap revokes `CONNECT` on `postgres` and `template1` from PUBLIC;
  - a dedicated database grants it to `univarse_app` alone.

  The API reaches one through the `local` server's template, `DB_SERVER_LOCAL_APP_URL`, with only a dedicated database's name put in (T37). Development's and CI's PgBouncer (`pnpm db:setup`) has the same fallback entry since PR C, so the suites run through PgBouncer reach dedicated databases too.
- **Placement by level ([spec 0039](specs/0039-shards-and-migrations.md) Q7, as the owner changed it on 2026-11-24; PR C):**
  - **Pooled:** the console's create request takes the active pool with the fewest institutions not purged, among those under their `capacity`. Every pool full is 409 `provisioning.no_pool_room`.
  - **Dedicated:** the same request claims a `READY` database in its own transaction with `claim_ready_shard()`: one `UPDATE … FOR UPDATE SKIP LOCKED` statement, in a `SECURITY DEFINER` function owned by the migrator that only the console's role may execute. None ready is 409 `provisioning.no_ready_shard`, and nothing is written. A later refusal in the same transaction (a taken subdomain) gives the claim back.
  - **The database holds it** (`tenant_place`, `BEFORE INSERT OR UPDATE OF shard_id, tier`: a definer, `ENABLE ALWAYS`, checked by the capture gate). It locks the shard row; refuses a shard that isn't `ACTIVE`, a full pool, and a dedicated database that ever held an institution; and sets `tier` from the shard's kind. The migrator, the schema's owner, is exempt from the refusals (the tests' scratch shards are its); the tier follows the shard for every login.
  - **Development's and CI's pool takes 10 000 institutions** (`pnpm db:seed` sets it before seeding): their database holds hundreds of the tests' own. The stack keeps the approved 50 (`[VERIFY]`). PostgreSQL runs `BEFORE INSERT` triggers before `ON CONFLICT` is decided, so a seed's upsert counts as a placement.
- **Shard health (Q11, PR C):** the worker checks every shard not retired once a minute (`SHARD_HEALTH_INTERVAL_MS`): `SELECT 1` within 5 s, through `ShardRegistry.probe`, which skips the maintenance gate, so a shard in maintenance is checked too. It upserts `shard_health` as `univarse_app_platform`, which may insert and update only its check's columns; the console reads it.
- **Saturation:** PgBouncer's `query_wait_timeout` ending a wait in its queue is shed as `503 server.busy`, like Prisma's own transaction wait ([ADR-026](19-decision-log.md); spec 0017 PB7).
- **In the deployed path** (the local production-like stack, [spec 0019](specs/0019-local-production-stack.md)): the API's and worker's only route to PostgreSQL is PgBouncer, with client TLS required (`client_tls_sslmode = require`) and PostgreSQL verified against the stack CA (`server_tls_sslmode = verify-full`). The app connects with `sslmode=verify-full`. The migrate job connects directly, as above.
- **The evidence:** the probes and the three isolation suites run through PgBouncer in CI (`pgbouncer-isolation`), and are compared with the direct run (`pgbouncer-compare`); see [12 §3](12-testing-strategy.md).

## 4. Migrations

- **Authoring workflow (learned the hard way, 2026-10-01):** run `pnpm --filter @univarse/db migrate:new:tenant --name <x>` **once**. It writes the SQL without applying it. Append the RLS/grants SQL to that file, then apply with `pnpm db:migrate` (`migrate deploy`). **Never re-run `migrate dev`** while a created migration is pending: it applies the pending migration *as-is* (without your RLS edits) and then creates an empty follow-up migration. `rls:check` catches the missing RLS, but the local DB then needs a manual rollback.
- Tool: Prisma Migrate. **Custom SQL** (RLS policies, grants, triggers, partial indexes, `ltree`) goes in the same migration folder's `migration.sql`, appended after Prisma's generated DDL.
- **Expand → migrate → contract.** A release never removes or renames something the previous release still uses:
  1. Release N: add new column/table (nullable or defaulted), write to both, backfill in a job.
  2. Release N+1: read from new, stop writing old.
  3. Release N+2: drop old.
- Destructive statements (`DROP`, `ALTER … TYPE`, `SET NOT NULL` on big tables) need a `-- migration-approved: <reason>` annotation. **A unit test enforces it** (`packages/db/scripts/migration-approval.spec.ts`), so CI refuses a migration without one: any `DROP` but `DROP NOT NULL`, a changed type, `SET NOT NULL`, a rename or a `TRUNCATE`, in `DO` blocks too. It covers every migration from `20261206130000` (Step 2's two, the first to carry it); an older one was applied before the rule, and an applied file never changes. It doesn't judge locks or big-table safety: Squawk or similar is still to add for those.
- Big-table safety: `CREATE INDEX CONCURRENTLY` (in its own migration), add constraints `NOT VALID` then `VALIDATE`, and batch backfills (≤ 5k rows per batch).
- **Migration runner (as built, [spec 0039](specs/0039-shards-and-migrations.md) PR A):** the migrate job applies the platform's migrations first, and **a platform failure stops it and the deploy**. Then it migrates every `ACTIVE`, `MAINTENANCE` and `READY` shard in turn (pools first), each recorded in `migration_run` with what it applied and a fixed error code, each followed by `rls:check` on that database. **A shard that fails is put in `MAINTENANCE` and the job goes on**; it exits 3, and the deploy starts the release for every other shard and reports the failure in red. A run that succeeds returns a shard in maintenance to service. `--check-only` (the restore rehearsal) checks every shard and changes nothing.
- **A failed migration is not rolled back.** Prisma doesn't wrap a PostgreSQL migration in a transaction (measured in spec 0039 PR A): the statements before the failing one stay applied, and the failed migration's record blocks every later `migrate deploy` (P3009) until it's resolved. The runbook is in [10 §4](10-infrastructure-and-deployment.md).
- Every migration is tested against a copy of an anonymised production-sized dataset in staging before the prod release.

## 5. Indexing guidelines

- Index every foreign key: `(tenant_id, fk)`.
- Index common access paths:
  - `student (tenant_id, matric_number) UNIQUE`
  - `course_registration (tenant_id, student_id, semester_id) UNIQUE`
  - `course_result (tenant_id, student_id, semester_id)`
  - `payment_transaction (gateway, gateway_reference) UNIQUE`
  - `invoice (tenant_id, payer_id, session_id)`
  - `audit_event (tenant_id, entity_type, entity_id, occurred_at DESC)`
  - `outbox_event (published_at) WHERE published_at IS NULL`
- Partial unique indexes for "only one active" rules: `academic_session (tenant_id) WHERE status = 'ACTIVE'`, `hostel_allocation (tenant_id, bed_space_id, session_id) WHERE status IN ('HELD','CONFIRMED')`.
- Review `EXPLAIN (ANALYZE, BUFFERS)` for every new list/report query against staging-sized data. p95 query time budget: 50 ms for OLTP paths.

## 6. Integrity rules in the database (defense in depth)

- `CHECK` constraints: scores `BETWEEN 0 AND 100`, `amount_kobo > 0` on payments, `valid_to > valid_from`, `level IN (100..700)`.
- FKs with `ON DELETE RESTRICT` by default. `CASCADE` only for true composition (score entries of a draft sheet).
- Triggers only for: `updated_at`, the audit hash chain, preventing updates to immutable rows (belt-and-braces on top of grants), **change capture for cache invalidation** on the cached platform tables ([ADR-031](19-decision-log.md), §6.1), and **the org tree's structure** (below). **No business logic in triggers.**
- **The org tree ([spec 0042](specs/0042-org-tree.md)):** the rules live in `packages/domain`; the database holds the structural ones again, so a bug can't store a broken tree:
  - a **deferred constraint trigger** checks at commit that a unit's `path` is its parent's plus its own id (so no cycle can be stored), and that a unit placed, moved or made active again sits under an active parent whose type may contain its own. Deferred, because a move rewrites a whole subtree's paths in one statement;
  - one root per institution (a partial unique index), and only the root has no type (a `CHECK`);
  - a unit's current code is one of its `org_unit_code` reservations (a deferred foreign key), and a code is unique among every code the institution has used;
  - **the code lock:** `code_locked_at` is never cleared, and a locked unit's reservations are never released (triggers), so a code on an issued identifier never comes to mean another unit.

  The code's two checks were added `NOT VALID` (expand only: they bind every row written since, and old test leftovers in a development database stay untouched).

  **The old `kind`, `type` and `status` columns' contract** ([spec 0043](specs/0043-import-framework.md) Q18):
  - **Step 1 (P2-S2's PR 0):**
    - the code neither reads nor writes them (`@ignore` in the schema);
    - they have defaults, so a rollback image still reads every row;
    - the migration clears the codes the checks refuse (development leftovers only) and validates both checks.
  - **Step 2 (built 2026-12-06, migrations `20261206130000_org_unit_legacy_step2` and `20261206130000_retired_columns`):** drops the three columns and the `OrgUnitKind` and `OrgUnitType` enums. It ships once both of the stack's rollback releases (`releases/deploy-state.json`) are Step 1's or later: deployed after `0722cf7`, they are `0722cf7` and `95ab35e`. **From that deploy, a rollback reaches no release older than `95ab35e`.**
  - **Two retired platform columns take the same path:** `shard.is_active` (spec 0039 Q-A12) and `platform_user.totp_secret_enc` (spec 0028 Q2).
    - They've been `@ignore` in the schema since 2026-12-01, so no client built since loads them.
    - Step 2 drops them too, under the same condition (and did).

- **Imports ([spec 0043](specs/0043-import-framework.md), [spec 0044](specs/0044-staff.md) Q24):** a file's rows are staged, and a check's outcomes and a batched commit's plan written, 5,000 to a transaction, each under the import's lease, and nothing uses them until the last one ends the step; an import's steps only go forward, and a finished import's counts and `batches_done` never change (a trigger); a batched commit may also go from `COMMITTING` to `CANCELLED`. A staged row's done mark (`done_at`, its `batch` and the ids it created) is written once, with its batch (a trigger), so a resumed commit never writes a person twice.

- **Programmes ([spec 0047](specs/0047-programmes-and-courses.md), migration `20261208120000_catalogue`) is expand only,** so a rollback needs no step:
  - **no existing enum gains a value,** because an earlier release can't read one it doesn't know. An office on a programme is a `UNIT` office with `on_programme` set and no unit types: the release before lists it, and refuses to appoint anyone to it;
  - it fills the lists for institutions already live from their own profile snapshots, and adds the Programme Coordinator's office only where no office has that key.
- **Courses (migration `20261209120000_courses`) is expand only too:** new tables and types, and no rows.
- **Lock order in the catalogue:** the institution's list lock (advisory: shared for a programme's writes, exclusive for a list's), then the programme, then its units in id order. A course's write is the same, with the course in the programme's place. An equivalence's proposal takes the institution's equivalence lock (advisory, alone), so the same one can't be proposed twice at once; deciding one takes its row, then its courses in id order (`FOR NO KEY UPDATE`, so a proposal's foreign keys never wait for it). An appointment on a programme locks the programme first, then the appointment, as closing does.
- **Lock order in staff:** the people (`holdStaff`, in id order), then the programme, then the seat (`holdSeats`: one office in one place, advisory, because an empty seat has no row to lock), then the appointment. A status change takes the person's row alone, so someone being separated is given nothing at the same moment. The staff importer takes all of a batch's seats first, in one order.

- **Training sandboxes ([spec 0051](specs/0051-training-sandbox-and-import-monitor.md), ADR-044):**
  - **The kind never changes.** A trigger, on for every role, refuses a change to `tenant.kind` or `sandbox_of`, a sandbox of anything but an institution, and an address ending `-training` or `-training<n>` for an institution. A partial unique index holds one open sandbox per institution.
  - **Copying one institution into another tenant happens in one file,** `modules/sandbox/sandbox-copy.ts`, in separate transactions: a `REPEATABLE READ` read under the institution's context, then writes under the sandbox's. A test (`sandbox-copy.spec.ts`) fails if any other file does it, or if the reading part writes.
  - **Every tenant table and column is classified** in `modules/sandbox/sandbox-catalogue.ts`: copied, pointed at the sandbox's own row, made up, or left out with its reason. **A migration that adds a table or a column adds its line there,** or the build fails. When in doubt, leave it out.
  - **Lock order:** the institution's row, then its sandbox's.

### 6.1 Platform invalidation capture ([spec 0016](specs/0016-platform-invalidation-outbox.md), ADR-031)

- **Capture:** an `AFTER INSERT OR UPDATE OR DELETE` row trigger on `tenant` and `tenant_domain` (→ `uv:tenants:invalidate`) and on `tenant_product` (→ `uv:products:invalidate`) writes one row per affected tenant id to `public.cache_invalidation_event`, **in the same transaction**, whoever the writer is: the API, the seed, a migration, `psql`, a stored function or dynamic SQL. An ownership change names the old and the new tenant; a no-op `UPDATE` emits nothing; cascaded deletes and `ON UPDATE CASCADE` moves fire it too. A row holds a channel, a tenant id, a source label (`table:OP`) and bookkeeping, never row values.
- **TRUNCATE** on those three tables and on the event table is refused by a trigger, for every role (spec 0016 D1).
- **The functions:** capture and purge are `SECURITY DEFINER`, owned by `univarse_migrator`, with `search_path = pg_catalog, pg_temp` and every reference schema-qualified. No function of the capture is executable by `PUBLIC`.
- **The event table's guards hold for every role, the owner included:** a settled row can't change, and neither can its identity; status moves only `PENDING` → `PUBLISHED` or `EXPIRED`; `first_observed_at` (the first claim) and `settled_at` are stamped by the database with `clock_timestamp()`; `EXPIRED` is refused before `first_observed_at + cache_invalidation_max_ttl() + 5 s`; a row can be deleted only once settled for 24 h. `cache_invalidation_max_ttl()` equals `MAX_TENANT_CACHE_TTL_MS` (60 s, `@univarse/contracts`), which also caps `TENANT_CACHE_TTL_MS`.
- **`ENABLE ALWAYS`** on all nine triggers, so `session_replication_role = replica` can't skip them.
- **The gate:** `pnpm rls:check` fails if a trigger is missing or not `ENABLE ALWAYS`, a definer function's owner or `search_path` changes, a function becomes executable by `PUBLIC`, the app or relay role gains `TEMPORARY`, or the database's maximum TTL no longer equals the constant (`packages/db/scripts/capture-gate.ts`).
- **The relay** (`PlatformInvalidationRelay`, worker only) claims up to 200 due events with `FOR UPDATE SKIP LOCKED` and a `statement_timestamp()` cutoff, publishes one message per (channel, tenant) until a 2 s deadline, and settles them in the same transaction (a 3 s client timeout, behind the role's 5 s limits). A crash leaves them `PENDING`, so delivery is at least once; eviction is idempotent. A failed publish backs off the rest (250 ms doubling, at most 5 s). Settled events are purged after 24 h, at most 1 000 a minute.
- **Open by design:** the owner role, or a superuser, can still disable or drop the triggers. The gate detects that on its next run; it doesn't prevent it.

## 7. Audit log design

```sql
CREATE TABLE audit_event (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  tenant_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_type text NOT NULL,          -- USER | SYSTEM | PLATFORM_STAFF
  actor_id uuid,
  action text NOT NULL,              -- 'results.scoresheet.approve_hod'
  entity_type text NOT NULL,
  entity_id uuid,
  before jsonb, after jsonb,         -- redacted of secrets
  reason text,
  ip inet, user_agent text, request_id text,
  prev_hash bytea NOT NULL,
  hash bytea NOT NULL                -- sha256(prev_hash || canonical_json(row))
);
```
- The hash chain is per tenant. The previous hash is fetched with an advisory lock per tenant to serialise appends. Both audit writers (the institutions' and the platform's) refuse an entry with a field left out, such as who acted: hashed as absent and stored as null, it could never verify again. "Nobody" is said with null. A daily job verifies the chain and anchors the latest hash to the platform DB (and optionally external WORM storage).
- Partition by month (`occurred_at`) once volume warrants it.

## 8. Encryption of sensitive fields

- **In the deployed path** (the local production-like stack, [spec 0019](specs/0019-local-production-stack.md) C2–C4): Vault is reached only over TLS, and its file audit device records every wrap and unwrap with values HMAC'd. A Vault that can't write its audit log refuses the request, and the provider reports `provider_unavailable` (fail closed, spec 0006 E6).
- **Envelope encryption** ([spec 0006](specs/0006-envelope-encryption.md), [ADR-023](19-decision-log.md)):
  - **Keys:** a per-tenant data key (DEK) wrapped by a KEK in **Vault Transit**. The KEK is a derived `aes256-gcm96` key; the wrap context `univarse:dek:<tenantId>:<version>` binds each wrap to its tenant and version.
  - **Storage:** wrapped DEKs live in the **platform** DB (`tenant_data_key`), never in a tenant shard.
  - **Cache:** unwrapped DEKs are cached in memory for ≤ 1 h and zeroed on eviction.
  - **Fields:** AES-256-GCM with a random 96-bit IV; AAD always bound.
  - **Format:** `v2:{keyVersion}:{iv}:{ciphertext}:{tag}`. Legacy `v1:{keyId}:…` (one platform key, ADR-018, closed 2026-10-22) is decrypt-only until the v1 → v2 migration.
  - **One entry point:** all field encryption goes through `FieldCrypto` (`@univarse/crypto`); nothing else touches keys.
  - **Crypto-shredding** (offboarding) destroys a tenant's wrapped DEKs, which makes all its encrypted fields unreadable.
- Encrypted fields: NIN, TOTP secrets, outbox payloads (email bodies carry codes; AAD = tenant + event id, wiped after delivery), gateway secret keys, webhook secrets, bank details for refunds, medical notes.
- Searchable encrypted fields (e.g. NIN uniqueness) additionally store an HMAC-SHA256 **blind index** with a separate key.
- Key rotation (built, spec 0006 PR B): a new DEK version takes new writes at once. The worker's key sweep re-encrypts every registered encrypted column (`apps/api/src/shared/crypto/encrypted-columns.ts`; a test fails on any unregistered `*_enc` column), and old versions stay decryptable until destroyed. A retired version can be destroyed only after a 1 h grace period and once no value uses it. KEK rotation re-wraps DEKs through Transit `rewrap` without touching tenant data.
- **Crypto-shredding is the first step of erasure, not erasure itself** ([spec 0006](specs/0006-envelope-encryption.md), destruction boundary). Destroying the keys stops the running platform from decrypting within ≤ 1 h (at once after a restart). Erasure is complete only once every platform-DB backup taken before the destruction has expired: **up to 12 months** under the current snapshot policy (§ backups in [10 §7](10-infrastructure-and-deployment.md)). Re-applying destructions after a restore prevents re-exposure but doesn't make erasure irreversible. Per-tenant exports must never include `tenant_data_key`.

## 9. Data lifecycle and retention (summary; authoritative table in [16](16-compliance-ndpa.md))

| Data | Retention |
|------|-----------|
| Academic records (course results, transcripts, graduation) | **Permanent** |
| Financial records (invoices, payments, ledger, receipts) | ≥ 6 years after the session ends `[VERIFY]` |
| Unsuccessful applicant data | 24 months after the cycle closes, then deleted/anonymised |
| Session records, login attempts | 12 months |
| Application logs | 30 days hot, 12 months archived (no PII payloads) |
| Audit events | 10 years minimum for academic/financial actions |
| Imports ([spec 0043](specs/0043-import-framework.md) Q14) | An unfinished import expires after 7 days; a finished one's file and staged rows are deleted 30 days after it ends, or sooner (from 7 days) if the institution sets it (`imports.retentionDays`, [spec 0050](specs/0050-settings-integrations-branding.md) Q6). Its record (who, when, the counts) is kept, as audit is |
| Offboarded tenant data | Archived 60 days after offboarding starts (14 more once, on request); then purged by two people with `pnpm stack:purge` ([spec 0038](specs/0038-offboarding-and-purge.md)): keys destroyed first, then its rows (its audit trail included), files and platform records; a certificate of deletion states when the last backup holding any of it is deleted |

## 10. Backups (summary; detail in [10](10-infrastructure-and-deployment.md))

- Managed Postgres with continuous WAL archiving: **PITR ≥ 14 days** (prod 35 days).
- Nightly encrypted **logical per-tenant exports** (by `tenant_id`), because a pooled DB can't be restored for one tenant from a physical backup. These exports are the tool for single-tenant recovery and offboarding.
- Quarterly **restore drills** (full cluster and single tenant), with timings recorded.

## 11. Seed and test data

- `packages/db/seed/`: deterministic seed with two tenants (`demo-uni`, `test-poly`), realistic Nigerian names, every role, a full academic year, and sample payments in gateway **test** mode.
- **Production data never leaves production.** Staging uses synthetic data or an anonymised copy (names, emails, phones, NIN, DOB shifted; scores kept) produced by a reviewed anonymisation script.
