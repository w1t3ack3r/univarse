# 08 — Application Security

**Target baseline:** OWASP ASVS 5.0 **Level 2** for the whole application, and **Level 3** controls for authentication, result integrity and payments. Container and infrastructure hardening is in [09](09-container-security.md). Privacy and regulation are in [16](16-compliance-ndpa.md).

---

## 1. Assets and what "bad" looks like

| Asset | Worst outcome |
|-------|---------------|
| Results (scores, grades, CGPA) | Silent grade tampering, leaked results before approval |
| Money flows | Fake payments credited, double crediting, refunds to attackers |
| Identity & roles | Account takeover of HOD/Registrar/Bursar, privilege escalation |
| Tenant isolation | Institution A reads Institution B's students |
| Personal data | Mass leak of student biodata / NIN (an NDPA breach) |
| Issued documents | Forged transcripts or receipts that pass verification |
| Availability | Portal down on result day or registration deadline |
| Platform control | Compromise of the console → all tenants |
| Platform staff credentials and sessions | Someone else acting as UniVarse staff: provisioning, suspending or exporting tenants, changing entitlements ([spec 0026](specs/0026-phase-1-start-threat-model-and-storybook.md) T23, T27) |
| Two-person approvals | One person alone purging a tenant, destroying its keys or raising a staff member to OWNER (T24) |
| The backup private key ([spec 0020](specs/0020-local-backups-and-shred-ledger.md) D5) | Every backup set readable by whoever holds it. It exists only offline with the owner, encrypted with a passphrase (scrypt), never in `~/.univarse/stack`, the repository, a ledger destination or the backup destination (`keygen` refuses them); losing it makes every set unreadable, so the owner keeps two copies. A restore (B2b) reads it from the path the owner gives, with the passphrase from `UNIVARSE_BACKUP_KEY_PASSPHRASE` (never an argument), and holds it in memory only. What it unseals goes from the sealed files, through memory, into the restore's own Docker volumes, never in clear onto the host's disk; the restore's rendered secrets live in a temporary owner-only directory, removed afterwards |
| Key destructions (the shred ledger, [spec 0020](specs/0020-local-backups-and-shred-ledger.md)) | A destroyed tenant's data readable again after a restore, with nobody noticing. The ledger's hash chain makes an edited, deleted or reordered entry visible, not impossible; on one machine, only an external destination survives the loss of the disk. A restore rehearsal (B2b) runs recovery on a scratch copy of every destination, through a file system that refuses any write it can't map to the copy, and checks the real ledger's heads unchanged afterwards |

## 2. Threat model (STRIDE, top threats)

