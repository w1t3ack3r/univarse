# 18 — Roadmap

Nine phases (plus Phase 4b, Teaching & Learning + CA CBT) from an empty repo to GA. Each phase ships **working, deployed, tested vertical slices**: backend + UI + tests + docs together. No module is "done" on mock data.

Sizes are rough effort estimates for **one developer working with AI assistance**. They're for sequencing, not promises. Re-estimate at each phase start.

```mermaid
gantt
  dateFormat  X
  axisFormat  %s
  section Build
  P0 Foundations            :p0, 0, 6
  P1 Platform control plane :p1, after p0, 8
  P2 Institution setup      :p2, after p1, 10
  P1b Support + compliance  :p1b, after p2, 4
  P3 Admissions + Bursary   :p3, after p1b, 8
  P4 Records + Registration :p4, after p3, 6
  P4b Teaching + CA CBT     :p4b, after p4, 7
  P4c UniVarse Live (media) :p4c, after p4b, 5
  P5 Exams + Results        :p5, after p4b, 8
  section Pilot
  Pilot tenant go-live (returning students) :milestone, after p5, 0
  P6 Graduation + Transcripts :p6, after p5, 6
  P7 Hostel, Comms, Helpdesk, Reporting :p7, after p6, 6
  P8 Hardening + GA         :p8, after p7, 5
```
*(Units are weeks. Total ≈ 74 weeks, after Phase 1's re-estimate and Phase 1b ([spec 0025](specs/0025-phase-1-control-plane.md), 2026-10-28) and Phase 2's ([spec 0040](specs/0040-phase-2-institution-setup.md), 2026-11-26). Phases 6–8 overlap with pilot support. Because products are enabled independently (ADR-020), the pilot can go live on Core + Bursary + Academics even if Phase 4b slips. Results accept manually entered CA scores.)*

---

## Phase 0 — Foundations (~6 wks)

**Goal:** a secure, multi-tenant skeleton that every later module builds on.

- Monorepo (pnpm + Turborepo), shared configs, lefthook, commitlint, CI pipeline ([13](13-ci-cd-and-workflow.md)) with all security scans
- `compose.dev.yml` (Postgres 18, PgBouncer, Valkey, SeaweedFS ([ADR-025](19-decision-log.md); MinIO is unmaintained), Mailpit, Gotenberg, ClamAV)
- `packages/db`: platform + tenant Prisma schemas, roles/grants, **RLS template + checker**, `forTenant`, `withTenantTx`, API `ShardRegistry`
- API skeleton: NestJS/Fastify, config validation, tenant resolver, Problem Details filter, rate limiting, security headers, health endpoints, OTel + Pino, OpenAPI generation, `packages/api-client` generation
- **Identity:** users, argon2id, activation via OTP, login/logout, sessions (cookie), password reset, TOTP MFA, step-up, roles/permissions/scoped assignments, `PolicyService`
- **Audit** (hash chain), **outbox** + relay + BullMQ worker skeleton, **files** (presigned upload, ClamAV scan), **settings** module with typed keys
- Web skeleton: auth pages, workspace shell with permission-driven nav, design system in `packages/ui` with brand tokens, Storybook
- ~~Staging environment (single VM, hardened compose, managed Postgres)~~ → **local production-like stack** ([ADR-030](19-decision-log.md), 2026-10-12): hardened compose running the verified images by digest, local HTTPS, PgBouncer, Vault with TLS, local backups

**Exit criteria:**
- Two seeded tenants. The cross-tenant test suite passes (all 5 layers of [12 §3](12-testing-strategy.md))
- Login + MFA + step-up E2E green. CSP enforced over **local HTTPS** (ADR-030; was "on staging")
- Images signed, 0 high/critical findings. A **local deploy** runs only verified digests (ADR-030; was "staging deploy automatic from `main`")
- ADRs 001–012 accepted

**Fully local ([ADR-030](19-decision-log.md), 2026-10-12, owner decision):**
- **The change:** nothing is hosted or staged, and ADR-024's deferral of the staging criteria is superseded. There's **no deferred staging list**.
- **The criteria now:** each former staging criterion is a local one, and Phase 0 closes only when they're all met on the developer machine: HTTPS with CSP and `Secure` cookies, a local deploy of verified digests, PgBouncer, Vault with TLS and its audit device, and backups with a rehearsed restore.
- **Status:** Phase 0 is **closed** (2026-10-29), by the owner's sign-off on the closure below (#128).

### Phase 0 reconciliation (2026-10-11, `main` at `0fe02f9`; brought up to date at closure, 2026-10-28)

Each roadmap line checked against the repository, CI and the decision log.
- **Legend:**
  - ✅ **met**, with evidence;
  - 🟡 **partial**;
  - ❌ **not built**;
  - ⏸ **deferred** by a named ADR.
- **What counts as met:** CI-verified unless stated.
- **An ADR defers work; it doesn't satisfy the criterion.** Deferred items are listed separately below and stay unmet.

**Build items**

