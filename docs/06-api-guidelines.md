# 06 — API Guidelines

Applies to every HTTP endpoint in `apps/api`. Contracts live in `packages/contracts`, and the OpenAPI document is generated from them.

## 1. Basics

- **Style:** resource-oriented REST over HTTPS, JSON (`application/json; charset=utf-8`).
- **Base paths:**
  - Tenant API: `https://{tenant-host}/api/v1/...` (tenant from Host)
  - Platform API: `https://console.univarse.ng/api/platform/v1/...`; locally `https://console.stack.univarse.localhost/api/platform/v1/...` on the stack and `http://console.univarse.localhost:4180/api/platform/v1/...` in development ([spec 0027](specs/0027-console-shell.md)). Only the console's host routes there; every tenant host, and the tenant API itself, answers 404 for `/api/platform/*`. Its routes ([spec 0028](specs/0028-console-identity.md)): `auth/{activate,login,mfa,logout,password-reset/*}`, `me` (with `mfa/*`, `step-up`, `sessions`) and `staff`. A refusal is 404 `resource.not_found`, as an unknown route; a member holding the permission gets 403 `auth.mfa_enrolment_required` (TOTP not set up) or 428 `auth.step_up_required`. Provisioning ([spec 0034](specs/0034-provisioning.md)): `POST tenants` (202, with a required `Idempotency-Key`; a replay answers the same, with `Idempotent-Replayed: true`), `GET tenants/{id}/provisioning`, `POST tenants/{id}/provisioning/resume`, `GET tenants/{id}/go-live`, `PUT tenants/{id}/dpa` and `POST tenants/{id}/go-live` (409 `tenant.go_live_incomplete`, listing the failing items, until the checklist passes)
  - Webhooks: `https://api.univarse.ng/webhooks/{gateway}/{tenantWebhookId}`, a dedicated host with no cookies, where the tenant is resolved from the path ID
  - Public verification: `https://{tenant-host}/api/v1/public/verify/{code}`
- **Versioning:** major version in the path. Additive changes don't bump it. Breaking changes need `/v2` for the affected resources, with a ≥ 6-month deprecation window (`Deprecation` + `Sunset` headers).
- **Naming:** plural kebab-case nouns (`/course-offerings`), camelCase JSON fields, IDs as strings (UUIDv7).
- **Nesting** at most one level deep, where ownership is real: `/score-sheets/{id}/entries`.
- **Actions** that aren't CRUD are sub-resources with verbs: `POST /score-sheets/{id}/submit`, `/approve`, `/return`, `/publish`. Each maps to one state-machine transition.

## 2. Requests

- Every body is validated by its zod schema (`nestjs-zod` pipe). Unknown fields are **rejected** (`strict()`), which prevents mass assignment.
- `tenantId`, `createdBy` and similar are **never accepted from the client**. They come from context.
- Dates: ISO-8601 strings. Date-only (`2026-03-15`) for calendar dates, full UTC timestamp (`2026-03-15T22:59:59Z`) for instants.
- Money: integer **kobo** in fields named `...Kobo` (`amountKobo: 15000000`).
- Scores and GPAs: strings with fixed decimals (`"3.46"`) to avoid float drift in clients.
- Enums: `SCREAMING_SNAKE_CASE` strings.

## 3. Responses

- Single resource: the object itself. Collections:
```json
{
  "data": [ ... ],
  "page": { "nextCursor": "eyJpZCI6...", "limit": 50, "hasMore": true },
  "meta": { "total": 1234 }        // only when cheap/needed
}
```
- **A `GET` that writes:** `GET /api/platform/v1/audit` writes one audit row for a new query, in the same transaction as the read ([spec 0031](specs/0031-seeing-what-happened.md) Q3), because viewing the audit log is itself audited. It is the only `GET` that writes.
- **An answer that doesn't say:** `POST /api/platform/v1/me/email` and `POST /api/v1/auth/email` give the same 202 whether or not the address is taken ([spec 0032](specs/0032-contact-details.md) Q4). Confirming then fails exactly as a wrong code does.
- **Pagination:** cursor-based by default (`?cursor=&limit=`, max 200). Offset pagination is allowed only for small admin tables with a known size. **A bounded tree is returned whole:** the org tree (`GET /org/units`, at most 5,000 units, [spec 0042](specs/0042-org-tree.md) Q14) comes as one flat list, because a paged tree can't be drawn. **The cursor is opaque and holds a row id, never a value from the row** (a username is a matric or staff number, and cursors travel in page URLs); the server looks the row up again under the tenant's RLS. A cursor that doesn't resolve is `400 request.invalid_cursor`, the same answer whatever the reason. Query parameters are declared in the operation's strict `query` object and parsed by the handler, like a body ([spec 0021](specs/0021-users-pagination.md)).
- **Filtering/sorting:** `?status=SUBMITTED&level=300&sort=-createdAt&q=adeyemi`. Only allow-listed fields.
- **Response DTOs** are explicit mappers. Never serialize ORM objects, because hidden fields (password hashes, encrypted secrets) must be impossible to leak by accident.
- `201 Created` + `Location` header for creates. `202 Accepted` + a job resource for async work. `204` for deletes.

