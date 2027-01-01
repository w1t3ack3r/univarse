# 19 — Decision Log (ADRs)

Architecture Decision Records, newest at the bottom. **Status:** Proposed → Accepted → (Superseded by ADR-nnn | Deprecated). Never edit an accepted ADR's decision. Supersede it with a new one.

### Template
```
## ADR-NNN — Title
Status: Proposed | Accepted (YYYY-MM-DD) | Superseded by ADR-XXX
Context: the forces at play, the problem.
Decision: what we will do.
Consequences: positive, negative, follow-ups.
Alternatives considered: option — why not.
```

---

## ADR-001 — Record architecture decisions
**Status:** Accepted (2026-09-30)
**Context:** A long, solo + AI-assisted build loses the "why" quickly. v0 decisions (Laravel service, DB-per-tenant, JWT in localStorage) left no rationale.
**Decision:** Every significant technical decision is an ADR in this file. Docs in `docs/` are updated in the same PR.
**Consequences:** A small overhead per decision. Future changes are cheaper and safer.

## ADR-002 — Single-language TypeScript monorepo; drop the Laravel service
**Status:** Accepted (2026-09-30)
**Context:** v0 had Next.js, an Express auth service, and an untouched Laravel skeleton meant for "academic" features. Two languages double tooling, security scanning, images and the knowledge needed.
**Decision:** TypeScript for all apps and packages in one pnpm + Turborepo monorepo. Shared zod contracts give type safety across the API boundary.
**Consequences:** One toolchain, shared types, simpler CI. PHP ecosystem packages aren't used.
**Alternatives:** Laravel for the backend (mature, batteries-included, but a second language and no shared types). Go (performance we don't need, slower iteration).

## ADR-003 — Modular monolith on NestJS (Fastify adapter)
**Status:** Accepted (2026-09-30)
**Context:** Many tightly-linked domains (registration ↔ fees ↔ results) that need transactional consistency. Solo operator. Microservices would add distributed transactions, more deployments and network failure modes.
**Decision:** One backend deployable (`apps/api`) with strict internal module boundaries ([02 §6](02-architecture.md)), two entrypoints (HTTP, worker). NestJS for DI/guards/modules, Fastify for throughput.
**Consequences:** Simple ops and ACID across modules. Boundaries must be enforced by lint/CI to avoid a big ball of mud. A module can be extracted later if it's ever justified.
**Alternatives:** Plain Express (v0: little structure at scale). Microservices (premature). tRPC-only (weak for the public/OpenAPI and webhook surfaces).

## ADR-004 — Tenancy: pooled databases with forced RLS by default, dedicated databases on demand
**Status:** Accepted (2026-09-30)
**Context:** v0 used DB-per-tenant, but its IT-admin code wrote to a shared DB, so isolation depended on every query being right. Per-tenant DBs complicate migrations, pooling and cross-tenant ops. Some institutions may contractually require their own database.
**Decision:** All tenant tables carry `tenant_id` with **ENABLE + FORCE RLS** policies bound to a transaction-local `app.tenant_id`. The app role can't bypass RLS. Tenants live in **pool shards** by default. A **dedicated shard** (same schema, same RLS) is available per tenant. The tenant registry maps tenant → shard.
**Consequences:**
- The database enforces isolation, so a forgotten `where` fails closed.
- One migration path.
- Cheaper to operate.
- Single-tenant restore needs logical per-tenant exports (built in).
- Noisy neighbours are mitigated by rate limits and by promoting big tenants.
- Every transaction runs a `set_config` (negligible cost).
**Alternatives:** DB-per-tenant only (ops burden). Schema-per-tenant (Prisma friction, catalog bloat). App-level filtering only (one bug = breach).

## ADR-005 — Server-side sessions in HttpOnly cookies
**Status:** Accepted (2026-09-30)
**Context:** v0 stored JWTs in `localStorage` (XSS-exfiltratable) and had hard-to-revoke tokens. We need instant revocation (role removal, compromised accounts) and step-up tracking.
**Decision:** Opaque random session IDs in `__Host-` HttpOnly Secure SameSite=Lax cookies. Session state is in Redis with a durable Postgres record. Fetch-Metadata/Origin checks for CSRF.
**Consequences:** Immediate revocation and a simple client. Needs a Redis lookup per request (cached, cheap). Future mobile apps will use a separate token flow (OAuth 2.1 + PKCE) via a new ADR.
**Alternatives:** JWT access + refresh tokens (revocation complexity, larger attack surface in the browser).

## ADR-006 — Prisma ORM, with SQL for RLS, grants and advanced constraints
**Status:** Accepted (2026-09-30)
**Context:** The developer knows Prisma. We need type-safe queries, migrations, and full control over PostgreSQL security features.
**Decision:** Prisma for models, queries and migrations. Custom SQL appended to migrations for RLS policies, grants, partial indexes, triggers and extensions. Tenant access only via a client extension that sets RLS context.
**Consequences:** Productivity and type safety. Some SQL lives outside the Prisma schema (checked by the RLS checker and migration linter). Complex reporting queries use typed raw SQL (`$queryRaw` tagged templates / TypedSQL).
**Alternatives:** Drizzle (closer to SQL and great RLS ergonomics, but a learning curve), Kysely (query builder only). Revisit if Prisma blocks RLS patterns.

## ADR-007 — Same-origin API behind the edge; separate console host
**Status:** Accepted (2026-09-30)
**Context:** Cross-origin API calls need CORS and third-party-cookie workarounds. Platform administration is the highest-value target.
**Decision:** The edge routes `https://{tenant-host}/api/*` to the API and everything else to Next.js. The platform console lives on `console.univarse.ng` with its own cookie, CSP and IP allowlist. Webhooks use `api.univarse.ng` (cookie-less).
**Consequences:** No CORS. First-party cookies. A clean blast-radius separation for the console.

## ADR-008 — Transactional outbox + BullMQ for async work
**Status:** Accepted (2026-09-30)
**Context:** Cross-module reactions (payment → unlock registration, publication → notifications) must not be lost or duplicated, and must not run inside request latency.
**Decision:** Domain events are written to `outbox_event` in the business transaction. A relay publishes them to BullMQ queues on Valkey/Redis, and consumers are idempotent.
**Consequences:** At-least-once delivery with idempotent handlers. Redis is operationally required. The outbox table needs cleanup.
**Alternatives:** Direct enqueue after commit (lost events on crash). Kafka/RabbitMQ (heavier to operate than needed).

## ADR-009 — Money as integer kobo; exact decimals for academic maths
**Status:** Accepted (2026-09-30)
**Decision:** Monetary values are `bigint` kobo in the DB and code (`Kobo` branded type), formatted only in the UI. Scores/GPAs use `numeric` in the DB and `decimal.js` in code, with rounding rules from tenant config.
**Consequences:** No float drift in invoices or CGPA boundaries. Slightly more verbose code.

## ADR-010 — Gotenberg for PDF generation
**Status:** Accepted (2026-09-30)
**Context:** Transcripts, receipts, dockets and letters need pixel-accurate, printable output. Embedding Chromium in the API image enlarges the attack surface and image size.
**Decision:** HTML/CSS templates are rendered to PDF by an internal Gotenberg service (network-isolated, JavaScript disabled), called only from the worker.
**Consequences:** The main images stay small and hardened. One more internal service to operate.
**Alternatives:** Playwright in the worker image (heavier image, broader attack surface), react-pdf (limited layout fidelity).

## ADR-011 — Institutions own their payment gateway accounts
**Status:** Accepted (2026-09-30)
**Context:** Collecting fees on behalf of institutions would put UniVarse in a payment-intermediary role (licensing, liability, reconciliation of settlements). Federal institutions must use TSA/Remita.
**Decision:** Each tenant connects its own Paystack, Remita, Flutterwave or Credo credentials (Credo added 2026-12-24, [spec 0050](specs/0050-settings-integrations-branding.md)). Funds settle directly to the institution. UniVarse orchestrates, verifies and reconciles. Its own revenue comes via separate platform billing.
**Consequences:** Lower regulatory exposure. Secrets per tenant must be encrypted and handled carefully. Onboarding includes gateway setup.

## ADR-012 — Permission-driven staff workspace instead of per-role portals
**Status:** Accepted (2026-09-30)
**Context:** v0 built separate portals (`/it-admin`, `/dean`, …), duplicating layouts and logic. Real staff hold several roles at once (Lecturer + HOD + Level Adviser), and roles differ per institution.
**Decision:** One `/staff` workspace. Navigation and actions are derived from effective permissions and scopes. Student, applicant and console surfaces remain separate.
**Consequences:** No duplicated screens, and custom roles work automatically. It needs a well-designed permission catalog and nav registry.

## ADR-013 — Rebuild in place; pin a proven toolchain for Phase 0
**Status:** Accepted (2026-09-30)
**Context:** We rebuild inside the existing folder. The v0 prototype is preserved in git as tag `v0-prototype` (secrets scrubbed). At rebuild time the newest majors were TypeScript 7 (native compiler), NestJS 12, Vitest 5 and pnpm 12. Decorator support, ecosystem compatibility and config changes in those majors weren't yet verified for this stack.
**Decision:** Phase 0 pins TypeScript ~5.9, NestJS 11, Prisma 7 (the `prisma-client` generator + `@prisma/adapter-pg`), Vitest 3, pnpm 10 and Node 24 LTS. Upgrading to the newer majors is a scheduled task after Phase 0 exit, done one major at a time with CI green.
**Consequences:** A known-good foundation now, and a small upgrade task later. The docs mention "NestJS 11" deliberately.

## ADR-014 — Explicit tenant context instead of AsyncLocalStorage
**Status:** Accepted (2026-09-30). Amends [02 §7.2](02-architecture.md) (sequence diagram and rule 3).
**Context:** The blueprint planned an AsyncLocalStorage (ALS) store holding `{tenantId, userId, perms}`, read implicitly by the DB layer. ALS context can be lost across some async boundaries (event emitters, pooled callbacks, some library hooks). A lost context either fails confusingly or, worse, invites "fallback" code. Implicit globals also hide which code touches tenant data.
**Decision:** Tenant context is **passed explicitly**. `TenantGuard` resolves the tenant from the Host and attaches `TenantContext` to the request. Handlers receive it via `@CurrentTenant()` and pass `(shardId, tenantId)` to `ShardRegistry.forTenant()` / `ShardRegistry.tx()`. Jobs carry `tenantId` in their payload and do the same. There are no module-level "current tenant" variables anywhere.
**Consequences:** One extra parameter per call chain. Tenant data access is grep-able and obvious in review. RLS remains the enforcement layer either way: a missing context still fails closed at the database.
**Alternatives:** ALS (implicit, fragile). Request-scoped Nest providers (a DI performance cost on every request, and still implicit).

## ADR-015 — Local development topology (Phase 0) vs. the planned stack
**Status:** Accepted (2026-09-30). Amends [10 §4](10-infrastructure-and-deployment.md).
**Context:** The blueprint's `compose.dev.yml` lists Postgres, PgBouncer, Valkey, MinIO, Mailpit, Gotenberg and ClamAV. The dev machine already runs PostgreSQL 18 natively, and the network is slow (large image pulls take a long time and time out).
**Decision:** Introduce each dependency **when the first feature needs it**, and record the gap explicitly:

| Dependency | Planned | Phase 0 status | Added when |
|---|---|---|---|
| PostgreSQL 18 | compose | **Native host install** (`pnpm db:setup` creates least-privilege roles). CI uses the `postgres:18` service container | — |
| PgBouncer (transaction mode) | compose + prod | **CI-job half closed** ([spec 0017](specs/0017-pgbouncer-isolation.md), 2026-10-16): the isolation suites and the pooling probes run through PgBouncer in transaction mode in CI (`pgbouncer-isolation`), compared with the direct run (`pgbouncer-compare`); locally through `tools/pgbouncer/run.mjs`. **Still open:** PgBouncer in the deployed path; the app connects directly outside those runs. RLS context is transaction-local (`set_config(…, true)`), now proven, not only argued | PgBouncer in the local production-like stack (ADR-030, roadmap item 7.1), with TLS, per-role pools and sizing |
| Valkey | compose | **Running** (compose, hardened, 127.0.0.1) | Now: rate limits |
| Mailpit | compose | **Running** | Now: activation codes |
| S3-compatible storage | MinIO | **Not yet.** MinIO's community image distribution changed in 2025 `[VERIFY]`. Evaluate MinIO vs Garage/SeaweedFS behind the S3 API | Files module (uploads) |
| Gotenberg, ClamAV | compose | Defined under the `docs` profile, not pulled | Documents / uploads |

**Consequences:** Faster Phase 0. The Postgres versions in dev and CI must match (both 18). A PgBouncer compatibility gap exists until staging, mitigated by the transaction-local design and a planned CI job.

## ADR-016 — Password hashing with Node's built-in Argon2id
**Status:** Accepted (2026-09-30)
**Context:** [08 §3.1](08-security.md) mandates Argon2id. The `argon2` npm package is a native addon: an install script plus prebuilt binaries, which is supply-chain surface ([09 §1](09-container-security.md)). Node ≥ 24.7 ships `crypto.argon2()`.
**Decision:** Use `crypto.argon2('argon2id', …)` with `m=19456 KiB, t=2, p=1`, a 16-byte salt and a 32-byte tag, stored as a standard PHC string (`$argon2id$v=19$m=…,t=…,p=…$salt$hash`) so we can rehash or migrate later. Measured at ~260 ms per hash on the dev machine.
**Consequences:** No native dependency. The API is marked experimental in Node 24, so pin the Node minor in images, cover it with tests (known-answer + round-trip), and keep the PHC format so we can switch implementations without resetting passwords.

## ADR-017 — Security overrides for transitive pins; dependency audit gate
**Status:** Accepted (2026-10-01)
**Context:** Enabling Dependabot surfaced 30 alerts on day one. `nodemailer` 7.x had high-severity advisories, including cross-tenant SMTP credential disclosure through a process-global DNS/TLS cache. `@nestjs/platform-fastify` 11.2.x pins `fastify` **exactly** to 5.11.3, which is affected by an X-Forwarded-\* spoofing advisory and a schema-validation bypass (fixed in 5.12.1). The Prisma CLI pulls vulnerable `mysql2` (never executed: we use `pg`) and `deepmerge-ts`.
**Decision:**
1. Upgrade direct dependencies to patched versions: nodemailer ^10.0.11, vitest ^4.1.11 (the smallest patched major, not 5).
2. Where a framework pins a vulnerable transitive version, use **`pnpm.overrides`** to the version the framework's *next* major already ships (fastify 5.12.5, the same version NestJS 12 uses), and only after the full suite passes.
3. CI runs `pnpm audit --audit-level high` right after install. A high or critical advisory fails the build.
**Consequences:** Overrides must be revisited on every framework upgrade and removed once the framework catches up. The NestJS 12 upgrade (ADR-013) will retire the fastify override. The audit gate can block unrelated PRs when a new advisory lands. That's intended: fix or explicitly document an exception with an expiry.

**Override log:**
- `vite >=7.3.8 <8` (2026-12-17, raised in #245 under Auto-fix; was `>=7.3.7 <8`, set in #83 for GHSA-587h-7wmj-h5pm): GHSA-p4f5-76q4-ffq7, critical, a network-exposed Vite dev server allows remote code execution (7.0.0 to 7.3.7, fixed in 7.3.8, published 2026-11-09). It reaches us only through test tooling (`apps/api → unplugin-swc → unplugin → vite`, and vitest), never a deployed image, and we never run Vite's dev server; the gate failed #245, as intended. 7.3.8 has the same dependencies as 7.3.7. Unit suites passed on it (API 500, web 80, domain 550, api-client 17). **Remove** with the vite override once vitest and unplugin-swc require a patched Vite;
- `semver >=6.3.2 <7` for `semver@>=6.0.0 <6.3.2`, and `semver >=7.8.6 <8` for `semver@>=7.0.0 <7.8.6` (2026-12-16, owner decision): CVE-2026-137201 (GHSA-rfgr-cjwv-66j6), moderate, a ReDoS in parsing a version range (fixed in 6.3.2 and 7.8.6, both published 2026-11-02). It reaches us only through dependencies (among them bullmq, sharp and the build and test tooling), which parse their own ranges; nothing of ours passes an untrusted range to it. osv-scanner's gate (spec 0024) blocked every branch the day it was published. Remove the overrides once the dependencies ship the fixed versions themselves.
- `effect >=3.22.1 <4` for `effect@>=3.0.0 <3.22.1` (2026-11-22, owner decision): CVE-2026-121707, high, a ReDoS in `Schema.TemplateLiteral`'s compiled regex (fixed in 3.22.1). It came in through the Prisma CLI (`@prisma/client` 7.10.0 → `prisma` → `@prisma/config`, which pins `effect` 3.20.0 exactly) and shipped in the api and migrate images, where only Prisma's own config loading uses it, never request input. Every 7.x release still pins 3.20.0 and Prisma 8 is a release candidate, so the override takes 3.22.4, the same major. It stopped the S7 PR D release's image gate. Prisma generate, the migrations, the offboarding and purge integration suites and the API's unit suite pass on it. **Remove** once `@prisma/config` requires ≥ 3.22.1.
- `fastify 5.12.7` (2026-10-23, owner decision): was 5.12.5. GHSA low, a header-validation bypass through case-sensitive `propertyNames` (5.12.2–5.12.5, fixed in 5.12.6). Not reachable in our code (requests are validated by zod in the handlers, never by Fastify route schemas), but 5.12.7 is what NestJS 12 (12.2.0) ships, which is this ADR's rule. `@nestjs/platform-fastify` 11.2.7 still pins 5.11.3, so the override stays until the NestJS 12 upgrade (ADR-013) retires it. `pnpm audit` is clean at every level after it.
- `source-map-js >=1.2.2 <2` (2026-10-06): GHSA-68fv-2mgg-jv7q, high; a crafted source map ties up the event loop. It reaches us only through build and test tooling (`unplugin-swc → vite → postcss`), never the API runtime. It blocked the route-sweep PR (#25), which is the gate working as intended. Pinned after the full suite passed (build, lint, unit, integration, E2E 30). **Remove** once `postcss` depends on `source-map-js` 1.2.2 or later.

## ADR-018 — Direct field encryption with one server key (temporary deviation from envelope encryption)
**Status:** **Closed (2026-10-22).** Accepted as a temporary deviation on 2026-10-01; superseded by envelope encryption ([spec 0006](specs/0006-envelope-encryption.md), [ADR-023](#adr-023--key-encryption-key-in-self-hosted-vault-transit-envelope-encryption)), now running on the deployed path as ADR-030 requires.
- **The closing evidence** is the owner's release of `main` at `f6abefad63963b98a7c9cb89e4820e33a1d984f9` (2026-10-22), verified independently against `infra/signing/cosign.pub` and deployed to the local production-like stack:
  - the API and worker reach Vault only over TLS (`https://vault:8200`), with its file audit device recording every wrap and unwrap as HMACs, and failing closed when it can't ([spec 0019](specs/0019-local-production-stack.md) C2–C4);
  - the deployed images refuse a plaintext Vault at start: given `http://vault:8200`, the API and the worker each exited 1, naming the rule (C1);
  - the stack is never given the legacy single key (`DATA_ENCRYPTION_KEY`), so everything it stores is envelope-encrypted.
- **What remains:** the decrypt-only `v1` read path, for development databases older than spec 0006, until the v1 → v2 migration's contract step removes it (spec 0006 E9).
- **The original record follows, unchanged.** It does not implement the envelope scheme in [07 §8](07-data-and-database.md) or spec 0001 M1, and it had to be closed before staging.
**Context:** TOTP secrets must never be stored in plaintext (spec 0001 M1). The target design is envelope encryption: a per-tenant DEK wrapped by a KMS key. No KMS exists in Phase 0 (no cloud environment yet).
**What is implemented (be precise):** **direct** encryption. Each secret is encrypted with **one platform-wide key**. There is **no data key and no separate wrapping key**, so this is *not* envelope encryption (OWASP Cryptographic Storage: a DEK protected by a separate KEK). AAD binding (below) is a different property: it stops ciphertext being moved between rows or tenants, but it does nothing to protect or separate keys.
**Decision:** AES-256-GCM with a 96-bit random IV, stored as a versioned string `v1:<keyId>:<iv>:<ct>:<tag>`. **AAD = `<tenantId>:<userId>:<purpose>`**, so a ciphertext copied to another row or tenant fails authentication. Phase 0 reads one key from `DATA_ENCRYPTION_KEY` / `DATA_ENCRYPTION_KEY_ID` (secret manager in deployed environments, `.env` locally, generated per run in CI). The keyring already supports multiple key IDs for rotation.
**Consequences:** One platform-wide key until KMS exists: a leaked key exposes **all tenants'** TOTP secrets, there is no per-tenant crypto-shredding on offboarding, and rotation means re-encrypting every value. Mitigations: the key lives only in the secret manager, never in the DB; AAD binding; rotation path ready. **Exit criteria (before staging):** per-tenant DEKs, wrapped by a KMS key (KEK), unwrapped in memory with a TTL cache. New format `v2:<kekId>:<wrappedDekRef>:…`, a background re-encryption of `v1` values, and a test proving a tenant's values become undecryptable when its DEK is destroyed. The `v1` format keeps the key ID, so existing values remain decryptable during migration.

## ADR-019 — Phase 0 outbox worker without BullMQ
**Status:** Accepted (2026-10-04). Defers part of ADR-008. **Owner decision (2026-10-23):** stays deferred; Phase 0 closes without it. Built in **Phase 1** with the provisioning job, the first job its revisit trigger names ([18](18-roadmap.md)). **Superseded for new jobs by [ADR-036](#adr-036--bullmq-arrives-for-provisioning-with-postgres-as-the-system-of-record-the-provisioning-key-is-split) (2026-11-12);** the tenant outbox keeps its Postgres claim.
**Context:** ADR-008 plans outbox rows relayed to BullMQ. Phase 0 has one side effect (email) and must make it durable now (spec 0001 R15a). BullMQ adds a second persistence layer (Valkey) and relay code before there's any fan-out need.
**Decision:** A worker entrypoint claims due `outbox_event` rows directly with `SELECT … FOR UPDATE SKIP LOCKED` under each tenant's RLS context, with exponential backoff and a dead state after 8 attempts (spec 0002 Part B). Payloads are field-encrypted and wiped after delivery.
**Consequences:** Postgres is the only system of record for side effects, and claiming is transactional. Polling adds latency (seconds) and load proportional to the poll interval times the number of tenants. **Revisit trigger:** more than one job type that needs priorities, fan-out or rate-limited queues, or polling load that becomes visible in DB metrics.

## ADR-020 — Product-suite architecture: independently enabled, isolated products in one codebase
**Status:** Accepted (2026-10-04). Refines ADR-003 (modular monolith) and ADR-012 (one staff workspace).
**Context:** UniVarse is an ecosystem of products (Core, Admissions, Bursary, Academics, Teaching & Learning, Assessment/CA CBT, Student Affairs, Helpdesk & Comms, Reporting; [01 §5.1](01-product-brief.md)). Like a workspace suite, each must work **on its own and with the others**: institutions enable products independently, and a spike or failure in one (e.g. 2,000 students starting a CA test at once) must not degrade another (e.g. fee payment). A single undifferentiated process can't guarantee that.
**Decision:**
1. **Products are first-class in the code.** Every NestJS module declares the product it belongs to. Cross-product interaction goes only through that product's published service contract or its domain events (outbox). No product reads another product's tables (already ADR-003 rule 1; now also enforced across products by dependency-cruiser).
2. **Entitlements are enforced server-side.** A platform-managed `tenant_product` registry (cached) plus a route-level `@Product('assessment')` declaration. Requests to a disabled product get `404` (it doesn't exist for that tenant), and jobs for disabled products are skipped. Hiding it in the UI alone isn't enough.
3. **Runtime roles, configured not coded.** One image. Each process starts with `PRODUCTS=…` and mounts only those products' controllers and consumers:
   - `api` (Core + Admissions + Bursary + Academics + Student Affairs + Helpdesk + Reporting)
   - `api-learning` (Teaching & Learning + Assessment HTTP)
   - `realtime` (WebSocket/SSE for live lecture engagement and CBT session heartbeats)
   - `worker` (per-product queues)

   The edge routes by path prefix. In dev everything can run in one process (`PRODUCTS=all`).
4. **Bulkheads per product:** separate DB connection-pool budgets (PgBouncer pools per runtime role), separate job queues with their own concurrency caps, per-product rate-limit buckets, timeouts and circuit breakers on any cross-product call, and per-product SLO dashboards.
5. **Shared foundations stay shared:** identity, permissions, audit, tenancy and the design system are Core and used by every product.

**Consequences:** Products can be scaled, deployed (same image, different role) and degraded independently. The extra discipline required is contracts and events over direct calls, and product declarations on every module and route. Cost: more processes to operate in prod. The split is by configuration, so it can start as one process and divide when load demands. **Test obligation:** a cross-product isolation load test (saturate Assessment, assert Bursary p95 within SLO) is a GA gate ([01 §7](01-product-brief.md)).
**Alternatives:** Microservices per product (distributed transactions and an ops burden for one team). A single process (no isolation guarantee).

## ADR-021 — Federation principles for future inter-institution access ("campus embassies")
**Status:** Accepted as **design principles only** (2026-10-04). Nothing is built yet ([01 §5.5](01-product-brief.md)).
**Context:** The long-term vision is that a student of one UniVarse institution can attend classes or take tests at a nearby UniVarse institution, so each campus acts as an "embassy" for the others. This must never be achieved by weakening tenant isolation (ADR-004).
**Decision (constraints any future design must satisfy):**
1. **Each institution remains the data controller of its own students** (NDPA). There are no shared tables or cross-tenant reads. All cross-institution interaction is **platform-mediated**, through the control plane.
2. **Explicit bilateral federation agreements** (home ↔ host), scoped to named offerings or tests, time-bound, revocable, and audited on both sides. No agreement, no access.
3. **Guest access, not membership.** The host sees a minimal, purpose-limited guest projection (name, home matric, photo for identity checks). The student's account and record stay at home. Identities remain per tenant. An optional platform-level "UniVarse ID" linking accounts would need the student's explicit consent and its own ADR.
4. **Results flow home as signed records** (host-signed, verifiable). The home institution's grading and approval rules apply. The host never writes to the home tenant directly.
5. **Lawful transfer between controllers** (DPA between institutions and a documented lawful basis) before any personal data crosses tenants.

**Consequences:** Today's code must not assume a person belongs to two tenants, and must not add cross-tenant joins. Both are already prevented by RLS and composite FKs. A future "federation" control-plane module will own agreements and signed record exchange.

## ADR-022 — UniVarse Live: our own live-lecture experience on a self-hosted open-source media server
**Status:** Accepted (2026-10-05). Supersedes the "integrate Meet/Zoom/Jitsi" row in [05 §18](05-modules-and-features.md).
**Context:** Live lectures should feel built for UniVarse: joined from the course page, access by registration, automatic attendance, our polls and Q&A in the call, recordings in the course space, all under our audit and tenant isolation. Building a real-time media engine (WebRTC SFU, TURN, simulcast, recording) from scratch is years of specialist work and not where UniVarse differentiates.
**Decision:** **Own the experience, not the codec.** Self-host an open-source SFU (**LiveKit**, preferred: Apache-2.0, server SDKs, recording/egress). Everything around it is UniVarse:
- room creation per live session,
- short-lived join tokens minted by our API only for registered members (permissions by role: lecturer publishes, students subscribe and request to speak),
- attendance from presence plus the existing check-in,
- polls/Q&A on the `realtime` role,
- recordings stored as course materials (scanned, presigned),
- every join, leave, role change and recording action audited.

**Designed for Nigerian networks:** audio + slides by default, video optional, simulcast with low layers, adaptive bitrate, low-data mode, and short downloadable recordings for students who missed it.
**Video is optional but implemented** (confirmed 2026-10-05): it ships in Phase 4c, not as a later add-on. Every session starts in audio + slides. The lecturer can turn on camera and screen share at any time, and the institution can allow or disallow student cameras per course. Each participant can choose to receive audio-only (low-data mode) whatever the others publish. Recordings follow the session's mode, so a video session also gets an audio + slides rendition for low-data download.
**Consequences:** We run media infrastructure: SFU nodes, TURN, egress bandwidth (cost-tracked per tenant) and recording storage. It's a separate product capability within Teaching & Learning (entitlement `teaching`, sub-feature flag `teaching.live`). It needs its own load test (target: 300 participants per room on constrained bandwidth). **Phasing:** in-lecture engagement (attendance/polls/Q&A for in-person lectures) ships in Phase 4b. UniVarse Live (media) follows as Phase 4c, after a cost and bandwidth spike.
**Alternatives:** Pure integration with Meet/Zoom (fast, but outside our identity, audit and data control). Building an SFU from scratch (excessive effort and risk).

## ADR-023 — Key-encryption key in self-hosted Vault Transit (envelope encryption)
**Status:** Accepted (2026-10-05). Implements spec 0006 D1. Together with spec 0006, it closes the ADR-018 deviation once staging runs it.
**Context:** Spec 0006 needs a key-encryption key (KEK) that wraps per-tenant data keys (DEKs) and never lives in a database or in application memory. Options were a cloud KMS (AWS KMS `af-south-1`), self-hosted HashiCorp Vault Transit, or a KEK held in the secret manager.
**Decision:** **HashiCorp Vault, Transit secrets engine**, run by UniVarse.
- **The KEK** is a Transit key of type `aes256-gcm96` with `derived=true`. Each wrap and unwrap passes a **context** of `univarse:dek:<tenantId>:<version>`, so Vault derives a distinct key per tenant DEK. A wrapped DEK moved to another tenant or version will not unwrap (spec 0006 E2).
- **The app only calls `transit/encrypt` and `transit/decrypt`.** Its Vault policy allows nothing else. Key creation and rotation (`transit/keys/<name>/rotate`, `rewrap`) are operator actions under a separate policy.
- **Authentication:**
  - Local: a dev-mode token.
  - Deployed: AppRole, with the secret ID delivered by the secret manager. Kubernetes auth comes when Phase 3 moves to k8s.
  - Vault runs with TLS on a private network, never exposed to the internet.
- **Local and CI** run a Vault dev server (pinned image). The `local` provider remains for unit tests only.
- **Built against the Transit HTTP API that OpenBao also implements**, with no Vault-Enterprise features, so OpenBao is a drop-in replacement.

**Licence note:** Vault is under the Business Source License 1.1 since August 2023. Using it to protect our own service is permitted; offering Vault itself as a competing product is not, and we won't. **OpenBao** (Linux Foundation, MPL-2.0) is the API-compatible fork, and our exit if the licence terms or pricing change.
**Consequences:**
- **We operate Vault:** HA (3-node Raft) before production, unseal (auto-unseal via a cloud KMS or a transit seal when we move to managed infrastructure), Raft snapshots in the backup plan, audit devices enabled, and the KEK version recorded on every wrapped DEK.
- **Cost:** a Vault call per uncached DEK, made cheap by the 1-hour DEK cache (spec 0006 E5).
- **Availability:** a Vault outage blocks only tenants whose DEK isn't cached (spec 0006 E6, fail closed). Vault availability belongs in the staging and production SLOs.
- **Dedicated in-country deployments:** these get their own Vault (or OpenBao), which suits Nigerian data-residency requirements.

**Alternatives:**
- **AWS KMS:** less to operate, but ties keys to one cloud and doesn't fit in-country dedicated deployments.
- **Secret-manager KEK:** the KEK sits in process memory. Acceptable only as a stop-gap, and not chosen.

## ADR-024 — Local-first until the application is complete; cloud staging deferred
**Status:** Accepted (2026-10-05, owner decision). **Superseded in part by ADR-030 (below, 2026-10-12):** the staging criteria are no longer deferred; they're local requirements.

**Context:** [Spec 0008](specs/0008-staging-environment.md) planned AWS staging at about $190/month (partly verified). The application work (settings, the API isolation route sweep, uploads, API contracts, observability) doesn't need the cloud.

**Decision:**
- Build and verify everything locally (compose, real Vault, real Postgres) and in GitHub CI.
- Cloud staging waits until the application is complete. Spec 0008 stays as the plan for then, with its estimate.
- When it's useful, a **local staging profile** rehearses what staging was for:
  - production images under the hardening rules;
  - HTTPS with a local certificate authority installed on test devices, for real `Secure` cookies and an enforced CSP;
  - Vault with TLS and its audit device;
  - LAN access for real phones, through a name that resolves to the host (e.g. `*.<lan-ip>.sslip.io`).

**Consequences:**
- **Phase 0 can't fully close.** Its staging-only exit criteria are recorded as **deferred**, not done:
  - CSP and HTTPS cookies on staging;
  - an automatic deploy from `main`;
  - backups with a rehearsed restore;
  - ADR-018 closure, which needs staging to run the `vault` provider.
- **Image scanning and signing don't need staging.** They move into CI.
- **The developer machine is the only copy** of local Vault keys and data. It holds synthetic data only, never real personal data.
- **Docker needs about 8 GB** once ClamAV and Gotenberg run.

## ADR-025 — SeaweedFS as the local and CI S3-compatible store (MinIO is unmaintained)
**Status:** Accepted (2026-10-06). Resolves the S3 row ADR-015 deferred ("Evaluate MinIO vs Garage/SeaweedFS", milestone: files module).

**Context:** The blueprint named MinIO for local object storage. On 2026-10-06 its open-source server repository (`minio/minio`) is **archived** and marked unmaintained; LocalStack's repository is archived too. Production uses a managed S3-compatible service ([10](10-infrastructure-and-deployment.md)), so the local store only has to speak the S3 API faithfully enough to exercise our code. It must also be maintained, small, and suitable for CI.

**Options checked** (GitHub, 2026-10-06):

| Option | Licence | Status | Releases | Notes |
|---|---|---|---|---|
| **SeaweedFS** | Apache-2.0 | Active | 4.48 (2026-09-28), 4.47, 4.46: every 1–2 weeks | Single container with an S3 gateway, years of production use. Image `chrislusf/seaweedfs:4.48`, 92 MB compressed |
| Garage | AGPL-3.0 | Active | Published on its own forge | Built for geo-distributed small clusters |
| RustFS | Apache-2.0 | Active | 1.0.0 (2026-09-16), 1.0.1 | Young: 1.0 three weeks old |
| versitygw | Apache-2.0 | Active | v1.8.0 (2026-09-04) | A gateway over a filesystem |
| Zenko CloudServer | Apache-2.0 | Active | 9.4.7 (2026-10-05) | Heavier, Node-based |
| MinIO | AGPL-3.0 | **Archived** | n/a | Rejected |

**Decision:**
- **SeaweedFS** (`chrislusf/seaweedfs`, pinned tag, then by digest per [09](09-container-security.md)) runs in dev Compose and as a CI service, S3 gateway only, bound to `127.0.0.1`.
- **Nothing may depend on a SeaweedFS-specific behaviour.** The upload design ([spec 0010](specs/0010-file-uploads.md)) is safe even if the backend enforces none of the optional S3 safeguards: conditional writes, signed `Content-Length`, presigned expiry.
- **Storage contract tests** record what the backend actually does. They are re-run against the production provider before staging.

**Consequences:**
- The docs that named MinIO now name SeaweedFS: 02, 09, 10, 12, 18 and `CLAUDE.md`.
- Behaviour differences between SeaweedFS and the production provider are caught by the contract tests, not assumed away.
- Re-evaluate if SeaweedFS stops releasing. The S3 API keeps a swap cheap.

## ADR-026 — Database connection pool: 10 connections, 2 s wait, and load shedding as 503 `server.busy`
**Status:** Accepted (2026-10-07).

**Context:**
- Every tenant operation runs in a transaction (`ShardRegistry.forTenant` / `tx`, [07 §3.2](07-data-and-database.md)), and every authenticated request opens one for session authentication.
- Each Prisma client uses pg's default pool of 10 connections, and Prisma's default 2 s wait for a transaction to get one. Neither was stated anywhere.
- Under 24 concurrent requests with synchronous span export, the OB8 test (spec 0012) got 500s: P2028 raised from `AccessGuard` during session authentication.
- We measured where P2028 starts, with and without tracing, and with a bigger pool and a longer wait. Figures in [10 §4.1](10-infrastructure-and-deployment.md).

**Options:**

| Option | Finding |
|---|---|
| Larger pool (20) | No more throughput. Failed sooner, from 16 concurrent, because new connections were opened under load inside the 2 s wait. Each extra connection per process costs every shard `replicas × Δmax` Postgres connections: 50 processes × 10 is already 500 per shard, past the default `max_connections` of 100 |
| Longer `maxWait` (5 s) | No P2028 up to 128 concurrent, but p95 of 2–4 s at the same throughput, with requests piling up in memory. It hides overload instead of signalling it, and our read SLO is p95 < 300 ms ([14 §4](14-observability-and-operations.md)) |
| Session authentication without an interactive transaction | About 70% of the P2028s came from the handler's single-operation (batch) transaction. The queue is per shard, shared by every transaction, so this would move the failures, not remove them. Authentication also has to read the session under the tenant's RLS context, which needs a transaction |
| **Backpressure: a bounded wait, then shed with 503 + `Retry-After`** | The pool's FIFO queue with a 2 s deadline is already a bounded queue. What was wrong was the signal: a 500 and an "unhandled error" log for what is overload |

**Decision:**
- `packages/db/src/pool.ts` sets the pool size (`POOL_OPTIONS.max = 10`) and the transaction wait (`TRANSACTION_OPTIONS.maxWait = 2_000`) explicitly, for the platform client and every shard client.
- `isConnectionUnavailable(err)` recognises two failures: the transaction wait expiring (P2028 "Unable to start a transaction in the given time"), and pg failing to open a connection within 5 s. Other P2028s, such as a transaction that outlived its timeout, stay 500s: those are bugs.
- `ProblemFilter` answers those failures with **503 `server.busy`**, logs `db.connection_unavailable` at `warn` (not `http.unhandled_error`), and sends **`Retry-After: 2` on every 503**. The OpenAPI document lists 503 `server.busy` with a required `Retry-After` on every operation.
- **Two timeouts, kept apart on purpose.** The 2 s transaction wait bounds everything inside a transaction, which covers every tenant operation, *including opening a new connection when the pool has none idle*. A slow open there ends as the same P2028 and the same 503: the E2E run of 2026-10-07 measured opens of 0.3–1.1 s under load, with one over 2 s on `GET /auth/me`. pg's 5 s `connectionTimeoutMillis` bounds opens outside a transaction (platform-DB reads such as tenant resolution) and ends as pg's "connection timeout", also a 503. It stays at 5 s: dropping it to 2 s would only fail slow cold opens sooner (up to 13 s were measured on 2026-10-05) without adding capacity. Kept idle connections (5 min) make opens under load rare.
- Capacity comes from API replicas and shard resources ([10 §6](10-infrastructure-and-deployment.md)), with PgBouncer multiplexing connections before staging (ADR-015). The `server.busy` rate is an alert ([14 §5](14-observability-and-operations.md)) and a scaling signal.

**Consequences:**
- Overload is visible as overload: retryable, alertable, and not mistaken for bugs. It still counts against the availability SLO, as it should.
- One shard's pool is shared by every product in a process. Per-product connection budgets (ADR-020 bulkheads) stay planned work: per-role PgBouncer pools and runtime roles.
- The web app shows `server.busy` as "unavailable" with its message. It doesn't retry by itself yet.
- The local figures come from a CPU-starved laptop. Repeat the load test on staging hardware before pilot, and revisit `max` and `maxWait` only with such a measurement and an update to this ADR.

## ADR-027 — Defer Storybook until before Phase 2's UI expands
**Status:** Accepted (2026-10-11, owner decision). Defers one Phase 0 build line ([18](18-roadmap.md)); it does **not** satisfy it. **Owner decision (2026-10-23):** stays deferred; Phase 0 closes without it. Built at the start of **Phase 1**, before the console's first screen: the console is the second app on `packages/ui`, earlier than this ADR's "before Phase 2". **Built** (2026-10-29) by [spec 0026](specs/0026-phase-1-start-threat-model-and-storybook.md): Storybook 10.6 in `packages/ui`, every story a browser test with axe in `build-test`, and the gate's proof.

**Context:** Phase 0 lists "design system in `packages/ui` with brand tokens, Storybook". `packages/ui` exists (tokens, components, icons), and the screens built so far are covered by E2E on desktop and mobile. Storybook adds dependencies and a build of its own, and pays off once there are many components and screens to review in isolation.

**Decision:** Don't add Storybook in Phase 0. **Revisit point:** before Phase 2's UI expands, meaning before the first Phase 2 screen (org units, programmes, curricula, settings UI) is built. At that point, add Storybook for `packages/ui` with stories for the existing components and the brand tokens.

**Consequences:** The Phase 0 Storybook line stays **unmet and deferred**; the reconciliation in [18](18-roadmap.md) reports it that way, not as done. Visual review continues through E2E screenshots until then.

**Alternatives considered:** add it now, which costs dependencies and maintenance before there's enough UI to justify it; drop it, which loses component review just as the UI grows.

## ADR-028 — Authorization: institution-scope enforcement and a central `PolicyService` now; resource scopes with their first consuming modules
**Status:** Accepted (2026-10-11, owner decision). Splits one Phase 0 build line ("roles/permissions/scoped assignments, `PolicyService`"). **Owner decision (2026-10-23):** the resource scopes stay deferred; Phase 0 closes without them. Each is built with its first consuming module: `ORG_UNIT` and `PROGRAMME` in Phase 2, `COURSE_OFFERING` and `COHORT` in Phase 4, `HOSTEL` in Phase 7 ([18](18-roadmap.md)).

**Context:**
- The schema has six assignment scopes: `INSTITUTION`, `ORG_UNIT`, `PROGRAMME`, `COHORT`, `COURSE_OFFERING` and `HOSTEL`.
- Today's permission checks (`apps/api/src/modules/identity/actor.ts`) honour only `scopeType === 'INSTITUTION'`. So a grant with any other scope gives **no** institution-wide access: the safe failure.
- The other scopes need entities that arrive later: org units, programmes and offerings (Phase 2+), and hostels (Phase 7).
- There's no central `PolicyService`. The checks live in `AccessGuard` and the actor, and that doesn't depend on any missing entity.

**Decision:**
- **Now: a central `PolicyService`.** Built by **reusing** the existing permission logic, not rewriting it. Every permission check goes through it; behaviour is unchanged.
- **Now: explicit negative coverage.** A grant scoped to `ORG_UNIT`, `PROGRAMME`, `COHORT`, `COURSE_OFFERING` or `HOSTEL` must not pass an institution-wide check. **No such test exists yet**, so it's part of the `PolicyService` work.
- **Deferred: each resource scope with its first consuming module.** Scope checks against the **loaded resource** ([08](08-security.md), CLAUDE.md invariant 2) arrive with the module that first assigns that scope, with its own positive and negative tests. Until then, such a grant stays inert.

**Consequences:**
- The Phase 0 line is reported as **partly met**: institution scope is enforced. `PolicyService` and the negative tests are remaining work, and the resource scopes are **deferred, not met**.
- **Update (2026-10-18):** `PolicyService` and the negative tests are done ([spec 0018](specs/0018-policy-service.md)); only the resource scopes remain, deferred as decided.
- No one can be granted a resource-scoped role that silently works or silently over-grants before its module exists.
- **Update (P2-S1, [spec 0042](specs/0042-org-tree.md) Q13):** `ORG_UNIT` is built, with the org tree. Its context is the loaded unit's id and path; a grant on a unit covers it and every unit under it; scoped routes declare `@RequireScopedPermission` and decide on the loaded unit, out of scope answering 404; a list filters by scope in its query; a move needs both ends. Positive and negative tests in `policy.spec.ts`, `org.int.spec.ts` and the route sweep. The first way to hold such a grant is S3's appointments. `PROGRAMME` follows in S4.
- **Update (P2-S4, [spec 0047](specs/0047-programmes-and-courses.md) Q22):** `PROGRAMME` is built, with programmes. Its context is the loaded programme's id and its owner's path, covered by an institution grant, a unit grant on the owner or above it, or a grant on that programme, which covers nothing else. It's held only through the Programme Coordinator's office. Positive and negative tests in `policy.spec.ts`, `catalogue.int.spec.ts` and the route sweep. `COHORT` and `COURSE_OFFERING` follow in Phase 4, `HOSTEL` in Phase 7.

**Alternatives considered:**
- **All scopes now:** there are no resources to check against, so this would add untestable code.
- **Deferring `PolicyService` too:** its absence doesn't depend on missing academic entities, and centralising now keeps every later scope in one place.

## ADR-029 — Container images: private GHCR, keyless signing pinned to the `main` workflow, and zero HIGH/CRITICAL findings
**Status:** Accepted (2026-10-11, owner decision). Implements [spec 0013](specs/0013-container-images-scan-sign.md) D1, D2 and D4. **D1 and D2 amended by ADR-030 (2026-10-12):** a local registry and a local cosign key replace private GHCR and keyless signing. D4 stands.

**Context:**
- Phase 0's exit asks for signed images with no high or critical findings.
- Staging is deferred (ADR-024), so there's no deployment registry yet.
- The repository is public; images may later contain unreleased code.
- docs/13 rules out long-lived CI keys.

**Decision:**
- **Registry (D1):** GitHub Container Registry, **private packages initially**.
  - Images are pushed only from `push` to `main`, with the workflow's `GITHUB_TOKEN`, so there's no new account or long-lived credential.
  - Visibility changes are the owner's action.
  - Retention keeps the newest 20 eligible unused versions per image, protecting deployed and rollback versions and their signatures and attestations. Nothing is deleted until deployments exist.
- **Signing (D2):**
  - **Signature:** cosign keyless, using the workflow's OIDC token.
  - **Attestations:** SLSA provenance and the SPDX SBOM, as GitHub artifact attestations.
  - **Verification** accepts only certificate identity `https://github.com/w1t3ack3r/univarse/.github/workflows/ci.yml@refs/heads/main` with issuer `https://token.actions.githubusercontent.com`, and checks both attestations. Any other valid signature is rejected.
  - **What gets signed:** only the digest of the exact image that passed tests and scans. It's never rebuilt.
- **Findings (D4):**
  - **Any HIGH or CRITICAL vulnerability blocks publication, whether or not a fix exists.** Trivy's `ignore-unfixed` isn't used, and a policy check forbids it.
  - **Secrets:** any secret finding blocks, with coverage that includes `node_modules` and the image's configuration and history.
  - **Misconfiguration:** HIGH and CRITICAL block.
  - **Exceptions** name the finding and package (or path and rule), with evidence, an owner and an expiry of at most 30 days.
  - **Visibility:** while any exception is active, the risk stays listed and the roadmap's "0 high/critical findings" exit **can't be claimed**.
  - **Fail closed:** a scanner or database failure blocks publication.

**Consequences:**
- **Evidence:** every published image can be traced to one `main` workflow run and verified offline against the public Sigstore log. That log records the repository, workflow, ref and digest, which reveals nothing new for a public repository.
- **Access:** private packages need a registry login (read) to pull or verify.
- **Blocking cost:** an unfixed upstream HIGH/CRITICAL blocks publication until it's fixed, removed or excepted with evidence. That's deliberate.

**Alternatives considered:**
- **No registry until staging:** nothing to attach signatures to, so the exit criterion can't be met.
- **Public packages from the start:** a visibility choice the owner hasn't made.
- **Signing with a long-lived key:** a secret to store and rotate, against docs/13.
- **Failing only on fixable findings:** hides unfixed risk, contrary to the owner's D4.

## ADR-030 — Fully local: development, deployment and operation stay on the owner's machine
**Status:** Accepted (2026-10-12, owner decision).
- **Supersedes** ADR-024's deferral of the staging criteria: there's no deferred staging list any more.
- **Amends** ADR-029 D1 and D2: no hosted registry, no public transparency log.
- **Pauses** [spec 0008](specs/0008-staging-environment.md), which stays as a reference.

**Context:**
- ADR-024 put cloud staging off until the application was complete, and recorded Phase 0's staging-only exit criteria as *deferred*.
- A staging plan sized to an AWS credit was drafted (spec 0008 revision 2, #48).
- The owner has decided: all development, deployment and everything else for UniVarse is done **locally**, one step after another, with nothing hosted or staged.

**Decision:**
- **Nothing hosted or staged.**
  - No cloud environment, no hosted container registry, and no public transparency-log entries for UniVarse images.
  - GitHub stays what it is today: the source repository, pull requests and CI. CI builds, tests and scans, and **publishes nothing**.
- **Phase 0's staging criteria become local criteria.** The "local staging profile" ADR-024 described as optional becomes the required target. Each item is met locally, or Phase 0 stays open; none is deferred to staging:

  | Was (staging) | Now (local) |
  |---|---|
  | Staging environment | A **local production-like stack**: the hardened compose of [09 §4.2](09-container-security.md) running the verified images by digest, on the developer machine. |
  | CSP and HTTPS cookies on staging | A local edge with **HTTPS from a local certificate authority**, so `Secure`/`__Host-` cookies and the enforced CSP are exercised over HTTPS. |
  | Automatic deploy from `main` | A **local deploy command** that runs only verified image digests and rolls the local stack, with a smoke check. |
  | Backups with a rehearsed restore | **Local backups** (database and object storage) to local disk, with a rehearsed restore, and the shred ledger ([07](07-data-and-database.md), spec 0006). |
  | ADR-018 closure ("once staging runs it") | **Local Vault with TLS and its audit device**, running the `vault` key provider in the local production-like stack. |
  | PgBouncer in the deployed path (ADR-015) | **PgBouncer in transaction pooling** in the local stack, plus a CI job running the isolation suite through it. |
- **Images (amends ADR-029):**
  - **D1, registry:** a **local registry** in compose (`127.0.0.1` only) replaces private GHCR.
  - **D2, signing:** images are signed with a **local cosign key pair**.
    - The private key is encrypted, kept **outside the repository**, and its password is held by the owner.
    - The public key is committed.
    - Verification is pinned to that public key.
    - SBOM and provenance are attached as attestations signed with the same key.
  - **D4, findings, is unchanged:** zero HIGH/CRITICAL, fixed or not.
  - **One artifact, unchanged:** the image that's signed and deployed is the one that passed the gates, with no rebuild. Where the image comes from (built locally, or the CI-tested image imported by ID) is settled in spec 0013's local publication step.
- **Order of work:** one after the other, locally first.

**Consequences:**
- **Phase 0's exit is fully local** and fully testable on this machine. Nothing is "met on staging later".
- **Local is the only environment.** It holds synthetic data only (ADR-024's rule stands), and backups protect it.
- **The developer machine is memory-starved** (spec 0012's local E2E record). The production-like stack and ClamAV start only when needed.
- **Security property traded away:** keyless signing's public, independent record is given up for a key the owner holds. The key's protection (encrypted, outside git, password with the owner) becomes part of the threat model ([08](08-security.md) T13).
- **Revisit trigger:** any decision to host, stage or publish anything outside the machine needs a new ADR.

**Alternatives considered:**
- **Keep GHCR and keyless signing:** a hosted registry and a public log entry, which the owner ruled out.
- **Hold signing entirely:** leaves "images signed" unmet with no local path to it.

## ADR-031 — Change-capture triggers on the cached platform tables, with a platform invalidation outbox
**Status:** Accepted (2026-10-13), with [spec 0016](specs/0016-platform-invalidation-outbox.md) revision 5 (owner review of `8bad3aa`). **Implemented** in two PRs: spec 0016's first (capture, relay, credentials; docs/07's trigger rule amended, §6 and §6.1) and second (monotonic caches, the resolver's subscriber and global generation). Evidence: the spec's implementation notes.
- **Amends** [07](07-data-and-database.md)'s rule "Triggers only for: `updated_at`, the audit hash chain, and preventing updates to immutable rows", by adding change capture for cache invalidation. The event table's own guards fall under the existing "immutable rows" category.

**Context:**
- Spec 0015 publishes cache invalidations from the API's code, checked by a static guard over its TypeScript (CI10).
- The guard can't see a type that lies, behaviour inside the database, or writers outside the API's code. The owner accepted those limits for spec 0015 and asked for a database-level design.
- The cached tables (`tenant`, `tenant_domain`, `tenant_product`) are in the platform database, outside tenant RLS.

**Decision:**
- **Capture:** a row trigger on each of the three tables records *that* a row changed and which tenant ids it belongs to (old and new), in `public.cache_invalidation_event`, **in the same transaction**. It records no values and makes no decisions, so it isn't business logic; the "no business logic in triggers" rule stands. A no-op `UPDATE` emits nothing (checked in the function).
- **TRUNCATE:** refused by a trigger, on those tables and on the event table.
- **The functions:**
  - **Capture and purge** are `SECURITY DEFINER`, owned by the migrator.
  - **The event table's guards** are `SECURITY INVOKER`. They read only `OLD` and `NEW`, and call the qualified `public.cache_invalidation_max_ttl()`, which the relay role may execute.
  - **All of them:** `search_path = pg_catalog, pg_temp`, schema-qualified references, and no `EXECUTE` for `PUBLIC`, including in the migrator's default privileges.
- **No temporary tables:** the app and relay roles have no `TEMPORARY`.
- **The triggers:** all `ENABLE ALWAYS`, and checked by the `rls:check` gate.
- **The event table guards itself, for every role:**
  - settled rows are immutable, and status moves only from `PENDING`;
  - the first-observed and settled times are stamped by the database with `clock_timestamp()`;
  - expiry is refused before `first_observed_at` + the shared maximum cache TTL + 5 s;
  - rows can be deleted only 24 h after settling.
- **Roles:**
  - The API's platform role has **no** privilege on the event table.
  - A separate **relay role**, used only by the worker, may select events and update the bookkeeping columns. It purges old settled events only through a function. It has server-side timeouts: `transaction_timeout` (PostgreSQL 18) for the whole transaction, plus `statement_timeout` and `idle_in_transaction_session_timeout`, each 5 s.
- **A shared, enforced maximum cache TTL** (`MAX_TENANT_CACHE_TTL_MS`, 60 s; the default stays 30 s): instances configured above it refuse to start, the database holds the same value, and cache deadlines are monotonic.
- **The relay's credentials reach only the worker:** a worker-only env file, and the API refuses to start if it sees them.
- **Delivery:** the relay publishes committed events to the existing Valkey bus within a bounded pass. It claims with `FOR UPDATE SKIP LOCKED` and records the outcome in the claiming transaction, so delivery is at least once and consumers stay idempotent (eviction).

**Consequences:**
- **Coverage:** every writer is covered, whatever its language or path. Publishing after commit holds by construction.
- **Expiry:** an undelivered event expires only after its first observation following commit, plus the shared maximum TTL and a 5 s margin. That holds under the stated clock assumptions: monotonic cache deadlines in the application, and no large forward step of the database host's clock.
- **The owner role remains outside the guarantee:** it can disable or drop the triggers and functions. The gate detects that; it doesn't prevent it.
- **A fourth database role** to provision, rotate and pool.
- **Costs:** one extra insert per changed row on three low-write tables, and one more polling loop in the worker.
- **The static CI10 guard** is retired only after the replacement has passed CI and merged (spec 0016 D3).

**Alternatives considered:**
- **Keep only the static guard:** its limits stay open.
- **Logical decoding (a replication slot read by the worker):** captures everything without triggers, but adds a replication slot to operate and monitor, needs replication privileges, and is heavier than three low-write tables justify.
- **`LISTEN`/`NOTIFY` alone:** not durable (a notification is lost if no listener is connected) and unusable through PgBouncer's transaction pooling.
- **The relay on the API's platform role:** rejected in review. Any API-side writer could then delete or settle pending events, bypassing capture without disabling a trigger.

## ADR-032 — Local backups sealed to an offline key, Vault on Raft, and a two-phase destruction protocol with a durable ledger outside the stack
**Status:** Accepted (2026-10-22) with [spec 0020](specs/0020-local-backups-and-shred-ledger.md) revision 8; PR B's plan (B-1 to B-17) approved on 2026-10-24. **Implemented:**
- PR A, the destruction protocol, its ledger and the waiver (A1 #90, A2 #91, A3 #96);
- PR B1, the backups: Vault on Raft, WAL archiving, sealed sets (#103, #104). Running on the owner's stack since 2026-10-24;
- PR B2a, `status`, the deploy's warnings and the schedule (#107);
- PR B2b, the rehearsed restore, the shred drill and the real restore, with CI's restore test on the pinned images.

**Evidenced (2026-10-29):** the owner's rehearsal ([record](ops/drills/2026-10-28-restore-rehearsal.md)) and drill ([record](ops/drills/2026-10-29-restore-and-shred.md)) passed, after the fixes their first runs found (#125, #126, #127). The rest is in the spec's implementation notes.

**Context:**
- [ADR-030](#adr-030--fully-local-development-deployment-and-operation-stay-on-the-owners-machine) makes backups with a rehearsed restore a local Phase 0 requirement.
- [Spec 0006](specs/0006-envelope-encryption.md) requires that a restore can't bring a destroyed tenant's data back into use.

**Decision:**
- **PITR:** physical base backups plus continuous WAL archiving (D3). PostgreSQL archives into a staging volume, and the host seals and ships the WAL (B-2).
- **Vault on integrated (Raft) storage,** single node (D4). The file storage is migrated once and verified, and the deploy refuses until it is.
- **Sealing:** every set is sealed to an X25519 public key in the repository (D5), built on Node's `crypto`. Each artifact has a random content key, wrapped with ECDH and HKDF-SHA-256, and is encrypted in authenticated AES-256-GCM chunks. The private key stays offline with the owner, encrypted with a passphrase (scrypt).
- **Destruction only through a host-side protocol** (D7–D8): `pending`, the transaction, then `committed`, each durable outside the stack before the next step. Recovery rolls `pending` forward and fails closed on anything it can't decide, and every deploy and restore runs it.
- **Concurrency:** one host-side ledger lock serializes it all (D14), and the preconditions are re-checked inside the transaction.
- **Retired keys:** a retired version is destroyed only after a grace period longer than the bounded writer window, and a sweep after it (D15).

**Consequences:**
- **The private key:** every restore needs it, and losing it makes every backup unreadable. The owner keeps two copies.
- **Destruction** in the stack is an operator command, never an in-app action, until Phase 1 brings a host-side executor.
- **The local erasure boundary** is the age of the oldest retained set, about 35 days with the daily schedule.
- **The local RPO** is about 20 minutes while the machine runs; staged, unshipped WAL is inside the stack failure domain.
- **One machine's limits:**
  - the ledger's guarantees hold against the stack's loss and against mistakes, not against the machine's owner;
  - they hold against the disk's loss only with an external destination;
  - when no configured destination can be read, nothing restarts until the owner reconnects one, or explicitly waives the no-resurrection guarantee. A waiver is recorded and reported from then on.

**Alternatives considered:** the spec's D1–D15 tables (a file-storage Vault copied while stopped; WAL written unsealed to the destination; a sealing sidecar; `pg_receivewal`; a ledger only in the object-locked bucket), each rejected there with its reason.

## ADR-033 — Security scanning gates: five scanners blocking on the whole tree, with one exceptions discipline
**Status:** Accepted (2026-10-25) with [spec 0024](specs/0024-ci-security-gates.md), G1–G12. **Implemented** by PR A: the jobs `security-scans` and `codeql`. The evidence is in the spec's implementation notes.

**Context:**
- docs/13 §3 asks for Semgrep, CodeQL, osv-scanner, a license check and Checkov, and none of them ran.
- [Spec 0013](specs/0013-container-images-scan-sign.md) already set the stance for Trivy: zero findings, exceptions with evidence and an expiry (CS7), read-only CI (CS12), and a proof that each gate fails for its reason (CS13).

**Decision:**
- **Each scanner blocks on the whole tree, not only on new findings** (G2), from a triaged baseline. Thresholds (G3): Semgrep `ERROR`; CodeQL `security-extended` errors and warnings; any osv-scanner vulnerability; a production license outside the allowlist; any failed Checkov check. Everything below is printed, never hidden.
- **One exceptions discipline** (G4), checked before any scan by `tools/security/exceptions.mjs`:
  - file-based exceptions record their evidence and owner, and expire: 30 days for a vulnerability, 365 for a license;
  - an inline suppression names its rule and gives its reason, beside the code it covers (`nosemgrep`, `checkov:skip`, and `codeql[<rule>]` on the line above a CodeQL result);
  - a blanket suppression, or one without a reason, is refused;
  - every active exception is printed on every run.
- **Pinned engines, fresh rules** (G5): images by digest, the osv-scanner binary by checksum, `codeql-action` by SHA; Semgrep's rule packs are fetched each run.
- **The license policy** (G6) is for a proprietary, hosted product (G12): copyleft and source-available licenses are refused in production.
- **CodeQL runs read-only, with no upload** (G7): our script decides on its SARIF, and CS12 stays unchanged.
- **Every gate has a proof** (G8): a fixture it must block, for the expected finding.
- **The PR title is checked as a Conventional Commit** (G10), since the squash merge makes it `main`'s commit; Dependabot proposes the actions' updates (G11).

**Consequences:**
- **A new finding in an unchanged file can turn `main` red** when a rule pack or the vulnerability database learns something. It's fixed or excepted, with evidence, the same day; that's the point of fresh rules.
- **Every exception dies:** a file entry at its expiry, an inline one with the code it's beside.
- **No GitHub "Security" tab** for CodeQL's results; the SARIF is a run artifact. Uploading can come later, as an amendment to CS12.
- **The owner makes `security-scans` and `codeql` required checks.**

**Alternatives considered:** diff-only gating; free inline suppression; vendored rules; a third-party license checker; CodeQL with `security-events: write`; Renovate. Each is rejected in the spec's G table, with its reason.

## ADR-034 — The platform console: its own API process from the API image, and an allowlist measured, not assumed
**Status:** Accepted (2026-10-29) with [spec 0027](specs/0027-console-shell.md) P1 and P4. **Implemented** by its PR A (the process, the walls, the role) and PR B (the stack, the edge, the fifth image).

**Context:**
- The console administers every tenant, so a mistake in it, or a weakness in a tenant, must not reach the other side ([spec 0026](specs/0026-phase-1-start-threat-model-and-storybook.md) T28).
- The first draft allowlisted `127.0.0.1` at the edge. On the owner's machine, a connection to a port Docker publishes on `127.0.0.1` reaches the container from Docker's gateway address, not from `127.0.0.1` (measured 2026-10-29), so that allowlist would have refused the owner.

**Decision:**
- **The platform API is a runtime role of the verified API image** (`dist/platform.js`), run as its own container. It mounts no tenant module, holds only the `univarse_console` role's URL, and refuses to start when given a tenant or app credential. The tenant API's controller list never holds a platform controller.
- **Walls at three places,** each tested on its own: the edge routes only the console's host to the platform API and refuses `/api/platform/*` on tenant hosts; the tenant API answers 404 for `/api/platform/*`; the platform API answers 404 for anything but `/api/platform/v1/*` and `/health/*`.
- **The allowlist is checked twice, answering 404 like an unknown address:** Caddy's `remote_ip` on the console's site, and the platform API again, trusting `X-Forwarded-For` from Caddy only. **Locally it is the `edge` network's gateway,** fixed by giving that network a fixed subnet. The binding of Caddy's ports to `127.0.0.1` is what keeps the console private on this machine; production relies on the allowlist.
- **The console is the fifth signed image,** treated like the others by the release, verification, the deploy and the smoke. Older four-role releases still verify as they were signed.

**Consequences:**
- One more container per side to run and measure on an 8 GB machine (spec 0027 P8).
- A change to the edge network's subnet needs `pnpm stack:down` first.
- Every later console slice is built inside these walls; its grants arrive slice by slice in its own migrations.

**Alternatives considered:** platform routes inside the tenant API behind a guard (one forgotten guard away from T28); a separate API image (a second build and signature of the same code); `127.0.0.1` as the allowlist (refuses the owner, measured). Each is rejected in spec 0027's P table.

## ADR-035 — The console's own key and its own mail
**Status:** Accepted (2026-11-02) with [spec 0028](specs/0028-console-identity.md) Q3 and Q4. **Implemented** in its PR A (development and tests); the stack's Vault key and token arrive with its PR C.

**Context:**
- Platform staff need TOTP from their first sign-in, and a TOTP secret must be encrypted at rest (docs/07 §8). The tenant API's secrets are encrypted under the tenant KEK, through a token the platform API refuses to hold (spec 0027 P-A2).
- Staff sign-in sends mail (activation codes, lockouts, new browsers, staff changes), and invariant 6 puts each message in the transaction of its action. The tenant API's mail goes through the tenant outbox and the tenant worker.

**Decision:**
- **Staff TOTP secrets are encrypted with the console's own Vault Transit key, `univarse-console-kek`,** through the platform API's own token, whose policy allows encrypt and decrypt on that key only. The Transit context binds each secret to its member. Production refuses a local key and a plaintext Vault, as for the tenant KEK.
- **The console's mail goes through its own outbox,** `platform_mail_outbox`, written in the action's transaction, and **its own relay inside the platform API process** sends it, at least once, each message with a stable id. A sent message's body is cleared: it may have held a one-time code.

**Consequences:**
- The console can't decrypt tenant data, the tenant API can't decrypt staff factors, and neither process can be used to reach the other's secrets.
- Staff sign-in works while the tenant worker is down, and the tenant worker never holds platform rows (spec 0026 T28).
- One more Vault key and token to provision, renew (spec 0023) and back up with the stack.

**Alternatives considered:** the tenant KEK (it would hand the platform API the tenant API's most powerful secret); a key in the platform API's env file (on disk, outside Vault's audit); the tenant worker sending console mail (it would couple the two, and read platform rows). Each is rejected in spec 0028's Q table.

## ADR-036 — BullMQ arrives for provisioning, with Postgres as the system of record; the provisioning key is split
**Status:** Accepted (2026-11-12) with [spec 0034](specs/0034-provisioning.md) Q3, Q7 and Q16. **Implemented** in its PR A (development and tests) and PR C (the stack's Vault key, its two tokens, their renewal, the smoke check's proof, and Valkey's `noeviction`). Closes [ADR-019](#adr-019--phase-0-outbox-worker-without-bullmq)'s deferral.

**Context:**
- Provisioning is the first job ADR-019's revisit trigger names: named steps with retries, run once each, resumable after any crash. S6's announcements (a fan-out to every IT Admin) are the next.
- The console asks for the job, but holds no tenant credential (spec 0025 A2); the worker, which runs it, must not be able to read the console's secrets (ADR-035).
- The first IT Admin's name and email have to travel from the console to the worker, and may wait days in a failed job.

**Decision:**
- **BullMQ in the worker, one queue per kind of job, with Postgres as the system of record.** `provisioning_job` and `provisioning_step` hold every state; the job row is its own outbox. A relay in the worker queues every job that should be running, with BullMQ's job id equal to the row's id, so queuing one twice is harmless. BullMQ only schedules: one job at a time, its own key prefix (`uv-bull`) in the shared Valkey, which runs `noeviction`.
- **The invite is sealed with its own Transit key, `univarse-provisioning`,** in an envelope bound to the institution. On the stack the platform API's token may only encrypt with it and the worker's only decrypt; development and tests use one local key in `.env.console` and `.env.worker`. The invite step wipes it. Only the worker may hold the decrypting side: every other process refuses to start with it set.

**Consequences:**
- A Valkey that loses everything loses no provisioning: the next relay pass queues the jobs again, and every step is idempotent.
- The platform database never holds the administrator's address in a readable form, and neither process gains the other's secrets.
- One more Vault key and two more tokens to provision, renew and back up with the stack (PR C). A new dependency (BullMQ, with its optional native accelerator left unbuilt: it falls back to JavaScript).

**Alternatives considered:** keep polling Postgres (ADR-019's way: no queue to build once for S6's fan-out, and A8 was approved); a plain column the console may insert but not read (readable in the database and every backup while a failed job waits); the tenant KEK or the console's key (each would hand one process the other's secret); a separate `provisioner` container (a tenth container on an 8 GB machine, for a job that runs a few times a year).

## ADR-037 — The institution's export is an AES-256 ZIP written by zip.js, streamed into its own bucket
**Status:** Accepted (2026-11-15) with [spec 0038](specs/0038-offboarding-and-purge.md) Q8 (the format and the new dependency, approved 2026-11-14 as part of Q8) and PR B's decisions Q-B1 to Q-B10. **Implemented** in its PR B.

**Context:**
- An institution leaving UniVarse takes all its records (05 §1, "full, for portability"); its IT Admins download them and open them with tools that aren't UniVarse's (7-Zip, the archive tools in Windows and macOS, `unzip` with AES support).
- The archive must be unreadable without a passphrase the platform never keeps (T29, T35), and must never be a link that works outside the institution's workspace.
- The worker that builds it runs read-only with 64 MB of `/tmp` and 512 MB of memory (docs/09), so the archive can't be assembled on disk or in memory.
- Node has no AES ZIP of its own; its `zlib` writes plain deflate only.

**Decision:**
- **The format is a ZIP with WinZip AES-256 entries (AE-2, compression method 99),** never the legacy ZipCrypto. Each entry is deflated, then encrypted with a key derived from the passphrase (PBKDF2-HMAC-SHA1, 1,000 rounds, as the format fixes), with an HMAC on each entry. The passphrase is 150 bits (Q-B4), so the format's fixed derivation costs nothing.
- **The writer is `@zip.js/zip.js` 2.24.0, pinned exactly:** BSD-3-Clause, no dependencies and no install scripts, maintained (releases monthly through 2026). It streams: the worker pipes each table's JSON Lines and each file through it, and its output into a multipart upload in parts of 8 MiB. It uses the Web Crypto and Compression Streams that Node 24 has, with its web workers turned off.
- **The archive lives in its own bucket, `uv-exports`,** under `tenants/{tenantId}/exports/{exportId}/{leaseToken}.zip`, for 7 days. The backups copy `uv-clean` only, so no backup keeps an export.
- **Tests open the archive two ways:** with zip.js's own reader (every run), and with 7-Zip on the CI runner (required in CI), so the format is checked by a tool that isn't the writer.

**Consequences:**
- An IT Admin opens the export with the tools they have; nobody without the passphrase can, UniVarse included. If the passphrase is lost, the export can't be recovered: they ask for another (one a day).
- A new dependency in the worker's image, scanned with the rest (Trivy and Grype). zip.js's own reader is used only in tests.
- The dev and CI SeaweedFS take the stack's volume settings (one volume at a time per bucket, 24 at most): with the old default of 7 at a time, a fourth bucket found no volume and its first write failed.

**Alternatives considered:** `archiver` with `archiver-zip-encrypted` (two packages, the encrypting one unmaintained since 2024); 7-Zip's own `.7z` (needs a native binary in the worker, and Windows doesn't open it without one); an OpenPGP-encrypted `.tar.gz` (strong, but IT Admins at Nigerian institutions rarely have a PGP tool, and Windows opens neither layer); encrypting under a key the platform keeps (T35: the platform could then read every export); a presigned download link (works for anyone who has it, so it can be forwarded).

## ADR-038 — Hybrid tenancy: shared pools by default, a dedicated database where needed, each one a shard
**Status:** Accepted (2026-11-23) with [spec 0036](specs/0036-hybrid-tenancy.md) (T1 to T14, approved 2026-11-13) and [spec 0039](specs/0039-shards-and-migrations.md) (Q1 to Q16, approved 2026-11-23). **PR A implements** the server records, a shard's status, the migration runs and maintenance; PRs B to D the rest.

**Context:**
- Every institution's data sits in one pool database (`univarse_pool_01`), isolated by `tenant_id` and forced RLS. That suits most institutions, but some contracts and regulators require a database of the institution's own. One database for everyone, or one per institution, would each fail one of the two.
- A PostgreSQL server's backend connections fill before its disk does (100 by default; managed servers often have fewer).
- Until S8 the migrate job knew one tenant database by its variable's name, recorded nothing, and a failure anywhere failed the whole deploy.

**Decision:**
- **Every placement is a shard; the app never asks which level an institution is at.** A pool holds many institutions (capacity 50, `[VERIFY]`); a dedicated database holds one; a dedicated cluster is a dedicated database on another server. RLS stays forced in every database.
- **Servers are platform records with a connection budget** (`db_server`: `max_connections` less what's reserved). A shard has a server, a database name, a capacity, a PgBouncer pool size and a status (`READY`, `ACTIVE`, `MAINTENANCE`, `RETIRED`).
- **URLs come only from the environment** (T37): a pool's from its own variable, a dedicated database's from its server's URL template, with only a name matching `univarse_t_[a-z0-9]{12}` put in. A new dedicated database on an existing server needs no restart.
- **Dedicated databases are made in advance by the owner's host job** (`stack:shards ready`, PR B), as the superuser. The API and worker never hold the right to create a database or a role.
- **Migrations run per shard and are recorded** (`migration_run`, fixed error codes). The platform goes first, and its failure stops the deploy. A shard that fails is put in `MAINTENANCE`, its institutions answer 503 `tenant.maintenance`, the worker leaves them out, and every other shard takes the release (the migrate job's exit 3).

**Consequences:**
- A dedicated institution costs a server's connections (3 by default) rather than a server; the stack's server holds about 20 beside its pool.
- One shard's broken migration no longer blocks the platform, but the institutions on that shard are closed until an operator fixes it.
- **Prisma doesn't roll back a failed PostgreSQL migration** (measured in spec 0039 PR A: the statements before the failing one stay). A shard in maintenance may be half-migrated. Its retry follows the runbook: fix the cause, then `prisma migrate resolve`. That's why its institutions are closed rather than served.
- The retired `shard.is_active` stays, unused, until a later release drops it (expand → contract).

**Alternatives considered:**
- **Schema per tenant:** a pool's connection limits with a database's migration cost.
- **One database per institution for everyone:** a hundred databases' connections and migrations for institutions that need none of it.
- **Failing the whole deploy on any shard's failure, as before:** one institution's database would hold every other institution's release.

## ADR-039 — One academic core; institution types are profiles of data
**Status:** Accepted (2026-11-26) with [spec 0040](specs/0040-phase-2-institution-setup.md) (Phase 2; Q1 and Q10, approved by the owner).

**Context:**
- Until now, polytechnics and colleges of education were post-GA ([01 §3](01-product-brief.md)), and the three provisioning templates differed only in name.
- The owner's Phase 2 guidance documents (2026-11-26) design universities, polytechnics and colleges of education together. They differ in governance (Senate or Academic Board), unit names (Faculty or School), qualifications (degrees; ND, HND, NID; NCE and, under NCCE's 2026 dual mandate, degrees too), level labels (100L, ND1, NCE 100), staff ranks (Professor or Chief Lecturer), and type-specific requirements (SIWES, Teaching Practice). Their academic engines (the org tree, programmes, courses, curricula, approvals, the calendar, rollover) are the same.
- Invariant 4: institution differences are settings, never `if (tenant === …)`.

**Decision:**
- **One academic core** for all three types: one org-tree engine, one programme and course catalogue, one curriculum and approval engine, one calendar, one rollover orchestrator.
- **An institution-type profile is versioned data,** grown from today's templates: unit types and names, level labels, qualification families, staff categories, cadres and ranks, governance bodies, approval-chain defaults, window and period types. **Provisioning copies it into the institution, which owns and edits its copy.** Nothing in the code branches on the institution's type.
- **Rules that differ are chosen by the qualification, not the institution:** ND → HND progression, NCE subject combinations and their rules are pure functions in `packages/domain`, selected by the qualification's configuration. A dual-mandate college runs NCE and degree rules side by side in one tenant.
- **Regulatory specifics are `[VERIFY]` reference data,** never enforced as universal rules; compliance views (CCMAS, NBTE, NCCE) are later adapters that record the edition they checked against.

**Consequences:**
- Polytechnics and colleges of education are supported from Phase 2 (their type-specific operations, such as SIWES and Teaching Practice placements, come later); private universities remain the launch market and pilot.
- The profiles become reviewed data with versions, like the templates (`university@1`); a profile change affects only institutions provisioned after it, or one that adopts it.
- **Built in P2-S0 ([spec 0041](specs/0041-institution-profiles.md)):** the templates are `@2`, each with its profile, checked by pure tests and pinned by its content hash. Each institution holds an append-only snapshot of the profile it was assigned, and the platform records the assignment. Later slices project their part into their own editable tables; a new profile version never changes a live institution unless an explicit, versioned migration says so (Q7).
- **Enforced by lint (spec 0041 Q10):** a comparison or `switch` case on a type literal fails `pnpm lint`, except in the profile definitions and provisioning's selection, tests, and migration tooling (`tools/lint/type-branching.mjs`).
- Phase 2 grows to about 9 to 11 weeks (spec 0040 Q16).

**Alternatives considered:**
- **Separate engines per institution type:** three copies of every academic engine, and a dual-mandate college fits none of them.
- **The university model only, others later:** the data model every later product points at would be reshaped once the other types arrive, often under append-only records.
- **Branching on the institution's type in code:** violates invariant 4, and a dual-mandate college would need both branches at once.

## ADR-040 — Spreadsheets are read by our own XLSX reader, on zip.js and sax
**Status:** Accepted (2026-11-30) with [spec 0043](specs/0043-import-framework.md) (P2-S2, the import framework; approved by the owner).

**Context:**
- The import framework reads XLSX files from institutions' staff, typed by many offices over years.
- The common libraries (SheetJS, ExcelJS) read and write every feature, formulas included, and bring a large dependency tree. SheetJS's npm releases are no longer maintained there.
- A spreadsheet is a ZIP of XML, so zip bombs and XML entity attacks are the known routes in (T42).

**Decision:**
- **A reader of only what an import needs,** in the API's import module:
  - the sheets, and which are hidden;
  - the shared strings, and cells as text, numbers, dates and booleans;
  - merged ranges;
  - a formula's saved value, never the formula itself;
  - strike-through.
- **Built on `@zip.js/zip.js`** (already pinned, ADR-037) **and `sax`** (1.6.x, pinned exactly):
  - no dependencies;
  - BlueOak-1.0.0, on the licence allowlist;
  - maintained;
  - run in strict mode.
- **Limits before anything is inflated:**
  - at most 1,000 entries;
  - 200 MB uncompressed in all;
  - a compression ratio of 100:1.
- **Refused:** a `DOCTYPE`, and a `vbaProject` part. External parts are never fetched.
- **CSV is read by our own RFC 4180 parser.**

**Consequences:**
- A few hundred lines owned and tested, with fixtures for each messiness in the owner's synthetic pilot set, and for the bomb and entity cases.
- One new dependency, `sax` 1.6.1, pinned exactly; and its type definitions, `@types/sax` 1.2.7 (MIT, development only), since `sax` ships none.
- **Built in P2-S2's PR A:** the reader holds every workbook to these limits and, through the scan, to ClamAV's own (each part 25 MB unpacked, 100 MB in all: spec 0043 Q-A2). Merges fill down a column only; a merge across columns is a title or a note (Q-A1).

**Alternatives considered:**
- **ExcelJS or SheetJS:** far more code than reading cells needs, and formula and writing support the import never uses.
- **`saxes`:** it has a dependency, and no release since 2022.
- **Templates only, no XLSX reading:** each institution would reshape its files by hand, which isn't "without code changes" (spec 0040 acceptance 2).

## ADR-041 — Programmes and courses are Core's
**Status:** Accepted (2026-12-08) with [spec 0047](specs/0047-programmes-and-courses.md) (P2-S4; approved by the owner). Refines ADR-020's split of products.

**Context:**
- [01 §5.1](01-product-brief.md) and [02 §6](02-architecture.md) put programmes and courses in Academics.
- ADR-020 says each product works on its own, and a product that's off answers 404.
- Admissions, Bursary, Teaching & Learning and Assessment all need a programme or a course.

**Decision:**
- **The `catalogue` module is Core's:** qualifications, programmes, options, accreditation, courses and equivalences.
- **`curriculum` stays in Academics:** curriculum versions, their rules and approvals. It reads the catalogue through its exported service.

**Consequences:**
- Any product can rely on a programme existing.
- Core grows by one module, which is configuration with light traffic.
- An institution without Academics can still record its courses.

**Alternatives considered:**
- **Keep both in Academics and require it for Admissions and Bursary:** that ends the products' independence.
- **Copy programmes into each product:** several versions of one fact.

## ADR-042 — A tenant client is models only; raw SQL and transactions go through `withTenantTx`
**Status:** Accepted (2026-12-17), the owner's decision. Refines ADR-004 (forced RLS) and ADR-014 (explicit tenant context), and invariant 1 (tenant isolation); RLS stays the enforcement.

**Context:**
- `forTenant` sets `app.tenant_id` for each model operation, in a transaction of its own. Raw SQL (`$queryRaw`, `$executeRaw` and their unsafe forms) on that client didn't get it, nor did `$transaction`.
- Forced RLS made both **fail closed:** no row of another institution is ever exposed. But they **failed silently:** a raw read returned nothing and a raw write changed nothing, with no error. The route sweep's clean-up archived nothing this way for weeks, and local demo-uni filled with about 2,000 of its units.
- Measured as the app role (2026-12-17): inside `forTenant(...).$transaction(...)` the tenant was unset, raw SQL saw nothing, and model calls still worked, each in its own separate transaction. So the "transaction" wasn't atomic: a failure wouldn't roll back the writes before it.
- At scale, silent non-action is the danger: an erasure that never erases, a report or billing count of zero, a backfill that "succeeds". The tempting fixes are worse: setting the tenant for the session leaks it to the next request on a pooled connection, and running as the superuser bypasses RLS altogether. A comment wasn't enough to prevent either.

**Decision:**
- **`forTenant` returns a `TenantClient`: models only.** Its type leaves out `$queryRaw`, `$queryRawUnsafe`, `$executeRaw`, `$executeRawUnsafe` and `$transaction`, so using them doesn't compile. Calling them anyway (a cast) throws `TenantClientMisuse`: the client's own Prisma extension refuses them (query hooks for raw SQL, a client override for `$transaction`), so the client never passes through a wrapper the session-SQL analyzer can't follow.
- **`withTenantTx` is the route for raw SQL and multi-statement work.** It sets the tenant with `set_config('app.tenant_id', …, true)`, transaction-local, inside the same transaction, before the callback.
- These are guardrails against code that silently does nothing; **RLS remains the security boundary.**

**Consequences:**
- The type change caught the one existing misuse (the route sweep's archive), now done through the model API.
- Tests:
  - `packages/db/src/tenant.spec.ts`: compile-time refusals (`@ts-expect-error`, checked by `pnpm typecheck`), and runtime refusals.
  - `packages/db/test/tenant-client.int.spec.ts`, as the app role: `withTenantTx` raw SQL sees its tenant and only its tenant; the setting doesn't outlive the transaction; another tenant's rows can't be read, inserted or changed; without a tenant, nothing is seen or changed.
  - All three guarantees are mutation-checked.
- A future need for raw SQL inside a model-only flow means `withTenantTx`, not a cast.

## ADR-043 — Integration secrets are write-only in one module; a fixed-value webhook never credits a payment
**Status:** Accepted (2026-12-24), the owner's decision with [spec 0050](specs/0050-settings-integrations-branding.md). Refines ADR-011 (institutions own their gateway accounts) and invariant 7 (payments).

**Context:**
- Institutions connect their own payment gateways, so UniVarse holds keys that decide where students' fees go.
- Providers prove their webhooks in two ways. Some sign the message (Paystack: HMAC-SHA512 over a timestamp and the body). Others send a fixed value: Flutterwave's `verif-hash`, and Credo's `X-Credo-Signature`, which is SHA-512 of the secret key and the business code. The fixed value is the same on every message, so it says nothing about the amount or the status, and whoever sees it once can reuse it.
- Invariant 7 allows crediting on "a signature-verified webhook", which a fixed value could be mistaken for.

**Decision:**
- **One Core module, `integrations`, holds every institution's connections and secrets.** Other products use its exported service, never its tables.
- **Secrets are write-only:** encrypted under the institution's own key, and no part of one is returned, logged, audited or exported.
- **A live key is accepted only once its provider's adapter ships.** Going live, or changing a live key, needs two people.
- **A webhook proves a payment only when its signature covers the message.** Each provider's description says which kind it is. A fixed-value webhook only prompts a call to the provider's verify endpoint, and that answer decides.

**Consequences:**
- Staff can't compare a stored secret with the provider's dashboard; they replace it.
- Flutterwave and Credo payments are credited after one more call; a provider outage delays the credit and never invents one. The scheduled verify sweep (docs/15 §1) covers it.

**Alternatives considered:**
- **Showing a secret's last four characters:** useful for comparison, but it's part of the secret, and the phase's exit says none comes back.
- **Keeping gateway settings in Bursary:** Admissions takes payments too, and secrets would end up in two places.
- **Trusting the fixed value because it arrives over TLS:** TLS protects the message on its way to us; it doesn't show who sent it.

## ADR-044 — A training sandbox is a tenant of its own, with a kind that never changes
**Status:** Accepted (2027-01-01), the owner's decision with [spec 0051](specs/0051-training-sandbox-and-import-monitor.md). Builds on invariant 1 (tenant isolation) and refines [spec 0025](specs/0025-phase-1-control-plane.md) A7 (two people for destructive actions).

**Context:**
- Staff need to practise work that can't be undone on the real institution: publishing a curriculum, rolling a session over, a large import.
- The practice place has to look like their institution, and must never hold its people or secrets.
- Nothing today reads one institution in order to write another, and nothing marks an institution as not real.

**Decision:**
- **A sandbox is a tenant** with `kind = SANDBOX` and `sandbox_of`, both set when it's created and fixed by a trigger. It has its own key, rows and address, so row-level security already separates it.
- **One worker file copies the configuration,** in two separate transactions: a read under the institution's context, then a write under the sandbox's. No transaction sees both. A test allows no other file to do it.
- **Every table and column is classified** as copied, remapped, made up or left out. An unclassified one fails the build.
- **No database rule is relaxed for a sandbox.** Copied curricula and sessions go through their real steps.
- **One person may close and purge a sandbox.** Every other purge still needs two.

**Consequences:**
- Each new tenant table or column has to be classified for the copy, as it already is for the export.
- A sandbox takes one of its pool's places.
- The console's actions on an institution (suspending, its departure, going live, its agreement, its record) refuse a sandbox: it follows its institution.
- Lists, totals, notices and billing have to leave sandboxes out.

**Alternatives considered:**
- **A "practice mode" inside the real institution:** every query would have to remember it, and one that forgot would mix practice with real records.
- **Restoring a backup under another name:** it's a copy of real people's data, which spec 0025 E17 rules out.
- **One shared demonstration institution:** simpler, but nobody would recognise their own structure, and institutions would see each other's practice.