| Roadmap line | Status | Evidence / what's missing |
|---|---|---|
| Monorepo (pnpm + Turborepo), shared configs | ✅ | `turbo.json`, `tsconfig.base.json`, `eslint.config.mjs` (strict type-checked), `.prettierrc.json`, `.editorconfig` |
| lefthook, commitlint | ✅ | **Built by [spec 0024](specs/0024-ci-security-gates.md) PR B** ([13 §2](13-ci-cd-and-workflow.md)), installed by `pnpm install`:<br>• pre-commit: gitleaks on the staged changes, pinned and checksum-verified;<br>• commit-msg: the Conventional Commit check, by the same code as CI's PR-title check (it replaced commitlint, which took 4–5 s);<br>• pre-push: ESLint on the pushed files and the affected typecheck.<br>A commit takes 2–4 s. Prettier waits for the one formatting PR (H3, the owner's call). |
| CI pipeline ([13](13-ci-cd-and-workflow.md)) "with all security scans" | ✅ | **In place:** build, typecheck, lint, unit, DB/crypto/API integration, migrations, RLS gate, seed twice, E2E desktop and mobile, OB12 compiled processes, contract freshness, `api-breaking-changes` (required), gitleaks, `pnpm audit --audit-level high`. **Built by [spec 0024](specs/0024-ci-security-gates.md) PR A:**<br>• Semgrep, CodeQL (read-only, no upload), osv-scanner, the license check and Checkov, each blocking on the whole tree, with its proof;<br>• the PR-title check;<br>• Dependabot for the actions.<br>Trivy, the SBOMs and signing came with [spec 0013](specs/0013-container-images-scan-sign.md). **Required on `main`** (the owner, 2026-10-28; ruleset `protect-main`, active): `build-test`, `secrets-scan`, `api-breaking-changes`, `pgbouncer-image`, `pgbouncer-isolation`, `pgbouncer-compare`, `security-scans` and `codeql`. |
| `compose.dev.yml` services | ✅ | Every service the line names runs locally. **In compose:** Valkey, Mailpit, Vault, SeaweedFS ([ADR-025](19-decision-log.md)), ClamAV, Gotenberg (`docs` profile, which no feature uses yet), the OTel Collector and Jaeger (optional). **Postgres 18:** native on the host by [ADR-015](19-decision-log.md); CI uses `postgres:18`. **PgBouncer:** ✅ built from source on distroless, in transaction pooling ([spec 0017](specs/0017-pgbouncer-isolation.md)); the isolation suites run through it in CI (`pgbouncer-isolation`, `pgbouncer-compare`), and the stack's API and worker reach PostgreSQL only through it ([spec 0019](specs/0019-local-production-stack.md)). Was 🟡 only for PgBouncer, now built. |
| `packages/db`: schemas, roles/grants, RLS template + checker, `forTenant`, `withTenantTx`, `ShardRegistry` | ✅ | Platform and tenant Prisma schemas; `db:setup` least-privilege roles; `rls:check` with a negative control ([12 §3](12-testing-strategy.md) layer 1); `forTenant`/`withTenantTx` in `packages/db`; `ShardRegistry` in the API. Pool limits per [ADR-026](19-decision-log.md). |
| API skeleton: NestJS/Fastify, config validation, tenant resolver, Problem Details, rate limiting, security headers, health, OTel + Pino, OpenAPI, `api-client` | ✅ | Tenant from the Host; zod config at boot; Problem Details filter (503 `server.busy` per ADR-026); Valkey rate limits; security headers; `/health/live` and `/health/ready`. Logs and traces: [spec 0012](specs/0012-observability-logs-and-traces.md), complete. Contract and client: [spec 0011](specs/0011-openapi-and-api-client.md), complete. |
| Identity: users, argon2id, OTP activation, login/logout, cookie sessions, password reset, TOTP MFA, step-up | ✅ | Specs 0001 and 0005, ADR-016. MFA secrets under envelope encryption (spec 0006). Login, MFA and step-up E2E in CI. |
| Identity: roles/permissions **scoped assignments**, `PolicyService` | ✅ / ⏸ | Split by [ADR-028](19-decision-log.md):<br>• **Institution scope: ✅ enforced.** Roles, the permission catalog and assignments are built.<br>• **Central `PolicyService`: ✅** ([spec 0018](specs/0018-policy-service.md)): one pure `evaluate()` decides every permission; a static guard keeps every read of an actor's grants inside it; `role_assignment` has a CHECK tying `scope_id` to the scope.<br>• **Negative tests: ✅** a matrix over every permission × scope type × MFA × step-up, and each of the five resource scopes refused end to end (`GET /users` 403, absent from `/auth/me`, `canManage` false).<br>• **Resource scopes:** ⏸ deferred to each scope's first consuming module (`ORG_UNIT`, `PROGRAMME`, `COHORT`, `COURSE_OFFERING`, `HOSTEL`). **Not met.** |
| Audit (hash chain) | ✅ | Spec 0002 Part A. |
| Outbox + relay + **BullMQ** worker skeleton | ✅ / ⏸ | **Outbox:** a durable worker (claim with `SKIP LOCKED`, backoff, dead state, encrypted payloads; spec 0002 Part B), with request → delivery tracing (spec 0012 OB10). **BullMQ:** ⏸ deferred by [ADR-019](19-decision-log.md), with its revisit trigger recorded. |
| Files (presigned upload, ClamAV scan) | ✅ | [Spec 0010](specs/0010-file-uploads.md), against real SeaweedFS and ClamAV. |
| Settings module with typed keys | ✅ | Spec 0007: one key end to end, plus the registry. |
| Web: auth pages, workspace shell with permission-driven nav | ✅ | Spec 0005: login, MFA verify, activation, reset, MFA enrolment, the step-up dialog, and the workspace shell with gated nav (W6). E2E desktop and mobile in CI. A per-request nonce CSP is sent locally (`apps/web/src/proxy.ts`). |
| Web: design system in `packages/ui` with brand tokens | ✅ | `packages/ui` (`tokens.css`, components, icons). |
| Web: **Storybook** | ⏸ | Not installed. Deferred by [ADR-027](19-decision-log.md), to be revisited before Phase 2's UI expands. **Not met.** |
| Staging environment → **local production-like stack** | ✅ | ADR-030, [spec 0019](specs/0019-local-production-stack.md), [spec 0020](specs/0020-local-backups-and-shred-ledger.md). **Built and running:**<br>• PR A (2026-10-20): hardened compose running the verified images by digest, with PgBouncer over TLS;<br>• PR B (2026-10-21): the HTTPS edge with a name-constrained CA;<br>• PR C1 and C2 (2026-10-21/22): Vault on TLS with its audit device, failing closed; production refuses a plaintext Vault (ADR-018 closed);<br>• spec 0020: the shred ledger (PR A, on 2 destinations), Vault on Raft, WAL archiving and sealed sets (B1), `stack:backup status` and the daily schedule (B2a), and the rehearsed restore, the shred drill and the real restore (B2b, #123; fixes from the owner's runs: #125, #126, #127). Sets go to `D:\univarse-backups`; the backup key was replaced on 2026-10-27 (#124).<br>**The rehearsed restore passed** on the owner's machine (2026-10-28, [record](ops/drills/2026-10-28-restore-rehearsal.md)): set `20261028T034203Z-7f7e` on the release `c0c1cb0`, every check PASS, RTO 98 s, peak memory 111 MiB. The shred held: `shred-drill-20261028` read `ok` before recovery and `key_destroyed` after, and the real ledger was unchanged.<br>**The drill passed** on the owner's machine (2026-10-29, [record](ops/drills/2026-10-29-restore-and-shred.md)): `shred-drill-20261029` was created, sealed into set `20261029T000435Z-956a`, destroyed through the protocol (op `d33c3da6-530c-4ddd-a8d1-87961e67e0e0`) after the set was taken, and the set restored. It read `ok` before recovery and `key_destroyed` after; every check PASS, RTO 84 s, peak memory 114 MiB; the real ledger unchanged; no unnamed volume left behind (#129). |

**Exit criteria**

| Criterion | Status | Evidence / what's missing |
|---|---|---|
| Two seeded tenants | ✅ | `demo-uni`, `test-poly`; seeding runs twice in CI to prove it's idempotent. |
| Cross-tenant suite, all 5 layers of [12 §3](12-testing-strategy.md) | ✅ | **Layers 1–3:** ✅ (RLS checker, generic DB sweep, API route sweep: 30 real routes, 4 resource-by-id routes).<br>**Layer 4 (jobs):** ✅ for today's jobs: the outbox worker (B8, B10; OB8), the file-scan worker and the key sweep ([spec 0014](specs/0014-job-isolation.md), JI1–JI7).<br>**Layer 5 (caches/files):** ✅. Files are complete for the first slice. Products and key forget are on the invalidation bus: [spec 0015](specs/0015-cache-isolation.md) is complete for today's caches (2026-10-13; #66, head `b24fb4c`, merged as `b4df59d`; CI run `38450407103`). |
| Login + MFA + step-up E2E green | ✅ | Green in CI on every recent merge (32/32, desktop and mobile). A clean **local** run is a separate follow-up (cause measured; [spec 0012](specs/0012-observability-logs-and-traces.md)), not an extra exit requirement. |
| CSP enforced → **over local HTTPS** | ✅ | ADR-030, [spec 0019](specs/0019-local-production-stack.md) PR B (2026-10-21). Through `https://demo-uni.stack.univarse.localhost`:<br>• the nonce CSP;<br>• HSTS once at the edge, without `preload`;<br>• the `__Host-` session cookie `Secure; HttpOnly; SameSite=Lax`;<br>• the browser suite 34/34 against the stack, desktop and mobile, recording no CSP violation. |
| Images signed, 0 high/critical findings | ✅ | **Latest (2026-10-27):** the owner's release of `main` at `c0c1cb07dc410bab49bc3f03aa7852e5f46086d8` (`releases/2026-10-27-c0c1cb0.json`), deployed with its smoke passing, and the release the rehearsal above restored. All four images signed offline, **0 HIGH/CRITICAL** (Trivy 0.75.0, its database built 2026-10-27), **no active exceptions**. Inspection, misconfiguration, secrets with the canaries, PgBouncer's Grype gate and coverage controls, the smoke, the migrate smoke and the journeys all passed, and the three negative controls were rejected as required (a different key, an unsigned digest, the web image in the API's slot):<br>• API `sha256:e61b330488e0a5b22365ad739e8a2984da4f8f613410045e6378ccecfe358dcb`<br>• web `sha256:ec4c163b27c2f2a3967da46dbdee0034550c240f5650d6b0f695d395d0bad457`<br>• migrate `sha256:c9c1e07172f3cbe01f102fe6aca8d9c133169adb416f1629bb9b3b848d0a9510`<br>• PgBouncer `sha256:6c25a1443703a99436227bcc6118161044ef19933363a741d3f1cd4099bdb9c9`<br>**Before it (2026-10-22):** the owner's release of `main` at `f6abefad63963b98a7c9cb89e4820e33a1d984f9` (spec 0019 C2). All four images were signed offline with the current key, with **0 HIGH/CRITICAL** and **no active exceptions**. Every gate passed, the smoke now including the plaintext-Vault refusal, and `pnpm images:verify` verified it independently in deploy mode:<br>• API `sha256:9a32f9a359b10066c114cdbb7a5374b462b728010ef276fc065af67087010421`<br>• web `sha256:82c5ea37d7ee36b0988550699f7ce8ab067133cfab09e108c26eeaa273cc693f`<br>• migrate `sha256:9c94430765c72df8e67783665921121882d3b59d24c7b875cb5c7c817a02fd17`<br>• PgBouncer `sha256:0fff3a9e3c3549ea5f9a241eaa6b069cedddf071b7c9b3d707c3dff61b0ad3f4`<br>**Met again (2026-10-20)** by the owner's first four-image release (spec 0019), on `main` at `0cf53d88ea207b5c1b6af88e52390b10a1c92ced`, signed with the current key. All four images were signed offline, with **0 HIGH/CRITICAL** and **no active exceptions**. Every gate passed: inspection, misconfiguration, secrets with the canaries, PgBouncer's PB10 gates, the smoke, the migrate smoke and the journeys:<br>• API `sha256:af11b58c301b6696c94cf5d8a1d180033b31e3d59c523343fc732143a32e4d0e`<br>• web `sha256:c53bcfcb6ad651b65a942fa70ce910159b8e16883467357f450bf72cd5d5b517`<br>• migrate `sha256:2ba12ba96147454f212e6e27e140cfa8c4d05e1e287db1783752437da9dc3b63`<br>• PgBouncer `sha256:c27b9b0bb29df49da6ad8f00bba26259dc93ee16d383800fc60d9020f836b050`<br>`pnpm images:verify` independently verified it in deploy mode.<br>**History:** re-pending from the key rotation (2026-10-19): the password of the first signing key was lost, so the owner replaced the key, then replaced it again before it signed anything because its password was displayed in clear (`infra/signing/cosign.pub`, sha256 `48815009fd3c…`; [key history](../infra/signing/README.md#key-history)). The release below was signed with the old key and no longer verifies. **Met again** by the first four-image release (spec 0019) signed with the new key; the gates themselves were green on that build (2026-10-19).<br>**Before the rotation:** [Spec 0013](specs/0013-container-images-scan-sign.md) LR10, 2026-10-12/13.<br>**The release:** the owner's real-key local release on `main` at `12083b8ebe7362db3123a8d67a1b4c3b2a09907f`, signed with the key whose public half is `infra/signing/cosign.pub` (sha256 `386c0f55f82e60005a03526454cd287d10eb87534d4e829c1dd7e774900de194`).<br>**Published:** API `sha256:8af794d21a95444fda06a876edfed514c1419e4a3ab146c02a8488fbbf5ed0db`, web `sha256:1d0c627d2b838d4f08538b272cea0aec918baca2b3e2b146327ef22d8667553f`. Both images were signed offline with the owner's key, with **0 HIGH/CRITICAL** findings (23 MEDIUM and 8 LOW, unfixed, from the base) and **no active exceptions**.<br>**The deploy check:** `pnpm images:verify` independently verified both digests against `infra/signing/cosign.pub`.<br>**Spec 0013 is closed** (2026-10-13; the CS16 completion record is in the spec). LR9's deploy integration is transferred to the local deploy (item 7.4) as a blocking criterion. The CS12 workflow-policy check is in CI. LR8 is met: the first reviewed `pnpm images:prune --apply` (2026-10-13) removed the rehearsals and left `12083b8` verifying independently, with all 164 of its blobs present. |
| Staging deploy → **local deploy of verified digests** | ✅ | ADR-030, [spec 0019](specs/0019-local-production-stack.md) PR A (2026-10-20). `pnpm stack:deploy` runs only digests verified with the committed public key, then smoke-checks the stack. LS3's tests cover six edited records, each starting nothing, and a held lock. The first real deploy ran `0cf53d8`'s four verified images, and its smoke passed (the evidence is in the spec's notes).<br>**Carries spec 0013 LR9's deploy integration as a blocking criterion:** the registry lock throughout verification and startup; verification before any container starts; nothing from a rejected record runs. |
| ADRs 001–012 accepted | ✅ | All accepted on 2026-09-30 ([19](19-decision-log.md)). |

**Formerly deferred to staging, now local requirements (ADR-030):**
- backups with a rehearsed restore. **Done** (spec 0020; the rehearsal on 2026-10-28 and the drill on 2026-10-29);
- ADR-018's closure, by running the `vault` provider with TLS in the local stack. **Done** (2026-10-22, [ADR-018](19-decision-log.md));
- PgBouncer in the deployed path (ADR-015). **Done** (spec 0019 PR A2, 2026-10-20).

**Tracked gaps that stay open:**
- ~~**Retiring CI10's bindings**~~ **Done (2026-10-23, [spec 0022](specs/0022-retire-ci10.md)):** the static guard is retired. The database capture of [spec 0016](specs/0016-platform-invalidation-outbox.md) covers every writer, and `rls:check` fails if a trigger is disabled or dropped.
- ~~**Crypto-shredding and restore safety**~~ **Done ([spec 0020](specs/0020-local-backups-and-shred-ledger.md)):** the shred ledger, on 2 destinations, re-applies every recorded destruction after a restore. The rehearsal on 2026-10-28 showed it: a tenant destroyed after the set was taken was readable in the restored database, and `key_destroyed` once recovery ran.
- ~~`GET /users` pagination.~~ **Done (2026-10-23, [spec 0021](specs/0021-users-pagination.md)):** cursor pages by username, and query parameters in the contract.
- ~~**Renewing the stack's Vault tokens.**~~ **Done (2026-10-25, [spec 0023](specs/0023-vault-app-token-renewal.md), #110, deployed as `e6a0066`):** both tokens renew themselves (the API and worker every 6 hours, the backup at each run, every deploy), a dead one is re-issued, and the smoke check fails under 7 days left. Both now run to 2026-11-26, and keep being renewed.

**Phase 0 status: closed (2026-10-29),** by the owner's sign-off. Three separate lists follow.

**Completed:** every ✅ row above.

**Remaining work, in order:**
1. **Spec 0013, locally:**
   - **Done:** steps 1–3 and the local release; the real-key release (LR10) is met.
   - **Done since:** the CS12 workflow-policy check, in CI.
   - **Done since:** LR8. The first reviewed `pnpm images:prune --apply` left every kept release verifying independently.
   - **Done since:** CS13 (#62). `pnpm images:proofs` makes 11 gates fail for their intended reasons, against passing controls, locally and in CI.
   - **Closed 2026-10-13.** Transferred: LR9's deploy integration, into item 7.4 below.
2. **Job isolation:** cross-tenant claim tests for the file-scan worker and the key sweep (layer 4). **Done** ([spec 0014](specs/0014-job-isolation.md); #64, head `6d3e358`, merged as `a8a7e52` on 2026-10-13).
3. **Cache isolation:** product-cache invalidation (P7) and key-forget propagation (layer 5). **Done** for today's caches ([spec 0015](specs/0015-cache-isolation.md), completion record; #66, head `b24fb4c`, merged as `b4df59d` on 2026-10-13). Follow-up: the database-trigger and platform-outbox spec, for the writes the static guard can't see.
4. **PgBouncer:** isolation tests through the intended pooling mode (transaction pooling), as a CI job (ADR-015). **Done** ([spec 0017](specs/0017-pgbouncer-isolation.md), [12 §3.2](12-testing-strategy.md)): implemented on #71 and green in CI (run 38876851157 on `f4442fe`, 2026-10-16). It merges once `pgbouncer-isolation` and `pgbouncer-compare` are required checks on `main`. PgBouncer in the deployed path stays item 7.1.
5. **CI and local gates:** done by spec 0024: the CI security scans (PR A, #115) and the local hooks (PR B). `security-scans` and `codeql` are required on `main` (2026-10-28).
6. **Authorization:** the central `PolicyService`, reusing the existing logic, with negative tests for non-institution scopes (ADR-028). **Done** ([spec 0018](specs/0018-policy-service.md), #75, 2026-10-18).
7. **The local production-like stack (ADR-030),** in this order:
   1. PgBouncer in the deployed path. **Built** (spec 0019 PR A2, 2026-10-20): the stack's API and worker reach PostgreSQL only through it, over verified TLS. PB1 through the stack's PgBouncer follows in PR B;
   2. local HTTPS edge with a local certificate authority (CSP and `Secure` cookies over HTTPS). **Built** (spec 0019 PR B, 2026-10-21): Caddy with a name-constrained edge CA, the redirect and HSTS at the edge; PB1 and PB2 pass through the stack's PgBouncer;
   3. Vault with TLS and its audit device, running the `vault` provider. **Done** (spec 0019 PR C1 and C2, 2026-10-21; the release `f6abefa` on the stack, 2026-10-22). The stack's Vault is on TLS with its audit device, failing closed, and production refuses a plaintext Vault. **ADR-018 is closed;**
   4. a local deploy of verified digests. **Built** (spec 0019 PR A2, 2026-10-20; LS3's tests, and the first real deploy of `0cf53d8`). **Blocking, transferred from spec 0013 LR9.** The deploy:
      - holds the registry lock for the whole of verification and startup;
      - verifies the exact digests with `verifyRelease` before starting any container, against roles and Dockerfiles from trusted code and the commit from the deployment target;
      - runs only those digests;
      - starts nothing from a rejected record, shown by a test with an edited record;
   5. local backups with a rehearsed restore, and the shred ledger. **The shred ledger is built** (spec 0020 PR A1, A2 and A3: the destruction protocol, recovery, and the waiver). **The backups are built and running** (PR B1, 2026-10-24: Vault on Raft, WAL archiving, sealed sets). **The rehearsed restore is built** (B2a #107; B2b: `stack:restore-rehearsal`, `stack:drill`, `stack:restore`, with CI's restore test on the pinned images). **The rehearsal passed** on the owner's machine (2026-10-28, [record](ops/drills/2026-10-28-restore-rehearsal.md)). **The drill passed** (2026-10-29, [record](ops/drills/2026-10-29-restore-and-shred.md)), which closes this item.

**Deferred requirements: not met, and not counted as done in Phase 0.** By the owner's decision (2026-10-23), **Phase 0 closes with these three formally deferred.** Each is built when the first feature that needs it is built, and it's listed in that phase's build list below, so it starts as work there, not as a footnote:
- **BullMQ** ([ADR-019](19-decision-log.md)): **Phase 1**, with the provisioning job (the first job needing resumable steps, priorities or rate limits); results day (Phase 5) needs it regardless.
- **Storybook** ([ADR-027](19-decision-log.md)): **Phase 1**, with the console, the second app built on `packages/ui`. That's earlier than ADR-027's "before Phase 2", because the console is where a shared component catalogue starts paying off.
- **Resource-scope enforcement** ([ADR-028](19-decision-log.md)): with each scope's first consuming module. `ORG_UNIT` and `PROGRAMME` in **Phase 2**, `COURSE_OFFERING` and `COHORT` in **Phase 4**, `HOSTEL` in **Phase 7**. Until then, a grant with these scopes stays inert (the safe failure), with its negative tests in place (spec 0018).

**Carried out of Phase 0, not exit requirements** (from the retired `docs/HANDOFF.md`):
- **Third-party images' HIGH findings.** The pinned postgres image has 2 CRITICAL and 86 HIGH findings, none in our code. The 2 CRITICALs were assessed on 2026-10-24:
  - libxml2 CVE-2026-6653 needs SQL access to XML functions the app doesn't use, on the internal `db` network, and Debian 13 has no fix yet;
  - Go's crypto/tls CVE-2025-68121 is in `gosu`, the entrypoint's privilege drop, which makes no TLS connection.

  mailpit moved to v1.32.0, with 0 CRITICAL and 0 HIGH. **Carried into Phase 1** (owner's decision, 2026-10-28): the 86 HIGH are reviewed one by one there, listed in its build list below, with a recheck when Debian ships the libxml2 fix. **Reviewed 2027-01-01** on PostgreSQL 18.7's image: [09 §2.3.1](09-container-security.md).
- **Owner housekeeping:**
  - delete the old backup key file once every set sealed to it is pruned, around 2026-12-01;
  - delete the old Vault file storage `univarse-stack_vault-data` when the owner chooses (B-4);
  - compact the Docker VHDX.
- **Small follow-ups:** the integration tests remove containers with `docker rm -f -v`; raise Trivy's timeout if its secret scan times out again.

**Separate follow-up, not an exit requirement:** a clean local E2E run. **Closed 2026-10-13 with containerised evidence:** the local release rehearsal of `12524dd` (spec 0013) ran the full browser suite locally against the containerised API, worker and web: **32 passed, no flakes**. The owner accepted that run as closing this follow-up. It is containerised evidence, not a run of `pnpm test:e2e` against the dev servers.

## Phase 1 — Platform control plane (~7–9 wks)

**Plan:** [spec 0025](specs/0025-phase-1-control-plane.md), approved by the owner on 2026-10-28 (A1–A14, the extras E1–E12). Re-estimated from ~4 weeks: at Phase 0's pace, S0–S8 is 6 to 8 weeks, and **7 to 9 with the extras E13 to E27** (spec 0025's amendment of 2026-11-02), mostly in S6. Each slice gets its own spec before it's built.

| Slice | What it delivers | Spec |
|---|---|---|
| **S0** Phase start | The console's threat-model rows (T23–T30); **Storybook** for `packages/ui` with an accessibility gate in CI ([ADR-027](19-decision-log.md)) | [0026](specs/0026-phase-1-start-threat-model-and-storybook.md): **done**. Merged as #133 |
| **S1** The console's shell | `apps/console`; the platform API process; the console host with its allowlist; the `univarse_console` role; the fifth signed image | [0027](specs/0027-console-shell.md): **done** (2026-11-02). PR A (#135) and PR B (#138) merged; released and deployed as `a4d0266`, five images; the smoke proves the allowlist at both layers |
| **S2** Platform identity | The OWNER bootstrap CLI; login with mandatory TOTP; sessions, step-up; staff invite and roles; `platform.*` permissions; every action audited | [0028](specs/0028-console-identity.md): **done** (2026-11-06). PR A (#144), PR B (#145) and PR C (#146) merged; released and deployed as `db7d824`, then `bdb6a8d` with #153's mail relay fix; the owner signed in on the stack with TOTP. Two zlib exceptions are active until 2026-12-05 |
| **S3** Seeing what happened | The platform audit viewer with chain verification; security events; the monthly access review | [0031](specs/0031-seeing-what-happened.md): **done** (2026-11-09). PR A (#156) and PR B (#158) merged; released as `69e4ee8`; the first chain verification passed and the first access review is attested |
| **Contact details** | Changing an email address, for staff and institutions' users alike: a step-up, proof of the new address, a 72-hour undo, and an administrator's correction | [0032](specs/0032-contact-details.md): **done** (2026-11-09). PR A (#159) and PR B (#160) merged; released as `69e4ee8`, with S3 |
| **S4** The tenant registry | Tenant list and detail; profile, branding and the regulatory profile; entitlements per tenant; global search | [0033](specs/0033-tenant-registry.md): **done** (2026-11-11). PR A (the backend, #164), PR B (the screens, #165) and PR C (branding in the web app, #167) merged; released as `3b14a76`; the owner's branding check passed on the stack |
| **S5** Provisioning | **BullMQ** ([ADR-019](19-decision-log.md)); the resumable provisioning job, from an institution template (university, polytechnic, college of education); the first IT Admin invite; the go-live checklist | [0034](specs/0034-provisioning.md): **done** (2026-11-13). PR A (the backend, #175), PR B (the console's screens and J1, #176) and PR C (the stack, #177) merged; released as `8601852`; the owner created an institution on the stack and took it live |
| **S6** Approvals, suspension, notices | The two-person engine; suspend and resume; announcements and maintenance notices with a delivery log; release rings and release notes; incident records with their status for institutions; the console inbox | [0037](specs/0037-approvals-suspension-notices.md): **done** (2026-11-14). PR A (the approval engine and the inbox, #182), PR B (suspension and resume, #183), PR C (notices, their emails and delivery log, release rings, #184) and PR D (incidents, #185) merged; released as `cc40490`; the owner suspended and resumed an institution, published a notice, ran an incident and made an OWNER through an approval on the stack |
| **S7** Offboarding and purge | The export window and warnings; the encrypted tenant export; archive; purge as a crypto-shred, by two people | [0038](specs/0038-offboarding-and-purge.md): **done** (2026-11-22). PR A (offboarding, #188), PR B (the encrypted export, ADR-037, #189), PR C (the purge and its certificate, `pnpm stack:purge`, #190) and PR D (the test clock, `pnpm stack:clock`, #191) merged; released as `135236a` after #193's image fixes; the owner offboarded a test institution, took and opened its export, archived it by the test clock, purged it with a second person, and checked its certificate, a restore's `key_destroyed` and its reserved slug on the stack |
| **S8** Shards and migrations | The shard view; migration runs per shard; with [spec 0036](specs/0036-hybrid-tenancy.md) (approved): shard kinds and capacity, ready dedicated databases, placement by level | [0039](specs/0039-shards-and-migrations.md): **done** (2026-11-25). PR A (servers and shard status, migration runs per shard, maintenance, #196), PR B (`pnpm stack:shards`: ready, migrate, retire, drill; PgBouncer's fallback for dedicated databases, #197), PR C (placement by level, claimed at creation; shard health; the second-server and isolation tests, #198) and PR D (the console's Shards page, each institution's level, the inbox's shard items, #199) merged; released as `1f6f2ea`; the owner made two ready databases, provisioned a dedicated institution onto one, saw both on the Shards page and ran the migration drill on the stack |

- **Every slice S0 to S8 is done (2026-11-25).** **Owner's decision (2026-11-26):** Phase 2 starts now; the item carried from Phase 0, just below, stays open and is done alongside it, and Phase 1's exit criteria are confirmed with it.
- **Carried from Phase 0 (owner decision 2026-10-28), reviewed 2027-01-01:** the pinned postgres image's HIGH and CRITICAL findings, each one reachable or not from how the stack runs PostgreSQL ([09 §2.3.1](09-container-security.md)). The pin moved from 18.6 to 18.7. Still to do: move it again when Debian ships the libxml2 fix.
- **Out of Phase 1, with their triggers (spec 0025):** custom domains (TXT verification, on-demand TLS) wait for hosting (Phase 8); platform invoices and usage wait for students to count (Phase 4); the support channel, plans, and the compliance and operations features are Phase 1b; WebAuthn stays Phase 8. Console screens that watch something built later arrive with it: Phase 2 (the training sandbox, the import monitor), Phase 3 (messaging delivery, integration status) and Phase 6 (the verification monitor).

**Exit:**
1. **J1 E2E green:** a tenant is created, provisioned, and its IT Admin activated with MFA, in under 10 minutes.
2. **A suspended tenant is blocked with 423** (J10).
3. The console host refuses a non-allowlisted address, at the edge and in the app.
4. No console login without TOTP, and a deactivated staff member's sessions end at once.
5. Every platform route declares a permission and audits its writes (the route sweep, extended).
6. The console can't read tenant personal data: `univarse_console` has no grant on any tenant database.
7. A two-person action can't be approved by its requester.
8. Five signed images released, verified and deployed.

## Phase 1b — Support, plans and compliance (~4–5 wks, before Phase 3)

The rest of [spec 0025](specs/0025-phase-1-control-plane.md) (owner decision 2026-10-28): built after Phase 2 and before Phase 3, so the first real institution has support and compliance in place before admissions and payments.

| Slice | What it delivers |
|---|---|
| **S9** Support and break-glass | Platform tickets from IT Admins with SLA timers ([14](14-observability-and-operations.md)), two-way messages and attachments; the break-glass decision (spec 0025 A14); the help centre |
| **S10** Plans and subscriptions | Plans and subscriptions driving entitlements, prices in `bigint` kobo; contracts, renewals and key contacts; the onboarding pipeline; the versioned price book, setup-fee and deposit invoices, credit notes, payments and receipts ([spec 0030](specs/0030-institution-billing.md) P1) Billing follows [spec 0030](specs/0030-institution-billing.md) as amended by the billing policy [BP-1](billing-model.md) (2026-11-10). |
| **S11** Compliance and operations | The NDPA registers (DPAs, sub-processors, the incident register with its clocks, the audit-return evidence pack) `[VERIFY with counsel]`; the peak-days calendar; the read-only operations snapshot; the key view; adoption and health per institution; peak-load planning and per-institution limits; the data requests register |

**Exit:** each slice's acceptance in spec 0025, plus: an IT Admin raises a ticket and gets a reply, with both sides logged; a plan change changes entitlements, audited; the operations snapshot holds nothing secret (a test).

## Phase 2 — Institution setup (~9–11 wks, re-estimated)

**Plan:** [spec 0040](specs/0040-phase-2-institution-setup.md), **approved by the owner on 2026-11-26, all as written** (Q1 to Q16, T40 to T45, ADR-039). It turns the owner's Phase 2 guidance documents (2026-11-26, kept locally) into slices and decisions. **They widen the phase:** universities, polytechnics and colleges of education on one academic core with institution-type profiles (Q1, ADR-039), a real staff model (Q7), prerequisite and elective rules, effective-dated history. Re-estimated from ~6 to **about 9 to 11 weeks** (Q16). Each slice gets its own spec before it is built.

| Slice | What it delivers |
| --- | --- |
| **P2-S0** Phase start | The threat rows T40–T45 and ADR-039 (done with spec 0040); the institution-type profiles as versioned data, copied at provisioning: [spec 0041](specs/0041-institution-profiles.md), approved by the owner on 2026-11-26 with refinements. **Done (2026-11-26):** released as `e94e732`, deployed, and checked on the stack by the owner |
| **P2-S1** The org tree | [Spec 0042](specs/0042-org-tree.md), **approved by the owner on 2026-11-26** (Q1 to Q16). **PR A merged** (#206: the model, the rules, the API, the `ORG_UNIT` scope; decisions approved 2026-11-27). **PR B merged** (#207: the Structure page as the institution's organisation chart, and the unit types page; decisions approved 2026-11-27), with the drag fix after the first release (#208). **Done (2026-11-30):** released as `0460be6`, deployed, and checked on the stack by the owner. Open with it: the contract release dropping `org_unit`'s old `kind`, `type` and `status` columns (Q16). Configurable unit types and names; create, edit, move (with an accessible "Move unit"), archive; effective-dated history; codes locked once used in an identifier; **`ORG_UNIT` scope** (ADR-028) |
| **P2-S2** The import framework | [Spec 0043](specs/0043-import-framework.md), **approved by the owner on 2026-11-30** (Q1 to Q18, ADR-040), with the two P2-S1 follow-ups (the old `org_unit` columns' first contract step, and the top-bar token). **PR 0 merged** (#212; Q-01 to Q-04 approved 2026-12-01). **PR A merged** (#215: the engine and the org-units importer; Q-A1 to Q-A6 approved 2026-12-02); **PR B merged** (#216: the screens, UniVarse's own template recognised on upload, the top-bar token; Q-B1 to Q-B7 approved 2026-12-04); the batched commit and the 50k-row test move to S3 (Q-A4). **Done (2026-12-04):** released as `95ab35e`, deployed, and checked on the stack by the owner. **Step 2** (dropping the old columns, with the two retired platform columns) is built and ships in the next release; from its deploy, a rollback reaches no release older than `95ab35e`. Upload → validate → preview → commit, idempotent and resumable, used by every later module; its first importer (org units); progress and counts mirrored for the console |
| **P2-S3** Staff | [Spec 0044](specs/0044-staff.md), **approved by the owner on 2026-12-04** (Q1 to Q28, T46; revision 3, after the owner's three reviews): three PRs (the model and the API; the staff importer with the batched commit and value maps; the screens), about 4 weeks. **PR A merged** (#218: the model, the migration and projection, the rules, the API; acceptance 1 to 11; its decisions approved 2026-12-05). **PR B merged** (#219, decisions approved 2026-12-05: the staff importer: value maps, name splits to confirm, the batched commit with per-batch re-checks, the 50k-row and leak tests; acceptance 12 to 17, the pilot's staff list matching its answer key). **PR C merged** (#220: the screens: Staff's desk and roll, a staff member's page, Offices as lanes with filters by office and by unit, governance bodies, email changes, Staff settings, the unit's Leadership and Staff, "Import staff"; acceptance 18; its decisions C1 to C12 approved 2026-12-05, C13 on 2026-12-06). **Done (2026-12-06):** released as `0722cf7`, deployed, and acceptance 19 checked on the stack by the owner. **The seeded defaults checked against the pilot institution (2026-12-06, D1 to D5):** deputies grant no role by default, and "Pre-retirement Leave" replaces "On Retirement" (profiles `@3`); released as `292d00e` and deployed on 2026-12-08, with P2-S2's Step 2. **Open with it:** the pilot's organogram, what its roll means by "Sabbatical", and a real staff roll among its spreadsheets. Profiles; categories, cadres, ranks, grades; offices and appointments granting scoped roles for their dates; employment type and status; governance bodies; bulk staff import with activation invites |
| **P2-S4** Programmes and courses | [Spec 0047](specs/0047-programmes-and-courses.md), **approved by the owner on 2026-12-08** (Q1 to Q28, ADR-041, T47): four PRs, about 4 weeks. **PR A merged** (#229: the lists, programmes, accreditation, the `PROGRAMME` scope, the Programme Coordinator; acceptance 1 to 9; A1 to A16 approved 2026-12-08). **PR B merged** (#230: courses, their codes and history; equivalences by two people; acceptance 10 to 12; B1 to B10 approved 2026-12-08). **PR C merged** (#233: the programme and course importers; acceptance 13 to 16; C1 to C10 approved 2026-12-09; the distroless bases bumped 2026-12-10 to Google's rebuild with libc6's fix for CVE-2026-136270, so no exception was needed). **PR D1 merged** (#234: the programme screens, the desk, Academic settings, the programme import; acceptance 17; D1 to D11 approved 2026-12-10). **PR D2 merged** (#236 `6a0bd8d`: courses and equivalences, the unit page's programmes and courses, the course import, equivalences on the desk; acceptance 18; E1 to E12 approved 2026-12-13). Qualification families (B.Sc. … Ph.D.; ND, HND, NID; NCE, B.Ed., PGDE); programme ownership, durations, entry modes (HND admission as its own route), options and NCE subject combinations, accreditation records; the course catalogue with tags and contact hours; approved equivalences; **`PROGRAMME` scope** |
| **P2-S5** Curricula | [Spec 0048](specs/0048-curricula.md), **approved by the owner on 2026-12-13** (Q1 to Q26, T48, T49): five PRs, about 5 weeks. **PR A built** (versions, their contents, copies, the checks, the version for a cohort, and the database's guards; acceptance 1 to 5; A1 to A13 approved 2026-12-15). **PR B built** (the chain, submitting, decisions, publishing, regulators' decisions and the desk's API; acceptance 6 to 10, a decision's documents moving to D2; B1 to B14 approved 2026-12-15; B15, no outbox event for curricula until a module needs one, the owner's decision 2026-12-16). **PR C built** (the curriculum importer: the pilot's four layouts to one draft, holds for what the person decides, Academics' own importer; acceptance 11 and 12; C1 to C14 approved 2026-12-16). **PR D1 built** (the programme's Curricula, a version's page and its editor; acceptance 13; D1.1 to D1.8 approved 2026-12-16). **PR D2 split in two** (the owner's choice, 2026-12-16). **PR D2a built** (the review's screens, a decision's documents, the desk and the chain's settings; acceptance 8's documents; D2a.1 to D2a.10 approved 2026-12-17). **PR D2b built** (the curriculum import's screens, and acceptance 14's journey across S4 and S5; D2b.1 to D2b.8 approved 2026-12-17). **Done:** released as `c3b61bf`, deployed on 2026-12-17, and checked on the stack by the owner on 2026-12-18 (acceptance 15); the pilot set's local checks met (spec 0043 acceptance 12, spec 0047 acceptance 13 and 14, this spec's 11). Versions by admission cohort, immutable once published; elective groups and prerequisite rules; SIWES, Teaching Practice, project and practical requirements; the configurable approval chain (HOD → Dean → Senate or Academic Board), external approvals recorded separately |
| **P2-S6** Calendar and rollover | [Spec 0049](specs/0049-calendar-and-rollover.md), **approved by the owner on 2026-12-18** (Q1 to Q24, T50): three PRs, about 3½ weeks. **PR A built** (the calendar: types, sessions, periods, windows, overrides, which window applies, the API, "current" from the active session; acceptance 1 to 7; A1 to A11 approved 2026-12-18, A12 on 2026-12-20). **PR B built** (the rollover: the dry run, confirmation, the worker's operations, the pause and the activation; acceptance 8 to 12; B1 to B11 approved 2026-12-22). **PR C1 built** (the calendar's screens, drawn as the year ribbon: the Calendar, a session's page, which times apply, a programme's windows, the types in Academic settings; acceptance 13). **PR C2 built** (the rollover wizard; J2 as the S3-to-S6 journey; acceptance 14 and 15; C5 to C8 approved). Sessions and their lifecycle; semesters and special periods; windows with programme > department > school/faculty > institution overrides; the rollover orchestrator, framework first (student progression arrives with Phases 4 and 5) |
| **P2-S7** Settings, integrations, branding | [Spec 0050](specs/0050-settings-integrations-branding.md), **approved by the owner on 2026-12-24** (Q1 to Q24, T51, T52, ADR-043): three PRs (settings and the guardrails; integrations and messaging identity; branding, the letterhead and the checklist). **PR A built** (the Settings home and its forms, session limits, import retention, the storage limit in the console, the guardrail suite; acceptance 1 to 5). **PR B built** (payment connections, and the name, reply address and sender ID on messages, with their two pages; acceptance 6 to 10). **PR C built** (the colour and logo, the letterhead in versions, and the setup checklist, with their pages and Home's card; acceptance 11 to 14). One Settings home, with screens drawn from the registry; **a setting is added with the code that reads it** (Q2, [04 §21](04-business-rules.md)); payment connections for Paystack, Remita, Flutterwave and Credo, write-only and in test mode until Phase 3; the SMS sender ID request and the email's name and reply address; the institution's own colour, logo and versioned letterhead; the IT Admin guardrails; the setup checklist |
| **P2-S8** The console (spec 0025 E17, E21) | [Spec 0051](specs/0051-training-sandbox-and-import-monitor.md), **approved by the owner on 2027-01-01** (Q1 to Q24, T53 to T55, ADR-044): three PRs (the import monitor; the sandbox and its copy; practising in it, and the screens). A training sandbox per institution: its configuration in a tenant of its own, with made-up data and never a copy of real data; and the import monitor (progress and error counts, never rows). **PR A built** (the import monitor; acceptance 1 to 3; A1 to A9 approved 2027-01-01). **PR B built** (the sandbox and its copy; acceptance 4 to 10; B1 to B18 approved 2027-01-01); it isn't released without PR C. **The next release waits for it** (the owner's decision, 2027-01-01) |

- **Carried in:** ADR-028's `ORG_UNIT` and `PROGRAMME` scopes, checked against the loaded resource, with positive and negative tests.
- **Alongside it (owner's decision, 2026-11-26):** the review of the postgres image's 86 HIGH findings, carried from Phase 0. **Done 2027-01-01** ([09 §2.3.1](09-container-security.md)).
- **Pilot data:** a synthetic stand-in set (a fictional private university, with deliberate real-world messiness and an answer key) is held locally for building the importer; the exit still needs a real institution's anonymised files.

**Exit (spec 0040):** J2 E2E green; a pilot institution's real spreadsheets (anonymised) import its structure, programmes, courses and curricula without code changes; all three institution types provision from their profiles, a dual-mandate college holding NCE and degree programmes side by side; scopes tested both ways; a published curriculum can't be changed; the rollover's dry run changes nothing; integration secrets never come back.

## Phase 3 — Admissions & Bursary core (~9 wks)

- Finance: fee items, fee schedules (rule matching, instalments, approval), invoices, **ledger**, **Paystack + Remita adapters** (Flutterwave and Credo next; live mode opens with each adapter and needs two people, [spec 0050](specs/0050-settings-integrations-branding.md) Q10, Q14), webhooks, verify sweeps, receipts with QR, statements, waivers, reconciliation (daily + CSV upload), bursary reports
- Admissions: cycles, applicant portal, O'level/DE entry, uploads, form fee, JAMB imports, Post-UTME score import, aggregate & merit lists with quotas, CAPS export/re-import, offers + letters, acceptance fee, document verification, **enrolment → student + matric number**
- Document generation pipeline (Gotenberg) + `/verify/{code}`
- Email + SMS adapters, templates, notifications center (basic)
- **The console (spec 0025 E15, E16):** messaging delivery per institution (sent, delivered, failed; spend; sender-ID approval; the email domain's SPF and DKIM), and integration status per institution (payments, JAMB CAPS, result and identity checks where integrated: connected, last success, failures, webhook health)

**Exit:**
- J3 E2E green
- Payment webhook storm load test passes with zero double credits
- Reconciliation catches injected mismatches
- CSP/security review of payment pages done

## Phase 4 — Student records & Course registration (~7.5 wks)

- Student profiles, status changes, sensitive-data access controls, programme transfer (basic)
- **Legacy student + legacy results import** (critical for pilot go-live with returning students)
- **Staff and structure pages at a real institution's size:** done early, on 2026-12-17, after that day's release failed on them ([spec 0044](specs/0044-staff.md#pages-at-an-institutions-size-2026-12-17), [spec 0042](specs/0042-org-tree.md#archived-units-at-an-institutions-size-2026-12-17)). Offices asks the API for the window, the chosen unit and open units only, and says when there's more than it shows; Structure draws archived units folded. Then the route sweep moved to an institution of its own, made for each run and removed after it, so it no longer fills `demo-uni` toward the 5,000-unit cap; the E2E journeys still add about 150 units a week there (a follow-up)
- Course offerings from curricula, lecturer allocation, class lists
- Student course registration with all [04 §5](04-business-rules.md) rules, fee gate, adviser approval, add/drop, late registration, printable course form
- **From Phase 0 (ADR-028):** `COURSE_OFFERING` and `COHORT` scope enforcement, checked against the loaded resource, with positive and negative tests
- **From Phase 1 ([spec 0025](specs/0025-phase-1-control-plane.md) A13; [spec 0030](specs/0030-institution-billing.md) P2):** the continuous count of active students and the institution's running bill; usage counts (applicants, Live hours, SMS); end-of-semester invoices; reminders and the billing hold

**Exit:** J4 E2E green. The registration-opening load test passes. The pilot's legacy data imports with reconciliation reports (counts, CGPA re-computation match ≥ 99.9%, and every mismatch explained).

## Phase 4b — Teaching & Learning + Assessment (CA CBT) (~7 wks)

Spec first (spec 0004 for Teaching & Learning, spec 0005 for Assessment; spec 0003 is product entitlements) from [05 §18–19](05-modules-and-features.md).

- **Product plumbing (ADR-020):** `tenant_product` entitlements, `@Product()` route/job guard, `PRODUCTS=…` runtime roles (`api-learning`, `realtime`), per-role PgBouncer pools, per-product queues and rate limits
- Course spaces from registration events. Materials, announcements, assignments with submission, marking and release
- **Live lecture engagement** on the `realtime` role: rotating-code attendance check-in, polls, moderated Q&A, with HTTP-polling fallback
- **CA CBT:** question banks with versioning, test definitions, pre-generated seeded papers, server-authoritative timer, autosave and resume, exactly-once submission, integrity logging (no auto-penalties), auto- and manual marking, regrade on key correction
- **CA → results contract:** `assessment.ca_scores_released` event → score-sheet CA component (only while the sheet is editable)

**Exit:**
- CBT peak load test: **2,000 candidates start within 60 s, zero lost answers**, start p95 ≤ 2 s, errors < 0.1%
- **Cross-product isolation test:** Assessment saturated while Bursary p95 stays within SLO
- Crash/reconnect tests: no acknowledged answer lost. Submission is exactly-once under parallel submits
- Integrity: attempt logs are append-only and audited. Score changes after release only via the amendment path
- Live engagement: 500 concurrent participants with poll/Q&A round-trip p95 ≤ 1 s

## Phase 4c — UniVarse Live (media) (~5 wks, parallel with Phase 5)

Per ADR-022. It starts with a **cost and bandwidth spike** (1 week): SFU egress per participant at audio+slides vs video, TURN usage, recording storage. Then:
- Self-hosted LiveKit (SFU + TURN + egress) in the infra plan. Join tokens minted by the API for registered members only
- Lecturer publishes, students request to speak. Presence-based attendance. Polls/Q&A from Phase 4b inside the call
- Audio + slides default. **Video implemented and optional**: lecturer camera and screen share, student cameras allowed per course, simulcast layers, per-participant audio-only receive (low-data mode). Recordings → scanned course materials, plus an audio + slides rendition of video sessions
- Audit of joins, leaves, role changes and recordings. Egress cost per tenant

**Exit:** 300 participants per room on a constrained-bandwidth load test, with audio continuity ≥ 99%. The test is run in both modes: audio + slides, and lecturer video on with most students on audio-only receive. Recordings appear in the course space. Isolation: a Live spike leaves other products within SLO.

## Phase 5 — Examinations & Results (~8 wks)

- Venues, exam timetable with conflict detection, invigilators, eligibility, dockets
- Assessment schemes, score entry grid + CSV upload, **approval workflow with SoD**, broadsheets/mastersheets, statistics, Senate recording, publication, student result view, statement of result
- CA components **always** accept typed or CSV-uploaded scores, so institutions without CA CBT (not entitled, or not live yet) run paper CA as today. Where CBT is used, released CBT scores arrive through `assessment.ca_scores_released` (Phase 4b contract) into the same CA component
- **GPA/CGPA/standing engine** with golden fixtures from the pilot institution, amendments, probation/withdrawal recommendations
- Anomaly detection jobs on score changes

**Exit:**
- J5–J7 E2E green
- Result-release load test (10k VUs) passes
- **Pilot UAT: one past semester replayed with a 100% match to the official broadsheet** ([12 §9](12-testing-strategy.md))
- Runbooks for incident response, payments and publication written
- DPIA v1 signed, DPA with the pilot signed

### 🚩 Milestone: Pilot go-live
Private university, returning students first (fees → registration → results for one semester). Hypercare for 4 weeks: daily check-ins, extra monitoring, a deploy freeze around deadlines.

## Phase 6 — Clearance, Graduation, Transcripts, NYSC (~6 wks)

- Clearance templates/cases with auto-checks, officer queues
- Degree audit, graduation lists with approvals and class of degree, `GRADUATED` status
- Transcript requests (payment, processing, generation, dispatch tracking), certificates data, public verification hardening (rate limits, anti-enumeration)
- **The console (spec 0025 E23):** the verification monitor (verifications per institution, and suspicious patterns)
- NYSC list export

**Exit:** J8 E2E green. The pilot registry issues 20 transcripts matching historical ones.

## Phase 7 — Hostel, Communications, Helpdesk, Reporting (~6 wks)

- Hostel setup, allocation rounds, applications, holds/expiry, check-in/out, damages → clearance
- **From Phase 0 (ADR-028):** `HOSTEL` scope enforcement, checked against the loaded resource, with positive and negative tests
- Announcements with targeting, preferences, SMS cost tracking and caps
- Tenant helpdesk + escalation to platform support
- Dashboards per role, standard reports, NUC-style returns export, read replica for reporting

**Exit:** J9 E2E green. Dashboards are scoped correctly (tested). The reporting load doesn't affect OLTP p95.

## Phase 8 — Hardening & General Availability (~5 wks)

- **External penetration test**, with remediation and retest
- Full DAST, threat-model refresh, kube-bench/Docker Bench, Kyverno in Enforce
- Kubernetes production topology with HPA/KEDA, multi-AZ, PDBs, pre-scaling automation
- DR drill (full + single tenant) meeting RPO/RTO. Status page. On-call tooling
- WebAuthn/passkeys, PWA shell, accessibility audit (WCAG 2.2 AA)
- **From Phase 1 ([spec 0025](specs/0025-phase-1-control-plane.md) A10):** custom domains (TXT verification → on-demand TLS), once there's public DNS
- Compliance pack complete ([16 §9](16-compliance-ndpa.md)), NDPC registration `[VERIFY]`
- Tenant onboarding playbook, pricing, SLA document, customer documentation site

**GA exit criteria:**
- All SLOs met for 30 days on the pilot
- Cross-product isolation load test passes (ADR-020)
- 0 open critical/high security findings
- DR drill passed within targets
- A second tenant onboarded in ≤ 10 working days using only the console and imports

## Deferred by product decision ([01 §5.5](01-product-brief.md))

| Item | Prerequisite |
|---|---|
| **CBT for examinations** (and Post-UTME) | CA CBT proven in production for at least a full session. Exam-grade lockdown and venue workflow, legal review |
| **Native mobile apps** for students and lecturers | Stable public API. Token-based auth for native clients (new ADR, superseding the ADR-005 note) |
| **Practicals:** online and blended lab practicals, simulations, vendor and 3D labs | Taken off the roadmap by the owner on 2026-11-11: a future consideration, not planned ([spec 0029](specs/0029-practicals.md) keeps the research). If it returns: a new decision on scope and phase, the regulators' view on how online practicals count, and the content licences re-checked |
| **Inter-institution access ("campus embassies")** | Federation module per ADR-021: bilateral agreements, guest projections, signed result exchange, inter-institution DPAs |

## Post-GA backlog (prioritise with customers)

Postgraduate school · polytechnic (ND/HND) & college of education (NCE) structures · external LMS interoperability (LTI) · student email provisioning · offline-first PWA · digital signatures (PAdES) on transcripts · alumni portal · parent/guardian access · library integration · outbound webhooks/public API · ISO 27001 readiness · Hausa/Yoruba/Igbo UI.

---

## Working rhythm inside a phase

1. **Plan:** for each module, read [05](05-modules-and-features.md) → confirm rules in [04](04-business-rules.md) → add entities to [03](03-domain-model.md) if needed → threat-model delta ([08 §2](08-security.md)).
2. **Slice:** pick the thinnest end-to-end slice (e.g. "HOD approves one score sheet") → contract → migration → domain → use case → API → UI → tests.
3. **Harden:** edge cases, authorization matrix, load checks, docs, runbook.
4. **Demo** on the local production-like stack with seed data ([ADR-030](19-decision-log.md)). Collect feedback from the pilot contact.
5. **Close the phase** only when its exit criteria are demonstrably met (a link to evidence goes in the phase issue).