## 4. Errors — RFC 9457 Problem Details

```json
HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{
  "type": "https://docs.univarse.ng/errors/registration.max-units-exceeded",
  "title": "Maximum units exceeded",
  "status": 422,
  "code": "registration.max_units_exceeded",
  "detail": "Selected courses total 27 units; maximum is 24.",
  "requestId": "01J9Z...",
  "errors": [ { "path": "items", "code": "max_units", "message": "..." } ]
}
```

| Status | Use |
|--------|-----|
| 400 | Malformed request / validation failure (`errors[]` populated) |
| 401 | Not authenticated / session expired. The only status clients treat as "signed out" |
| 403 | Authenticated but not permitted (**don't** reveal whether the resource exists across scopes. Use 404 for out-of-scope resources) |
| 404 | Not found **or not visible to you** |
| 409 | State conflict (wrong state for transition, duplicate) |
| 412 | `If-Match` version mismatch (optimistic lock) |
| 422 | Business rule violation (domain error codes) |
| 423 | Tenant suspended / resource locked. `tenant.suspended` also carries `institution` (its public name and colours, never personal data), so the web app's page says so in the institution's own branding (spec 0037 Q8) |
| 410 | `tenant.archived`: the institution's account has closed (spec 0038 Q5). It carries `institution` too, so its page says so in its name |
| 428 | Step-up authentication required (`code: auth.step_up_required`) |
| 429 | Rate limited (`Retry-After`) |
| 500/503 | Unexpected / dependency down. Never leak stack traces or SQL |
| 503 `server.busy` | No database connection became free within the transaction wait (2 s): load shed, not a bug ([ADR-026](19-decision-log.md)). Every 503 carries `Retry-After`; a client may retry an idempotent request once after it |

Every API response carries the request id in the `x-request-id` header, so a client can still show the support reference when the body is not problem+json.

Error `code`s are stable, namespaced and listed in `packages/contracts/errors.ts`. The UI maps codes to messages. It never parses `detail`.

## 5. Concurrency & idempotency

- Mutable resources that people edit concurrently (score sheets, fee schedules, settings, curriculum drafts) return `ETag: "v{version}"`. Updates **must** send `If-Match`, or the server returns 428/412.
- `Idempotency-Key` header (UUID) is **required** on: payment initiation, manual payments, imports commit, invoice generation, publication, enrolment, and any bulk action. Keys are stored for 24h per (tenant, user, route). A replay returns the original response.
- **Creating a staff member, an appointment, a governance body or a membership** takes a required `Idempotency-Key` too, stored on the record it made ([spec 0044](specs/0044-staff.md) F4, F5): a replay by the same person answers `201` with that record and `Idempotent-Replayed: true`, also when both are sent at once; by anyone else, or with a different request (for a staff member, another number), `409 staff.key_reused`. A staff member, an office, a catalogue entry and a body are changed with `If-Match`. The actions whose step-up depends on what they change (a status between classes, a staff-number correction, an email change on an account bearing authority, an approval) answer `428 auth.step_up_required` from the use case. What a staff response holds depends on the caller's permission (Q20): a viewer sees no email, phone, exact status or account. The routes are `/staff`, `/staff/{id}` (history, units, email, invite, roles), `/staff/email-changes`, `/staff/catalogues`, `/appointments`, `/offices/{key}` and `/governance-bodies`. PR C added three reads for the screens: `/staff/desk` (counts, each `null` without its permission), `/offices/vacancies` and `/staff/roles`, and a manager's `?invitable=` filter on `/staff`.
- **Making a training sandbox** (platform API, `POST /tenants/{id}/sandbox`, [spec 0051](specs/0051-training-sandbox-and-import-monitor.md)) takes a required `Idempotency-Key` and answers `202`, as creating an institution does. The same key for the same institution returns the first answer with `Idempotent-Replayed: true`; for any other request it's `409 request.key_reused`. An action that belongs to an institution answers `409 tenant.sandbox` when it's asked of a sandbox.
- **Creating an org unit** takes a required `Idempotency-Key`, stored on the unit it made ([spec 0042](specs/0042-org-tree.md) Q-A2): a replay by the same person answers `201` with that unit and `Idempotent-Replayed: true`; by anyone else, `409 org.unit.key_reused`. The tree's other writes are protected by `If-Match` (a replay finds a newer version: `412`).
- **Creating a programme, an accreditation record, a course or an equivalence** takes a required `Idempotency-Key`, stored on the record it made ([spec 0047](specs/0047-programmes-and-courses.md)): a replay by the same person answers with it and `Idempotent-Replayed: true`; by anyone else, `409 catalogue.key_reused`. A programme's other writes, and the academic lists, take `If-Match`; a list's entry is made with `If-Match: "v0"`. Voiding a record works once. The routes are `/programmes`, `/programmes/{id}` (history, owner, status, code, participants, entry-routes, options, progressions, accreditation), `/accreditation` and `/catalogue/settings`. `GET /programmes?attention=ACCREDITATION_ENDING|ACCREDITATION_NONE` lists only the programmes needing that, among those whose accreditation the caller may see; `GET /catalogue/desk` answers the same counts to someone who records accreditation somewhere, and nulls to anyone else (spec 0047 PR D1, D1 and D2). PR D2 adds `equivalencesToDecide` to the same answer, and `GET /equivalences?show=TO_DECIDE` lists what it counts: someone else's open proposal, of an equivalence or of its end, to those who approve; null and empty to anyone else (E1). **Reading programmes isn't limited by scope** (Q24): the permission held anywhere shows them all. Accreditation records and every change are, and out of scope is 404. Who made a change, and why, shows only to someone who may change that programme. Courses are the same (`/courses`, `/courses/{id}`: history, retire, reactivate). **Equivalences** (`/equivalences`, `/equivalences/{id}`: withdraw, propose-end, approve, reject) show approved ones to everyone who reads courses, with the academic body's decision; proposals, names and reasons only where the caller may propose or approve. `approve` and `reject` decide whatever waits, the equivalence or its end, and answer `422 catalogue.equivalence.own_proposal` to the person who proposed it.
- **The academic calendar** ([spec 0049](specs/0049-calendar-and-rollover.md), `@Product('core')`, under `/api/v1/calendar`): sessions, periods, windows and overrides. A time is given as an instant with its offset (`opensAt`, `closesAt`) or as a day (`opensOn` opens at 00:00, `closesOn` closes at 23:59:59, Lagos time); the API never takes the client's clock. Creating a session or a window takes a required `Idempotency-Key`; every change takes `If-Match`, and an override is guarded by its window's ETag. Activating a session, starting a semester and closing a window need step-up on the route; changing or removing a window or override once it has opened needs step-up (428) and a reason (422 `calendar.window.reason_needed`), decided by the use case. `GET /calendar/windows/{id}/applies?programmeId=` and `GET /calendar/applies?programmeId=` say which times apply to a programme and what decided them. **The rollover** (PR B, `calendar.rollover.run`): `POST /calendar/rollover` makes a dry run (`Idempotency-Key`; it writes only the run); `POST /calendar/rollover/{id}/confirm` confirms it, or resumes a partial run, with step-up, an `Idempotency-Key` and the `planDigest` the run showed (409 `calendar.rollover.plan_changed` if the plan no longer matches); the worker runs the operations; while the run awaits activation, `GET /calendar/rollover/{id}` shows what activating does now with its digest, and `POST …/activate` confirms it (step-up, `If-Match`, that digest). `POST …/cancel` (`If-Match`) cancels a run that isn't running. One open run per institution (409 `calendar.rollover.in_progress`).
- **Curricula** ([spec 0048](specs/0048-curricula.md), `@Product('academics')`): creating and copying a version take a required `Idempotency-Key`; its other writes take `If-Match`. **A version's contents are written whole,** `PUT /curricula/{id}/contents` with its groups, entries, rules and requirements together, so they're always consistent with one another (A1). Only a draft never submitted is deleted (`DELETE /curricula/{id}`, 204). `GET /curricula/for?programmeId=&cohort=` answers the published version a cohort is held to (Q4). Published versions are read by anyone who reads curricula; drafts by those who may prepare them (Q22). **The review (PR B):** `POST /curricula/{id}/submit`, `/withdraw`, `/approve`, `/return`, `/reject` and `/publish` take `If-Match` and answer the version; deciding and publishing need step-up (428 `auth.step_up_required`). A return or rejection needs a comment; a body's approval needs its meeting's date. One who can read a version but doesn't hold its waiting stage gets 422 `curriculum.stage_not_yours` (B3); a submission whose checks fail gets 422 `curriculum.not_ready` with the errors (B4). `POST /curricula/{id}/regulator-decisions` answers 201. `GET`/`PUT /curriculum/chain` (`If-Match`, step-up to change) and `GET /curriculum/desk` (counts, null where the person can't act). **A decision's documents (PR D2a):** approve, return, reject and a regulator's decision take `documents`, up to five ids of the person's own files, scanned clean (else 422 `file.not_holdable`); the files are then held, so deleting one answers 409 `file.held`. `GET /curricula/{id}/documents/{fileId}` downloads one, for the version's detailed readers only. Out of scope, and every route while Academics is off, is 404.
- Webhook handlers are idempotent by `(gateway, eventId/reference)`.