| # | Threat | Vector | Primary controls |
|---|--------|--------|------------------|
| T1 | **Cross-tenant data access** | Missing tenant filter, IDOR with another tenant's UUID, job without tenant context | RLS forced on every table, Host-derived tenant, session bound to tenant, CI RLS checker, isolation test suite |
| T2 | **Insider grade tampering** | Lecturer/officer edits after approval, DB edits | State-machine locks, immutable `course_result`, append-only grants, amendment workflow, hash-chained audit, SoD, anomaly alerts |
| T3 | **Account takeover** | Credential stuffing, default passwords, phishing, SIM swap | Argon2id, breached-password check, rate limits/lockout, OTP activation (no default passwords), mandatory TOTP/WebAuthn for privileged roles (not SMS), new-device alerts, session revocation |
| T4 | **Privilege escalation** | Self-granting roles, mass assignment, scope bypass | Role grants need a separate permission + step-up + audit. Strict zod schemas. Scope checks against the resource |
| T5 | **Payment fraud** | Spoofed webhook, manipulated redirect, replay, amount tampering | Signature verification, server-side verify call, amount/currency/reference match, unique gateway reference, idempotency, reconciliation |
| T6 | **Document forgery** | Fake transcripts/receipts | Random verification codes, `/verify` shows the canonical data, SHA-256 stored, revocation |
| T7 | **Injection** | SQL, template, command, CSV/formula injection | Prisma parameterisation. `$queryRaw` only with tagged templates. No shell exec with user input. CSV export escapes `= + - @` |
| T8 | **XSS** | Announcements rich text, names in PDFs | React escaping, server-side sanitisation (DOMPurify/sanitize-html allowlist), strict CSP with nonces, no `dangerouslySetInnerHTML` without a sanitizer wrapper |
| T9 | **Malicious uploads** | Malware, polyglots, huge files, SVG script | Presigned size limits, magic-byte type check, ClamAV, no SVG from users, images re-encoded, files served as attachments from a separate origin |
| T10 | **SSRF** | URL fields (webhooks, logo URL) | No server fetch of user-supplied URLs except via an allowlisted egress proxy. Block private ranges |
| T11 | **DoS on peak days** | Traffic spikes, bots | CDN/WAF, rate limits, caching, autoscaling, waiting room, load-test gates |
| T12 | **Console compromise** | Phished super admin | Separate host, IP allowlist, WebAuthn/TOTP mandatory, short sessions, two-person rule for destructive ops, platform audit. The console's threats in detail: T23–T30 |
| T13 | **Supply-chain attack** | Malicious npm package, poisoned image | Lockfile, pnpm `minimumReleaseAge`, build-script allowlist, SCA scanning, pinned image digests, signed images ([09](09-container-security.md)) |
| T14 | **Secrets exposure** | Committed `.env`, logs, error pages | Secret manager, gitleaks pre-commit + CI, log redaction, generic errors |
| T15 | **Result leak before publication** | API returning unpublished results | Students can only read `course_result` (published). Score entries aren't exposed on student endpoints |
| T16 | **CA test question leakage** | Questions or answer keys fetched before the window, shared between candidates, or scraped | Papers are served only inside the window and only to the eligible candidate. The answer key is never sent to the client. Shuffled per-candidate papers from banks. Item exposure stats help retire leaked items |
| T17 | **Test impersonation / collusion** | Someone else sits the test; one person drives several attempts; answers shared live | One active session per attempt (takeover logged, needs lecturer unlock). Optional start photo check. Integrity events (device/IP change, focus loss, paste, timing anomalies) logged append-only for **human** review, with no automatic penalties |
| T18 | **Timer or score manipulation** | Client clock tampering, replaying answers after time-out, editing scores after release | Server-authoritative timer and deadlines. Answers after the deadline are rejected. Idempotent answer writes. Released CA scores change only via the amendment path. Every change is audited (spec 0002) |
| T19 | **One product degrading another** | CA-test or live-lecture spike exhausting shared DB connections or CPU; a noisy tenant | Runtime roles, per-role pools, per-product queues and rate limits, circuit breakers (ADR-020). The cross-product isolation load test is a GA gate |
| T20 | **Live-session abuse** | Attendance code shared off-site; spam or abusive Q&A; poll stuffing | Attendance codes rotate every ≤ 30 s and are bound to the live session. One response per student per poll. Moderated Q&A with per-user rate limits. Every attendance and moderation action is logged |
| T22 | **Stale tenant status, hosts or entitlements** | A suspended tenant, a removed domain or a revoked product still served by another instance, because a write bypassed the in-code invalidation (a migration, `psql`, a stored function) | Database triggers capture every committed change to the cached platform tables in the same transaction; the worker's relay publishes it at least once; every cache is bounded by the shared 60 s maximum TTL ([07 §6.1](07-data-and-database.md), spec 0016). **Limits, stated:** the owner role (`univarse_migrator`) or a superuser can disable the triggers, which `pnpm rls:check` detects on its next run but doesn't prevent; and expiring an unpublished event assumes the database host's clock is NTP-disciplined and slewed (no large forward steps), which is assumed, not enforced |
| T21 | **Over-powerful tenant admin** | A compromised or malicious IT Admin disabling controls | IT Admin guardrails ([01 §5.4](01-product-brief.md)): can't read secrets, alter audit, weaken platform security baselines, or reach other tenants. Privileged + step-up + audited |
| T23 | **Console session theft or forged requests** | A stolen cookie; a request forged from a tenant origin or another site; a session left open | Separate host and `__Host-uv_console_sid` cookie, **`SameSite=Strict`** (the tenant apps keep `Lax`: students arrive from emails and payment redirects); 15 min idle and 8 h absolute; at most 3 sessions; rotated at login and step-up; the allowlist at the edge and in the app; step-up for every write that matters. Built in Phase 1 S1, and S2 ([spec 0028](specs/0028-console-identity.md)): the session half, tested and mutation-checked |
| T24 | **Two-person approval bypassed** | Approving one's own request; approving a payload, then executing a different one; replaying an approval; two accounts held by one person | The approver is a different staff member, with step-up; the approval binds the payload's hash, is single-use and expires; no solo bypass (spec 0025 A7); the monthly access review shows who holds which account. Built in S6 PR A ([spec 0037](specs/0037-approvals-suspension-notices.md)): the rules in `packages/domain`, held again by the database (not-own and not-subject checks, a forward-only trigger); the requester's own right is checked again at approval; making an OWNER is its first kind |
| T25 | **Provisioning abused or mis-aimed** | A reserved or look-alike slug (`console`, `api`, `www`, a real institution's name); a step that seeds tenant A while provisioning B; a flood of jobs; a half-provisioned tenant served | A reserved-slug list and a confusables check; the tenant id comes from the job's registry row, never from the request; the job isolation tests (spec 0014's pattern); a per-staff rate limit; nothing served before ONBOARDING, nothing ACTIVE before the go-live checklist passes. S5 |
| T26 | **A platform insider** | A staff member reading tenant personal data, exporting a tenant, or changing entitlements or plans without cause | `univarse_console` has no grant on any tenant database; exports and purges need two people; every action audited in the same transaction; no impersonation; the monthly access review; break-glass, if built, read-only, time-boxed and visible to the tenant. S2, S3, S6, S7 Changing an institution: `platform.tenant.edit` and `platform.tenant.entitlements` with step-up, a required reason for a product, and the audit log ([spec 0033](specs/0033-tenant-registry.md)). |
| T27 | **The platform's first account taken over** | A sign-up page, a seeded OWNER with a known password, or an activation link sent somewhere else | The first OWNER only through the CLI job the owner runs; no sign-up route at all (a test asserts it); activation by a one-time code with an expiry; every later account invited by an OWNER, with step-up. **Built in S2** ([spec 0028](specs/0028-console-identity.md) Q5): `pnpm console:owner` in development, `pnpm stack:console owner` on the stack (PR C), each refusing once an OWNER exists |
| T28 | **The console takes the tenants down with it, or the other way round** | A console bug or overload exhausting shared resources; a tenant traffic spike starving the console during an incident | Its own process and container, its own connection pool and role, its own rate limits; a console outage stops provisioning but no tenant request. S1 |
| T29 | **Tenant data leaked through a console-requested job** | The worker runs jobs the console asks for (seed, export, purge) with tenant credentials; a forged or edited payload names another tenant, or an export link leaks | Jobs carry only registry ids, re-read and checked by the worker; payloads validated by zod; exports encrypted, with a short-lived, single-tenant link, audited; the cross-tenant job tests. S5, S7 |
| T31 | **Account takeover through the contact address** | A stolen session or a rogue administrator moves an account's email, then resets the password | Step-up and proof of the new address; the old address told, with a 72-hour undo; other sessions ended; an administrator can't complete a change without the person's password; audited; `identity.email_change.undone` at level `act` ([spec 0032](specs/0032-contact-details.md)) |
| T32 | **A hostile logo** | A staff account or a bad upload stores a file that runs as script on every institution's public page | PNG and WebP only, checked from the file's own bytes; SVG refused; size and dimension limits; served with `nosniff` and a fixed type, never the stored name; step-up and audit on every change ([spec 0033](specs/0033-tenant-registry.md)) |
| T33 | **Provisioning crosses tenants or invites the wrong person** | A bug, a replayed job or a hostile console member makes a step write into another tenant, or sends an institution's administrator invite to an address they control | Every step runs through `ShardRegistry.tx` for the job's own tenant, read from the job row (the queue carries only the job's id); a host held by another institution stops the job; the invite is sealed for the worker only (`univarse-provisioning`: on the stack the console's token encrypts, the worker's decrypts) and wiped by the invite step; creating needs step-up and is audited; the administrator's activation needs their own code and authenticator; the cross-tenant digest test ([spec 0034](specs/0034-provisioning.md)) |
| T34 | **A notice or incident used against the institutions** | A hostile or careless staff member, or a stolen session, publishes script, a phishing link or another institution's details into every institution's pages; a banner meant for one institution shows at another | Plain text only: stored as written, shown only as text nodes (a link is text), with length limits, control characters and bidirectional overrides refused, and a one-line title (it becomes an email subject); publishing needs step-up, `If-Match` and is audited; the audience is fixed on the platform when published (a delivery row per institution) and the tenant API reads only its own host's deliveries; a withdrawal takes effect at once through the tenant cache's invalidation. Built in S6 PR C ([spec 0037](specs/0037-approvals-suspension-notices.md)), with a cross-tenant test and a test that publishes `<script>` and an `onerror` image and finds them as text. Incidents (PR D) follow the same rules, and an incident's internal notes, follow-up and personal-data flag can't be read by the tenant API's role at all |
| T35 | **An export leaks** | A forwarded link, a passphrase stored beside the archive, an export of the wrong institution, a platform member taking one | No link outside the institution's own workspace: the download is a step-up-gated route of the tenant API, streamed and audited; the passphrase (150 bits) is shown once and sealed under the institution's key only while the archive is built, then wiped; IT Admins of the whole institution only, checked by the guard and again by the use case; the build reads only the institution the worker's own pass mirrored from the registry (the queue carries an id), under that institution's RLS; a catalogue every tenant column must be in keeps secrets out (a test fails on an unclassified column); AES-256 ZIP (ADR-037); the platform sees state and counts only; deleted after 7 days and never in a backup (its own bucket). Built in S7 PR B ([spec 0038](specs/0038-offboarding-and-purge.md)) |
| T37 | **A shard row points the app at the wrong database** | A tampered or mistaken `shard` row (another institution's database, the platform's, a database outside UniVarse) | A pool's URL only from its own variable; a dedicated database only by a name matching `univarse_t_[a-z0-9]{12}`, on a server whose template comes from the env, with the name as the template's whole path; `univarse_app` has `CONNECT` on tenant databases only; RLS forced in every database. Built in S8 PR A (`packages/db/src/shard-url.ts`, [spec 0039](specs/0039-shards-and-migrations.md)). **Placement** (PR C): an institution goes only onto an `ACTIVE` shard with room, and only one ever onto a dedicated database, its tier the shard's kind (the `tenant_place` trigger, for the runtime roles). A ready database is claimed only by the console's create request, through a definer function: one statement with `SKIP LOCKED`, so two requests never share one. The purge reaches the institution's own shard by the same rule (`shardUrl`, the migrator's template), and refuses one with no URL before deleting anything |
| T38 | **A half-migrated database serves new code** | One shard's migration fails during a deploy; Prisma leaves what ran before the failing statement | The shard goes `MAINTENANCE` and its institutions answer 503 until a run succeeds; the worker leaves them out; the run and its fixed code are recorded and shown; the retry follows the runbook (10 §4). Built in S8 PR A |
| T39 | **The platform's runtime roles gain the power to create databases** | A worker compromised, or a convenience grant | Only the owner's host job (`pnpm stack:shards`, the migrate image's `shards` job), as the superuser, creates or drops a database, and only a dedicated database's name; the API's and worker's role writes no shard, server or run, and reads of a server only its id and its templates' prefix (a test reads the grants). PgBouncer's fallback for dedicated databases reaches only databases a role was granted: `postgres` and `template1` are closed to PUBLIC. S8 PRs A and B. **PR C:** the console's role writes no shard either; it may only execute `claim_ready_shard()`. A test reads every runtime role (`univarse_app`, `univarse_app_platform`, `univarse_console`, `univarse_relay_platform`): no `CREATEDB`, `CREATEROLE`, superuser, replication or `BYPASSRLS`; no write on `shard` or `db_server`; and, for the worker's role on `shard_health`, only its check's columns. **PR D:** the Shards page (`platform.shard.read`, OWNER and SUPER_ADMIN) only reads; it names every column it reads, the console's role can't read either table's `secret_ref`, and a test checks its response holds no connection string or variable name |
| T40 | **A published curriculum is changed after students are bound to it** | A privileged user, or a bug, edits an approved version; graduation checks then judge a cohort against rules it never had | Published versions immutable in the database (a trigger, as for results); changes only through a new draft and the approval chain; every stage audited with its approver; step-up to approve. **Built in part** ([spec 0048](specs/0048-curricula.md) PR A): triggers refuse any change to a published version, and to the contents of one in review, approved or published, for every role; the app's role updates only a version's terms and state and an entry's published course; only the tables' owner (the purge) deletes a published version. The chain and step-up come with PR B |
| T41 | **Authority widens through the structure** | A unit moved under another faculty silently gives its Dean authority; an appointment outlives its term; an office holder approves their own submission | Moves and appointments need the structure permission and step-up, audited with their effective dates; scope checked against the loaded resource at request time; appointments end on their date; no approving one's own submission. Planned, Phase 2 |
| T46 | **Authority outlives its reason, or reaches past its scope** | A separated or suspended person keeps a role; an acting HOD keeps theirs after the holder returns; a Lecturer granted at the institution; an email changed on a dormant account to take it over | [spec 0044](specs/0044-staff.md) PR A: the status table ends sessions and authority in the change's transaction, with account holds; grant periods follow appointments and covers by one function; each role's scopes held three times (use case, trigger, policy), legacy out-of-scope grants revoked by the migration; an email change on an unactivated account bearing authority needs a second person; activated holders are emailed about their authority (Q28); a back-dated separation lists the person's actions in between for review, never undoing them |
| T42 | **A bulk import becomes the attack** | A malicious file, mass account creation, formula injection in a spreadsheet re-opened by staff, personal data in error reports | Uploads through the scanner and type checks; preview before commit; row limits per import; staff imported `PENDING_ACTIVATION` and invited (no passwords); errors as codes and row numbers, no values in logs; written spreadsheets neutralise formulas; the console sees counts only. **Built in P2-S2** ([spec 0043](specs/0043-import-framework.md)) for the engine and the org units. **The staff importer built in P2-S3** ([spec 0044](specs/0044-staff.md) PR B, T46): accounts `PENDING_ACTIVATION` with nothing emailed; offices only where the committer may appoint; each batch re-checks the committer's account and grants as they are then, and stops for good when either is gone; a person taken meanwhile stops the import; no name, email or phone in any log or trace (tested) |
| T47 | **A programme appears approved when it isn't** | A default read as accreditation; an expired accreditation still shown as current; a record quietly edited; a college's degree switched on before its approvals | **Built in P2-S4 PR A** ([spec 0047](specs/0047-programmes-and-courses.md) Q3, Q14): no default says accredited; the standing is worked out for the day from dated records, never stored; a record is never edited, only voided once with a reason (a trigger); step-up and audit on each; turning on a qualification needs a reason. Listing active programmes with nothing current comes with the screens (PR D) |
| T48 | **A curriculum approved by the wrong people** ([spec 0048](specs/0048-curricula.md)) | A submitter deciding their own; one person deciding two stages; the chain changed during a review; a vacant office bypassed; an edit after a stage approved | The submitter and one-stage-per-person rules in the use case and in a database trigger, which also refuses any stage but the waiting one; the chain kept with the submission; no override for a vacant stage; contents frozen in review, and resubmission restarts the chain; step-up and audit on every decision. A decision's documents (PR D2a) are scanned before they can be attached, held so their uploader can't delete them, and linked append-only |
| T49 | **An import that makes a curriculum look approved** (spec 0048) | A spreadsheet saying "Approved", a status column read as a decision, a hidden legacy sheet read as current | The importer only makes drafts, never reads an approval; hidden sheets are marked and never chosen by default; spec 0043's controls. **Built** (PR C): the commit writes only a `DRAFT`, through the version's own write helpers, and the draft still goes through the chain |
| T43 | **Integration secrets leak** | A gateway key shown back, logged, exported or read by an IT Admin | Write-only: envelope-encrypted under the institution's key, never returned or logged, no part of one shown, not even its last characters; setting one needs step-up and is audited; test keys only until a provider's adapter ships; the IT Admin guardrails' tests. Planned, P2-S7 ([spec 0050](specs/0050-settings-integrations-branding.md) Q10, Q11) |
| T44 | **A calendar window is reopened or bent** | A client clock, an override that silently reopens registration or score entry, a back-dated change | Server time only: a window's state is computed from the server's clock and the API takes no client time; a window or override that has opened changes only with step-up and a reason, keeps its old and new times (append-only, by the database), and is closed, never deleted; overrides are scoped, audited and shown with what decided which window applies ([spec 0049](specs/0049-calendar-and-rollover.md) PR A) |
| T50 | **The rollover leaves the institution between sessions, or runs twice** (spec 0049) | A run stopped half-way; two Registrars confirming at once; a retried request repeating an operation; activation of a session nobody reviewed | One open run per institution (a partial unique index), idempotency keys and a kept dry-run report with its digest, which confirming checks against a fresh plan; each operation its own transaction under the worker's lease, recorded and never repeated (the database refuses changing an operation done, or moving a run backwards); activation one transaction under the database's one-active rules, after its own stepped-up confirmation of what activating does then; the run runs with its confirmer's grants as they are now. Built, spec 0049 PR B |
| T51 | **Fees redirected** ([spec 0050](specs/0050-settings-integrations-branding.md)) | A stolen or dishonest administrator session swaps the institution's gateway keys for their own | No live key is accepted until its provider's adapter ships; a change needs `settings.integration.manage` and step-up, and emails every administrator; anything live needs a second person (Phase 3). Planned, P2-S7 and Phase 3 |
| T52 | **A forged payment notice** (spec 0050) | A provider's webhook carries a fixed value instead of a signature over the message (Flutterwave, Credo): copied once, it's sent again with an invented amount | Such a webhook never credits; it only prompts a call to the provider's verify endpoint, whose answer decides (ADR-043). Planned, Phase 3 |
| T45 | **An identifier loses its meaning** | A unit's code changed after matric numbers were issued with it; an equivalence inferred from a similar course name | Codes locked once used, with history; issued identifiers store their snapshot; equivalences only by explicit, approved decision, by two people, held by the database as well (**built in P2-S4**, [spec 0047](specs/0047-programmes-and-courses.md) Q15, Q20: a course's code belongs to one course for ever, and is locked once an approved equivalence names it). Snapshots on issued identifiers: planned, with the identifiers |
| T36 | **The wrong institution is purged, or too soon** | A slip of the slug, a purge of a live institution, one person alone, a forged or reused authorisation | `ARCHIVED` only, never a drill tenant (the console's request, the approval's executor and the host's job each check); two people through the approval engine, whose hash names the institution by id and slug; the host's job finds the executed approval for exactly that institution, within its 7 days, and uses it once (a unique index); solo only when, checked live, nobody else could approve, and recorded as such on the ledger, the purge record, the audit chain and the certificate; once begun, the institution can't be reopened; the keys go first. Built in S7 PR C ([spec 0038](specs/0038-offboarding-and-purge.md)). **Too soon by the test clock** (PR D): `pnpm stack:clock` archives early only an institution whose offboarding started from ONBOARDING (it never went live), with the slug typed twice, as the worker's own roles (no new write), audited as a test-clock archive; the purge after it still needs its two people |
| T30 | **A malicious development dependency** | Storybook and its addons are large dependency trees, run in CI and on the owner's machine | Dev dependencies of `packages/ui` only; the release fails if an image's SBOM holds a Storybook package; the 3-day release age; the build-script allowlist unchanged; the five scanners, `pnpm audit` and the license check on the new tree. S0 |

Revisit the threat model at the start of every roadmap phase. New modules add rows.

## 3. Authentication

### 3.1 Passwords
- **Argon2id** (`m=19456 KiB, t=2, p=1` minimum, tuned so hashing takes ~100–250 ms on prod hardware). Parameters are stored in the hash for future upgrades, with rehash on login when parameters change.
- Policy (NIST SP 800-63B): minimum **8** characters for students/applicants and **12** for staff, maximum 128, all characters allowed, **no composition rules, no forced rotation**. Reject passwords found in breach corpuses (HIBP k-anonymity API or an offline top-1M list) and context words (institution name, own name, matric number).
- **No default passwords, ever.** Imported users are `PENDING_ACTIVATION` and activate via an OTP sent to their email/phone on record.

### 3.2 MFA
- **Required** for any user holding a permission tagged `privileged` (approvals, finance, role management, settings, exports of personal data) and for all platform staff.
- Factors: TOTP (RFC 6238, secret encrypted), WebAuthn/passkeys `[PHASE 8]`, and 10 single-use recovery codes (hashed).
- **Platform staff** ([spec 0028](specs/0028-console-identity.md)): TOTP before anything else, from the first sign-in; the secret under the console's own Vault Transit key, never the tenant KEK. Passkeys are a gate before the console is hosted anywhere public (Q17).
- SMS OTP is allowed for **activation and password reset of students/applicants only**, never as an MFA factor for privileged users (SIM-swap risk).

### 3.3 Sessions
- 256-bit random session ID. The cookie `__Host-uv_sid` is `Secure; HttpOnly; SameSite=Lax; Path=/`. The server stores only `SHA-256(id)`. Sessions are looked up under the requesting tenant's RLS context, so another tenant's token is simply not found (the membership check). One-time codes are low-entropy, so they are hashed with HMAC-SHA256 using a server-side pepper and limited to 5 attempts.
- Lifetimes `[CONFIG]` within bounds:

| User type | Idle timeout | Absolute |
|-----------|--------------|----------|
| Student / applicant | 60 min | 12 h |
| Staff | 30 min | 10 h |
| Privileged staff | 15 min | 8 h |
| Platform console | 15 min | 8 h |

- Rotate the session ID on login, privilege change and step-up. On password change / MFA change / role revocation, **revoke all other sessions**.
- Max concurrent sessions per user: 5 (oldest evicted). Staff get a new-device login email.
- **Step-up:** actions tagged `@RequireStepUp()` need `session.mfaAt` (or password re-entry for non-MFA users) within 5 min. Examples: approve/publish results, amend results, grant roles, approve waivers/refunds, change payment gateway keys, bulk export personal data, change grading settings.

### 3.4 Brute force & enumeration
- Rate limits ([06 §7](06-api-guidelines.md)). After 5 failures per account: progressive delay. After 10 in 15 min: temporary lock (15 min) plus a notification to the user.
- Identical responses and similar timing for unknown user vs wrong password. Reset/activation responses always say "If an account exists, we've sent a code."
- CAPTCHA (Cloudflare Turnstile) on public forms (applicant signup, password reset) after suspicious volume.

### 3.5 CSRF
- SameSite=Lax cookies, plus the API **rejects state-changing requests** (`POST/PUT/PATCH/DELETE`) unless `Sec-Fetch-Site` is `same-origin`, or (for browsers without Fetch Metadata) `Origin` matches the tenant host. Webhooks are on a separate cookie-less host.

## 4. Authorization

- **Deny by default.** Every route declares a permission. A route with no declaration fails a startup self-check.
- **Permission catalog** in `packages/contracts/permissions.ts`: `<module>.<resource>.<action>`, each tagged with `privileged`, `requiresStepUp` and `sensitiveData` flags.
- **Scopes:** a permission is effective only for resources inside the assignment's scope. The org scope uses the `OrgUnit.path` containment check. Course-offering scope comes from `CourseOfferingStaff`. Cohort scope (level adviser) uses `(programmeId, cohortSessionId)`.
- **Evaluation ([spec 0018](specs/0018-policy-service.md)):** one pure function, `evaluate(actor, permission, resourceContext, now)` (`apps/api/src/modules/identity/policy.ts`), behind the injectable `PolicyService`, decides every permission. It returns `allow`, or a refusal naming its reason: `forbidden` (not held in the context), `mfa_required` (privileged, no MFA), `step_up_required` (flagged, no fresh step-up), in that order. A matrix tests every permission × scope type × MFA × step-up. Each resource scope adds its own context, with its containment check, with its first consuming module (ADR-028). **`ORG_UNIT` is built ([spec 0042](specs/0042-org-tree.md) Q13):** the context is the loaded unit's id and path, and a grant scoped to a unit covers that unit and every unit under it (its id is on the path), so a grant on a faculty covers its departments and never a sibling. A scoped route (`@RequireScopedPermission`) admits a caller holding the permission somewhere (otherwise 403); the use case then decides on the loaded unit (`enforceOn`), and out of scope answers 404 like an unknown unit. A list returns only the units in scope. A move needs the permission on the unit and on its new parent. **`PROGRAMME` is built ([spec 0047](specs/0047-programmes-and-courses.md) Q22):** the context is the loaded programme's id and its owner's path. It's covered by an institution grant, a unit grant on the owner or any unit above it, or a programme grant on that programme. A programme grant covers nothing else: no unit, no staff member, no other programme, and its id is never read as a unit's in a list. A participating unit's grant covers nothing. `COHORT`, `COURSE_OFFERING` and `HOSTEL` don't type-check until theirs. A grant counts for the institution only when its scope is `INSTITUTION` and it names no resource; anything else is inert, and the database's `role_assignment` CHECK refuses the mismatch. `holds()` (the scope rule alone) only says what to show, such as a setting's `canManage`.
- **Role scopes ([spec 0044](specs/0044-staff.md) Q14, Q22):** each role lists the scopes it may be granted at (`role.grantable_at`). The use case refuses a grant outside them, the database's trigger refuses the row, and the policy's grant query counts nothing outside them, however it was written. A staff member in several units is in scope for a grant covering any of them. The staff permissions (Q18, Q19): `staff.profile.view`; `staff.profile.manage` (privileged); `staff.appointment.manage`, `staff.catalogue.manage` and `governance.body.manage` (privileged, step-up). The Registrar and the IT Admin hold all five; Deans, HODs and Management view. **A grant on a unit is not institution-wide:** `/auth/me`'s `permissions` stay institution grants only (spec 0018 PS1); its `unitPermissions` list what's held on some unit, and the workspace shows a page whose routes are scoped (Documents, Structure, Imports) for either, nothing more. Its `programmePermissions` ([spec 0047](specs/0047-programmes-and-courses.md) PR D1) list what's held through a `PROGRAMME` grant, so a coordinator's navigation shows Programmes; the routes still decide each programme. Everyone's own documents (spec 0010 D2, every role's) are gated on the permission held at any scope, and decided by the file's owner, so a Lecturer granted on their department keeps them.
- **The org tree's permissions ([spec 0042](specs/0042-org-tree.md) Q12):** `org.unit.view`; `org.unit.manage` (privileged: create, edit, deactivate, reactivate from inactive); `org.unit.restructure` (privileged, step-up: move, retype, archive, reactivate from archived, change a locked code), split because it moves authority (T41); `org.unit_type.manage` (privileged, step-up, the institution's scope only). The Registrar and the IT Admin hold all four; Management (read-only) reads the structure and its history.
- **The catalogue's permissions ([spec 0047](specs/0047-programmes-and-courses.md) Q23 to Q25):** `catalogue.programme.view` and `catalogue.course.view`, which held anywhere show every programme and course (what an institution teaches is in its prospectus); `catalogue.programme.manage` and `catalogue.course.manage` (privileged; step-up to change a programme's owner, status or locked code); `catalogue.accreditation.view`, and `catalogue.accreditation.manage` (privileged, step-up); `catalogue.equivalence.propose`, and `catalogue.equivalence.approve` (privileged, step-up); `catalogue.settings.manage` (privileged, step-up, the institution's scope only). The Registrar holds all nine; the IT Admin all but approving an equivalence, an academic decision; Deans and HODs both views, accreditation and proposing, in their unit; Management both views and accreditation; Lecturers both views; a Programme Coordinator both views, and accreditation on their programme. A new owner needs the permission on both units (T41). An equivalence is proposed where the permission covers the owner of at least one of its courses, and decided only by another person.
- **The curriculum's permissions ([spec 0048](specs/0048-curricula.md) Q21, B14):** `curriculum.version.view` held anywhere reads every published curriculum; drafts and reviews only in scope or to a stage's holders (Q22). `curriculum.version.decide`, `publish`, `regulator.record` and `chain.manage` are privileged, so **the HOD, Dean and Registrar roles require an authenticator factor;** deciding, publishing and changing the chain need step-up. Deciding needs both the permission and the stage's office or body, checked on the loaded version (Q17), and the database refuses a decision by the submitter or a second stage by one person (T48). **A decision's documents** are read only by the version's detailed readers (its preparers, the Registry, the waiting stage's holder and that submission's deciders, spec 0048 D2a.4); anyone else gets 404, as for a file that isn't theirs.
- **No permission cache:** grants are loaded in each request's session lookup, in its transaction, so a revoked role stops working on the very next request (tested). A static guard keeps every read of an actor's grants inside the policy module.
- **Separation of duties (enforced in use cases):**
  - Score sheet submitter ≠ approver at the next stage.
  - Waiver/refund/manual-payment requester ≠ approver.
  - A user can't grant roles to themselves or grant permissions they don't hold.
  - Result amendment requester ≠ final approver.
- **Object-level access for students/applicants:** always derived from the session (`/students/me/...`). Endpoints taking a `studentId` are staff-only and scope-checked.
- 404 (not 403) for out-of-scope objects, to avoid confirming that they exist.

## 5. Input, output and data handling

- Validate **all** input with zod at the edge (type, length, format, range). Normalise Unicode (NFKC) for identifiers and names, trim, and cap lengths (names ≤ 100, free text ≤ 5,000 unless specified).
- Output encoding by React. PDFs are rendered from server-escaped templates. Email templates escape by default.
- **CSV/XLSX exports:** prefix cells starting with `= + - @ \t \r` with `'`.
- **Logging:** never log passwords, OTPs, session IDs, tokens, full NIN, card data or gateway secrets.
  - **How it's enforced:** Pino redaction paths **and** a string scrubber (query strings, header values, cookie values, bearer tokens, signed storage credentials, quoted literals in error text) are configured centrally in `apps/api/src/shared/observability/`, with unit tests for each path and pattern ([spec 0012](specs/0012-observability-logs-and-traces.md) OB4).
  - **Traces:** they're protected separately, because span attributes aren't covered by log redaction (OB5). Sanitization happens **in the process, before any exporter sees a span**: `SanitizingSpanProcessor` in `apps/api/src/shared/observability/tracing.ts` runs at span end.
    - **Attributes:** only an allowlist of keys survives (plus the `fastify.`, `hook.`, `prisma.` and `univarse.` prefixes); anything else is removed and counted.
    - **Statements:** SQL literals become `?`. Valkey spans carry the command name only, never keys or values.
    - **Headers:** none are recorded.
    - **Text:** span names, exception messages and event attributes go through the same scrubber as logs.
    - **Tested** by unit tests of the allowlist and statement scrubbing (`tracing.spec.ts`), and by the OB6 leak test (`tracing.int.spec.ts`). That test runs real flows (lockout, 429, MFA, step-up, reset, a settings write, a presigned upload, scan and download) and finds none of 15 secrets in any log line or span. It also checks that useful output is present.
- **Error responses:** Problem Details only. No stack traces, SQL or internal hostnames.
- Cardholder data **never** touches UniVarse. Card entry happens on gateway-hosted pages/popups only, which keeps UniVarse out of PCI DSS scope for card data (SAQ-A-style posture).

## 6. HTTP security headers (web + API)

| Header | Value |
|--------|-------|
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'nonce-{n}' 'strict-dynamic' https://js.paystack.co https://checkout.flutterwave.com …; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://{files-origin}; connect-src 'self'; frame-src https://checkout.paystack.com …; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://…gateways; object-src 'none'; upgrade-insecure-requests` (exact gateway origins `[VERIFY]` per integration) |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(self)` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cross-Origin-Resource-Policy` | `same-origin` (API) |
| `Cache-Control` | `no-store` on every API response, set after the handler. One exception: the institution's logo, a public 200 PNG or WebP asked for under its own content hash, is `public, max-age=31536000, immutable` ([spec 0033](specs/0033-tenant-registry.md) Q-C1) |

**HSTS on the local stack ([spec 0019](specs/0019-local-production-stack.md) B1):** Caddy sets `max-age=63072000; includeSubDomains`, with no `preload`, on every response, replacing what the app sent. **Production's value, `preload` included, is an open decision before the pilot:** preloading is hard to reverse, and `includeSubDomains` already commits every subdomain to HTTPS. Before production, every affected subdomain must be shown to serve HTTPS, with no legitimate service relying on HTTP.

CSP starts in `report-only` mode in staging, reports go to an endpoint, and it's enforced before Phase 3 pilots.

## 7. File uploads

Built in [spec 0010](specs/0010-file-uploads.md).
1. **The upload slot.** The client asks for a slot. The server checks permission and **reserves quota atomically**, then issues a presigned **POST** whose policy fixes the key (`tenants/{tid}/q/{uuid}`), the type, and a `content-length-range`. (`content-length-range` is a POST-policy condition; a presigned PUT can only sign an exact `Content-Length`.)
2. **The scan, in the worker.** It reads the object with a size bound, sniffs the **magic bytes** against the allowlist, then scans with ClamAV.
   - **Allowlist today:** PDF, PNG and JPEG for documents. **An import's file** ([spec 0043](specs/0043-import-framework.md) Q2) is uploaded as such and takes CSV (UTF-8 text, no NUL) or XLSX (a ZIP) only; the import's own reader then checks the workbook (ADR-040: its limits before inflating, no macros, no encryption, no `DOCTYPE`, formulas never run).
   - **ClamAV runs fail-closed:** `AlertExceedsMax` and `AlertEncrypted*` are on, and the limits sit above the upload size. With the image defaults, a limit hit or an encrypted document comes back as a plain `OK`.
   - **Only an explicit `OK` is clean.** Any detection (`FOUND`) is infected and raises a security event. Timeouts, refusals and odd replies are retried, then `SCAN_FAILED`, never clean.
   - **Clean bytes are promoted from the scanned buffer** to a lease-unique key in a bucket no client can write. A reused upload URL can only create an orphan, which cleanup removes.
3. Images are re-encoded (strips EXIF/GPS and polyglot payloads) and thumbnails generated. PDFs aren't rendered inline on the app origin.
4. **Downloads go through the authenticated API endpoint.** Every download re-checks permission and verifies the SHA-256 before sending any byte. The response is `attachment`, under `nosniff` and a CSP with `sandbox`. Presigned GET URLs or a separate CDN origin are a later option, needing their own spec (they are bearer URLs).
5. Limits: photo 2 MB, document 5 MB, import file 20 MB `[CONFIG]`.

## 8. Payments security (see also [15](15-integrations.md))

- The tenant's gateway secrets are encrypted ([07 §8](07-data-and-database.md)), write-only in the UI, and changing them needs step-up and notifies all institution admins.
- Payment initiation: the server creates the `PaymentTransaction` with **our** reference and amount. The client never supplies the amount.
- Crediting happens only when: verify API says success **AND** amount = expected **AND** currency = NGN **AND** reference matches **AND** the transaction isn't already applied. All of this runs in one DB transaction with a row lock on the invoice.
- Webhook signature verification is mandatory. Unknown/unsigned events are dropped and alerted on.
- Daily reconciliation. Mismatches alert the bursary and appear on the dashboard.
- Refunds and manual payments: two-person approval + step-up + audit.

## 9. Result integrity controls

- The state machine guards every transition server-side. Scores can't be edited outside `DRAFT/RETURNED`.
- `snapshotHash` on each transition, with a verification tool to recompute and compare.
- `course_result` is append-only by grants plus a trigger. Amendments create new rows and supersede old ones via `superseded_by`.
- Anomaly detection (weekly job + alerts):
  - scores changed within 1h of a deadline by users outside the offering staff
  - large grade shifts on resubmission
  - approvals outside working hours in bulk
  - many amendments by one actor
- The audit viewer lets Registry reconstruct the complete history of any grade.

## 10. Secrets management

- **No secrets in git, images, or compose files.** `.env` files exist only locally, are git-ignored, and `.env.example` holds placeholders.
- Prod/staging secrets live in a cloud secret manager (AWS Secrets Manager / GCP Secret Manager / Vault). They're delivered to workloads via External Secrets Operator (k8s) or injected env at deploy time (compose), and rotated at least annually or immediately on suspicion.
- Distinct secrets per environment. Dev secrets are useless in prod.
- DB credentials: separate users per service role ([07 §1](07-data-and-database.md)). Prefer IAM/short-lived credentials where the provider supports them.
- **The local stack's keys** ([spec 0019](specs/0019-local-production-stack.md) D9, B2) live only in `~/.univarse/stack/`, owner-only: the internal stack CA's key, the edge CA's key (never in a container), Vault's unseal share and root token, and every generated password. The owner trusts the edge CA in their user's root store. It is name-constrained to `stack.univarse.localhost`, so its key can't be used to impersonate any other site to that browser.
- **The stack's Vault tokens renew themselves** ([spec 0023](specs/0023-vault-app-token-renewal.md) T1). Each policy grants its token `renew-self` and `lookup-self`, and nothing else about tokens.
  - **The trade-off:** a leaked token no longer dies within 32 days on its own. Whoever holds it can keep it alive, so revocation is the only end, as it is for any token that is renewed.
  - **What bounds it:** each token is least-privilege (the app's can only encrypt and decrypt with the KEK; the backup's can only read a snapshot), and Vault's audit device records every use as HMACs.
  - **Never shown:** tokens travel to the Vault CLI by environment name or stdin, never as arguments, and no command or log prints one.
- gitleaks runs in pre-commit and CI. A detected secret = rotate first, then clean history.
- **The invalidation relay's role reaches only the worker** ([spec 0016](specs/0016-platform-invalidation-outbox.md) IO17): `pnpm db:setup` writes `PLATFORM_RELAY_URL` to the git-ignored `.env.worker`, never to the root `.env` that the API's development preload loads; only `worker.ts` loads it; worker containers receive it by name, API containers never; and the API refuses to start with it set.

## 11. Security in the development lifecycle

| Stage | Control |
|-------|---------|
| Design | Threat-model delta for each new module (add rows to §2). Security acceptance criteria in the feature spec |
| Code | Secure coding checklist in the PR template, zod everywhere, lint rules (no raw tenant Prisma, no `eval`, no `dangerouslySetInnerHTML`) |
| CI | SAST (Semgrep + CodeQL), SCA (osv-scanner / `pnpm audit`), secret scan, IaC scan (Checkov/Trivy config), container scan ([09](09-container-security.md)), RLS checker |
| Staging | DAST (OWASP ZAP baseline nightly, full scan before release), authenticated scans per role |
| Pre-GA | **Independent penetration test** (external + authenticated multi-tenant + business logic), with remediation verified |
| Ongoing | Dependency updates weekly (Renovate), monthly patch window, annual pen test, responsible-disclosure policy (`/.well-known/security.txt`) |

## 12. Security monitoring & incident response

- **Which of these are live, and where they show** ([spec 0031](specs/0031-seeing-what-happened.md)): every event in `SECURITY_EVENTS` is logged, and also counted per minute and per institution for the console's security page. RLS and grant refusals are live as `db.rls_violation`, on the HTTP path; a refusal inside a background job shows in that job's own failure log for now. Webhook signature failures arrive in Phase 3, mass exports in S7, break-glass in S9.
- **Security events** go to a dedicated log stream with alerts:
  - login anomalies
  - lockouts
  - cross-tenant session attempts
  - webhook signature failures
  - RLS violations (`permission denied` / `new row violates row-level security policy` errors)
  - privilege grants
  - break-glass sessions
  - mass exports
  - ClamAV detections
- **Severity levels:**
  - **Sev-1**: confirmed data breach, cross-tenant exposure, payment fraud, integrity compromise
  - **Sev-2**: active attack contained, privileged account compromise
  - **Sev-3**: vulnerability without evidence of exploitation
- **IR playbook** (runbook in [14](14-observability-and-operations.md)): detect → triage (≤ 30 min for Sev-1) → contain (revoke sessions/keys, suspend accounts, block IPs, feature-flag off) → eradicate → recover → **notify** (affected tenant controllers without undue delay, contractually ≤ 24h; they notify NDPC within 72h, and we support them) → post-incident review within 5 working days with action items.
- Keep an up-to-date **asset & data inventory** and **contact list** (tenant DPOs, provider support, legal).

## 13. Security checklist for every PR (copy into the PR template)

- [ ] Endpoint declares permission. Scope checked against the loaded resource
- [ ] Tenant data accessed only via `ShardRegistry.forTenant` / `ShardRegistry.tx`
- [ ] zod `strict()` schemas for input. Response DTO mapper for output
- [ ] Sensitive action has `@RequireStepUp()` and an audit event
- [ ] No secrets/PII in logs, errors or analytics
- [ ] Idempotency for creates/payments/bulk
- [ ] Rate-limit category set
- [ ] Tests include an unauthorized path (403/404) and a cross-tenant path