## 6. Authorization in endpoints

- Every controller method declares its permission: `@RequirePermission('results.scoresheet.approve_hod')`.
- The **resource-scope check** happens in the use case (it needs the loaded resource): `policy.assert(actor, 'results.scoresheet.approve_hod', sheet.orgPath)`.
- **A scoped route** declares `@RequireScopedPermission(permission)` ([spec 0042](specs/0042-org-tree.md) Q13): the guard admits a caller holding the permission at some scope (otherwise 403), and the use case decides on the loaded resource with `enforceOn` (out of scope is 404, as an unknown resource). The OpenAPI document marks it `x-scope: resource`.
- Sensitive actions add `@RequireStepUp()`.
- List endpoints **filter by scope in the query**. They never filter after loading.

## 7. Rate limiting

| Category | Default limit (per key) | Key |
|----------|------------------------|-----|
| `auth` (login, OTP, reset) | 5/min, 20/hour | IP + username |
| `otp-send` | 3 per 15 min | user/phone |
| `public-verify` | 30/min | IP |
| `read` | 300/min | session |
| `write` | 60/min | session |
| `import` (starting or committing an import) | 30/hour | user |
| `export` | 10/hour | user |
| `webhook` | 600/min | gateway + tenant |

Returned as `RateLimit-*` headers (IETF draft) and `429` with `Retry-After`.

## 8. Long-running work

Built for imports in [spec 0043](specs/0043-import-framework.md):
- a request starts or advances the work and answers `202` with the resource and its ETag;
- the worker does the work;
- the client reads the resource again for its state. Postgres holds the state, so nothing is lost if a worker stops.

```
GET  /api/v1/importers/{key}/template      → UniVarse's workbook for the institution (?format=csv: the headings)
POST /api/v1/imports                       → 202 ImportView { state: "READING", … }
GET  /api/v1/imports/{id}/sheets/{sheet}   → the first 50 rows, the suggested header row, a saved mapping
PUT  /api/v1/imports/{id}/mapping          → 202 { state: "VALIDATING" }   (If-Match)
GET  /api/v1/imports/{id}/rows?outcome=    → each row's outcome (paged)
GET  /api/v1/imports/{id}/report           → the rows in error, as a CSV (formulas neutralised)
GET  /api/v1/imports/{id}/values           → each distinct value of the mapped catalogue fields, and what it resolves to
POST /api/v1/imports/{id}/names            → 200 ImportView: the proposed name splits confirmed (If-Match)
POST /api/v1/imports/{id}/commit           → 202 { state: "COMMITTING" } (Idempotency-Key, If-Match, step-up)
```

A file that is the importer's template filled in goes from `READING` straight to `VALIDATING`, with `mapping.fromTemplate` set (spec 0043 Q-B2). An import's routes are for a signed-in person; the use case decides by the importer's permission, and answers 404 to anyone who may not use it or see the import (spec 0043 Q13, Q-A5). A commit is held (422) while a value isn't mapped (`import.values_unmapped`), a proposed name split isn't confirmed (`import.names_unconfirmed`), or nobody has said whether a sheet's struck-through rows are retired courses (`import.struck_unanswered`, answered in the mapping's `struckRetired`; [spec 0047](specs/0047-programmes-and-courses.md) Q28); a batched commit may be cancelled between batches, and stops back at the preview (`commitProblem`) or failed (`failure`) as [spec 0044](specs/0044-staff.md) Q24 and Q25 say. A workbook's next sheet is another import of the same `fileId`, once the first has ended.

**The curriculum importer** ([spec 0048](specs/0048-curricula.md) PR C, Academics) maps one sheet to one draft: the mapping names the programme, the cohort and the sheet's column blocks, and carries the person's answers. Its commit is also held while units differ from the catalogue's (`import.units_unanswered`), an asterisk's meaning isn't given (`import.asterisk_unanswered`) or a level and semester's electives have no bounds (`import.electives_unbounded`); `held.electiveGroups` names those groups, with their courses and units (PR D2b). A filled-in curriculum template is still mapped. While Academics is off, its importer is 404 everywhere (C8).

## 9. Files

Built in [spec 0010](specs/0010-file-uploads.md).
- **Upload:** `POST /files/uploads` reserves quota atomically and returns a **presigned POST**: one fixed key, type, `content-length-range` up to the declared size, 5-minute TTL. The client posts directly to storage, then calls `POST /files/{id}/complete`. A worker scans the file, and it is usable only once `state=CLEAN`. (The backend's enforcement of `content-length-range` is a contract test; if it fails, uploads go through the API instead.)
- **Download:** `GET /files/{id}/content` is **authenticated**, and re-checks session, permission, ownership and state on every request. The bytes are read with the recorded size as a bound and their SHA-256 verified **before** any byte is sent. They are served as `attachment` under the API's sandboxed CSP.
- **The institution's logo** ([spec 0033](specs/0033-tenant-registry.md) Q11): `GET /api/v1/tenant/logo` is public and serves only the Host's institution's logo, as its checked type, with its SHA-256 as the `ETag` (304 on `If-None-Match`). It is the one response that may be cached: asked for under its own hash (`?v=<sha256>`, as the web app does), it is `public, max-age=31536000, immutable`, since a new logo is a new URL. Every other response, including this route's 304 and 404, stays `no-store`; the global hook keeps that value only for a 200 PNG or WebP.
- **No presigned GET URLs.** They are bearer URLs: they can't follow permission changes, and revoking them means revoking their signing credentials. Adding them needs its own spec that tests the backend's actual behaviour.

## 10. Documentation & client generation

Built in [spec 0011](specs/0011-openapi-and-api-client.md).

**The document**
- **What it is:** OpenAPI **3.1.1**, with schemas in JSON Schema **2020-12**.
- **How it's made:** `pnpm contracts:gen` generates it from the API's route metadata and each handler's `@Contract`. Request bodies are the same zod objects in `packages/contracts` that the handlers parse; responses are described as they are serialized.
- **Where it lives:** committed at `packages/api-client/openapi.json`. There is **no runtime endpoint**: the committed file is the published artifact, reviewed in diffs.

**Each operation documents**
- every response, including **every error**: Problem Details with that status's exact `code`s;
- its headers (`ETag`, `If-Match`, `Set-Cookie`, `Retry-After`, and the download's safety headers);
- extensions read from the guards' own metadata: `x-permission`, `x-permission-by-key`, `x-step-up`, `x-allow-restricted`, `x-product`, `x-no-tenant`, `x-csrf`, `x-cookies`;
- `x-rate-limit`, which is declared in the contract;
- for path parameters, `x-invalid`: the status an invalid value gets.

**The client**
- `packages/api-client` has types generated by `openapi-typescript`, plus a thin `openapi-fetch` wrapper that owns errors, 204/binary, settings `If-Match` and the server transport.
- The web app **must** use it. Hand-written `fetch`/`XMLHttpRequest` calls and `/api/v1` strings are a lint error, except in the two transports and the storage-upload helper.

**CI**
- **Stale files:** CI regenerates both files and fails if they differ from what's committed.
- **Breaking changes:** oasdiff compares a PR against its base and reports every breaking change. A break passes only when acknowledged in the PR description ([13 §1](13-ci-cd-and-workflow.md)).
- **Real responses:** every response in the integration suite is checked against the document as sent.

## 11. Webhooks (inbound)

1. Dedicated host and route per gateway + tenant webhook ID.
2. **Verify the signature** over the raw body where the provider signs the message (Paystack; Remita per their spec `[VERIFY]`). Flutterwave and Credo send a **fixed value** instead: compare it in constant time, but it proves nothing about the message ([ADR-043](19-decision-log.md)). Reject a mismatch (401) and log a security event.
3. Optional source-IP allowlist where the provider publishes IPs.
4. Persist the raw event (hash + minimal payload), enqueue, return `200` fast.
5. The processor **re-verifies with the gateway API** (verify-transaction) before crediting: always for a fixed-value provider, whose webhook never credits by itself.

## 12. Outbound webhooks (later, for integrations)

Signed (HMAC-SHA256, timestamped), retries with exponential backoff, a delivery log, and per-tenant endpoints. `[PHASE 7+]`
