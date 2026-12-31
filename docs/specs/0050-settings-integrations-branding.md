# Spec 0050: Phase 2's P2-S7, settings, integrations and branding

**Status:** **Approved by the owner on 2026-12-24, all as written** (Q1 to Q24, the threat rows T51 and T52, ADR-043), with Credo confirmed as the fourth payment provider. The questions for the pilot institution wait for the owner's official meeting.
**Phase:** 2, slice **P2-S7** of [spec 0040](0040-phase-2-institution-setup.md) ("Settings, integrations, branding").
**Builds on:**

- [spec 0040](0040-phase-2-institution-setup.md) (approved 2026-11-26): T43 (integration secrets leak) and the phase's acceptance 7 ("integration secrets never come back from any route, log or export");
- [spec 0007](0007-settings.md): the typed settings registry, its API, cache, audit and first screen;
- [spec 0006](0006-envelope-encryption.md): field encryption under the institution's own key, and the key sweep;
- [spec 0033](0033-tenant-registry.md): an institution's colour and logo, set in the console;
- [spec 0034](0034-provisioning.md) Q9: a go-live checklist that is computed, never ticked;
- [spec 0038](0038-offboarding-and-purge.md): the full export, whose catalogue classifies every table and column;
- [docs/01 §5.4](../01-product-brief.md) (what an IT Admin can and can't do), [docs/08 §3.3 and §8](../08-security.md) (session limits, gateway secrets), [docs/15](../15-integrations.md) (integrations), [ADR-011](../19-decision-log.md) (institutions own their gateway accounts).

## Why

An institution now has its structure, staff, programmes, curricula and calendar. What's left before Phase 3 is what surrounds them: the rules it sets for itself, the outside services it connects, how its documents look, and a clear answer to "what's left to set up?".

Two parts carry real risk. **Gateway keys decide where students' fees go,** so whoever can change them can redirect money. **And the IT Admin is powerful by design,** so the limits on that role have to be proved, not assumed.

## What exists today

- **Two settings:** `registration.unitLimits` (with a screen) and `files.storageQuotaBytes` (without one). docs/04 marks many more rules `[CONFIG]`, but nothing reads them yet: they belong to admissions, fees, registration and results.
- **Settings already live in several places:** Settings, Academic settings (lists, the approval chain, the calendar's types), Staff settings, unit types, Products. Nothing lists them together.
- **A gap in the guardrails:** `files.storageQuotaBytes` is managed by `settings.tenant.manage`, which the IT Admin holds. Through the API, an IT Admin can raise their own institution's storage limit from 1 GB to 10 TB.
- **Two rules marked `[CONFIG]` are fixed in code:** session limits (`SESSION_LIFETIMES`) and how long an import's file is kept (`IMPORT_RETENTION_MS`, 30 days).
- **Colour and logo** are in the platform database, set by UniVarse staff in the console. The institution's side can only read them, though docs/01 §5.4 says the IT Admin configures branding.
- **No integration exists,** and no document is generated: Gotenberg is defined for development but no feature uses it. Email goes out from one UniVarse address for every institution.

## What the providers require (checked 2026-12-24)

| Provider | What a merchant holds | How a webhook proves itself | Source, and what's still `[VERIFY]` |
| --- | --- | --- | --- |
| **Paystack** | Public key (`pk_test_`, `pk_live_`), secret key (`sk_test_`, `sk_live_`), and a separate webhook signing secret (`whsec_`) | **The message is signed:** HMAC-SHA512 over a timestamp and the raw body, in `Paystack-Signature`. The older `x-paystack-signature` (keyed with the secret key) is described as deprecated | A search summary of paystack.com's docs; the pages refuse automated reading, so **a person confirms them** before the adapter. docs/15 and docs/06 describe only the older scheme |
| **Remita** | Merchant ID, API key, and one or more service type IDs | Not established | Merchant ID and API key: a Remita document for one tax product. Service type IDs and the request hash: community code only. `[VERIFY]` with Remita, who issue live credentials after a test sign-off |
| **Flutterwave** | Public key, secret key (test ones carry `_TEST`), an encryption key, and a "secret hash" the merchant chooses | **A fixed value:** the secret hash is sent back in `verif-hash`, the same on every message | developer.flutterwave.com. Which API version to build on is `[VERIFY]`: sources disagree on its newer one |
| **Credo** (credocentral.com) | Public key (`0PUB…`), secret key, business code. Sandbox and production are separate accounts, on separate hosts | **A fixed value:** `X-Credo-Signature` is SHA-512 of the secret key and the business code, so it's the same on every message and doesn't cover the amount or the status | docs.credocentral.com. Another of its pages calls it an HMAC: `[VERIFY]` |

**What this means:** Flutterwave's and Credo's webhooks show who may have sent a message, never that its contents are true. Anyone who once sees the header can reuse it (Q12).

## Decisions (approved)

### Settings

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q1 | **What S7 builds:**<ul><li>one Settings home, and settings screens drawn from the registry;</li><li>payment connections, stored write-only, in test mode;</li><li>the SMS sender ID request and how the institution's email is signed;</li><li>the institution's own colour and logo, and its letterhead;</li><li>the IT Admin guardrails, closed and proved;</li><li>the setup checklist.</li></ul> | The slice's own list (spec 0040), split where Phase 3 is what makes a part usable. |
| Q2 | **A setting is added with the code that reads it.** S7 doesn't register keys for results, admissions, fees or registration rules. Instead, docs/04 gets a **settings register**: every `[CONFIG]` rule with its key, its owner, the phase that builds it, and whether it's a setting or a record of its own. Once a key is registered, its screen appears with no new page. | The roadmap says "a screen for every `[CONFIG]` key". Built now, most would be switches connected to nothing. Several aren't settings at all: a grading scheme is pinned to a cohort and fixed once used, and results rules need effective dates that nobody has designed. **The alternative** is to register the simple ones now, marked "not used yet"; each would risk a value stored in the wrong shape. |
| Q3 | **The registry describes how a key is shown:** its group, a line of help, and its kind (a number with a unit, a range, a choice, a switch). A generic form draws each kind; a key may still have a card of its own, as the unit limits do. The API stays spec 0007's. | Later phases add a registry entry and get a tested, accessible form with step-up, reset and conflict handling. |
| Q4 | **Settings becomes the home for everything the institution configures.** It groups its own settings and links to the screens that exist (Academic settings, Staff settings, unit types, the calendar's types, Products), each with one line on what it holds and who can change it. A person sees only what they can open. | Today a new administrator has to know that the approval chain is under Programmes and offices are under Staff. |
| Q5 | **Session limits become a setting that can only be stricter:** idle and total time for students, staff and privileged staff, never above docs/08 §3.3's values. The IT Admin's (`settings.tenant.manage`). It applies to new sessions, and to a running one the next time it's used. | docs/08 says "`[CONFIG]` within bounds"; docs/01 says an IT Admin can't weaken the platform's baseline. The schema holds the ceiling, so no permission can pass it. |
| Q6 | **How long an import's file is kept becomes a setting: 7 to 30 days,** 30 by default. | Marked `[CONFIG]` in docs/07. The file holds personal data, so an institution may keep it for less time, never more. |
| Q7 | **The storage limit moves to UniVarse.** It becomes a value on the institution's record in the platform database, changed in the console with step-up and audit. The institution sees its limit and how much is used. The old setting is retired in two releases (expand, then contract). | Closes the gap above. Storage is a cost and part of a plan, not a rule the institution sets for itself. |

### Integrations

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q8 | **A new Core module, `integrations`,** holds an institution's connections to outside services. Bursary and Admissions will use it through its exported service, never its tables. This replaces docs/03's `GatewayConfig`. | Two products take payments, and one place to guard secrets is safer than two. ADR-020's rule for crossing products. |
| Q9 | **Four payment providers: Paystack, Remita, Flutterwave and Credo.** Each is a typed description in `packages/contracts`: its fields, which are secret, the formats we can check, and how its webhook proves itself. An institution may connect several. Which one each fee uses is Phase 3's. | The owner's request for options (2026-12-24). A description costs little; an adapter is the real work, so **Phase 3 still builds Paystack and Remita first,** then Flutterwave and Credo. |
| Q10 | **Test mode only until a provider's adapter exists.** A connection takes test credentials, and a live key is refused where its format shows it. The screen says "Saved. Payments start with Bursary". A provider's live mode opens in the release that ships its adapter. | No institution should hand over a live key that nothing uses: it's all risk and no benefit. Credo's keys don't show which mode they're for, so the form asks for sandbox keys in plain words. |
| Q11 | **Secrets are write-only:**<ul><li>each is encrypted under the institution's own key, bound to its connection and field;</li><li>**no part of one is ever returned,** not even its last four characters: the screen shows "Set on 24 December by …";</li><li>**S7 adds no code that decrypts one.** Only the two existing key jobs do: the sweep that re-encrypts on rotation, and a restore's check that a backup can be read. A test holds that;</li><li>they're left out of logs, audit values and the full export;</li><li>replacing one takes effect at once, and removing a connection erases its secrets.</li></ul> | T43 and the phase's acceptance 7. Public values (a public key, a merchant ID) are shown in full, so staff can still tell which account is connected. |
| Q12 | **The rule for Phase 3, fixed now (ADR-043): a webhook with a fixed value never credits a payment.** For Flutterwave and Credo it only prompts UniVarse to ask the provider's verify endpoint, and that answer decides. For a provider that signs the message, the signature is checked over the raw body. | Invariant 7 allows crediting on "a signature-verified webhook". For these two there's no signature over the message, so a copied header with an invented amount would pass (T52). |
| Q13 | **UniVarse never takes card details.** Payers go to the provider's own page. So we don't ask for Flutterwave's encryption key or offer Credo's direct card charge. | Both exist only for merchants who handle card numbers, which would bring the card industry's security obligations. |
| Q14 | **A new permission, `settings.integration.manage`** (privileged, step-up), held by the IT Admin. Every change emails all the institution's administrators. **Going live, and changing a live key, will need two people** (built in Phase 3 with live mode): one asks, and the Bursar or another administrator approves, never the same person. | docs/08 §8 already asks for step-up and the notice. One stolen administrator session shouldn't be enough to send an institution's fees elsewhere (T51). |
| Q15 | **SMS: the institution asks for a sender ID;** it doesn't bring its own SMS account. 3 to 11 letters and digits, with at least one letter, and not a generic word such as INFO or SMS `[VERIFY]`. It's saved as **Requested**. Registering it, its approval and sending arrive with Phase 3 and the console's messaging view (spec 0025 E15). | docs/15 §2: UniVarse holds the SMS account and tracks each institution's cost. Approval takes days and documents, so asking early helps. |
| Q16 | **Email: the institution chooses how it's named and where replies go.** The sender's name is its short or its full registered name, never free text. A reply address works only once a code sent to it is entered. The sending address stays UniVarse's. | A free-text name would let mail claim to be anyone. An unconfirmed reply address could send people's replies to a stranger. An institution's own email domain needs hosting (ADR-030). |

### Branding and the letterhead

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q17 | **The IT Admin can change the colour and the logo,** with the console's checks (contrast, PNG or WebP, size), with step-up. The console keeps its own way. The institution's side gets a narrow grant on those columns, and writes as the product switches do: the platform row, then the audit event, undone if the audit fails. | docs/01 §5.4. Today each new logo needs UniVarse staff. The existing pattern is reused because the two databases can't share a transaction. |
| Q18 | **The letterhead is published in versions that never change.** It holds a motto, address, phone numbers, email, website and its own copy of the logo; the institution's name comes from its registration and can't be edited here. A draft is previewed on an A4 page, then published with step-up. **A document will keep the version it was issued with.** | docs/15 §8 needs a document to come out identical when it's produced again. If a logo or address changed under it, a transcript would no longer match its hash. |
| Q19 | **No signatures and no PDFs in S7.** The preview is drawn in the browser from the template the document pipeline will use in Phase 3. | A stored signature image is a forgery risk that belongs with the documents that use it. Nothing in Phase 2 issues a document. |

### Guardrails, the checklist and the screens

| # | Decision | Recommendation, and why |
| --- | --- | --- |
| Q20 | **The guardrails become one test suite,** with a case for each "cannot" in docs/01 §5.4: reading a secret; editing or disabling audit; going past the platform's session limits or dropping MFA for privileged roles; raising their own plan or storage; reaching another institution or UniVarse staff. Run as an IT Admin holding every permission the role has, through the API and, where it applies, the database. | docs/05 §3: "tests prove". Today the proofs are spread across specs, and Q7's gap shows what that misses. |
| Q21 | **Editing what a role may do stays out.** Roles keep their seeded permissions. | [Spec 0044](0044-staff.md) said "S7's settings, or later". It's the easiest way to widen authority by accident, and needs a spec of its own when an institution asks. |
| Q22 | **The setup checklist is computed, never ticked.** Each module registers its own checks, so the list reads no other module's tables:<ul><li>structure, staff, heads of department appointed;</li><li>programmes, and a published curriculum for each active one (while Academics is on);</li><li>an active session with its windows;</li><li>colour and logo, the letterhead, a confirmed reply address.</li></ul>Each says what's missing in numbers and links to where it's done. It's on Home for the IT Admin and the Registrar until everything passes, then stays under Settings. **It blocks nothing:** the console's go-live checklist still decides. | Spec 0034 Q9's rule, applied to the institution's own side. |
| Q23 | **Who holds what:** reading settings and connections stays `settings.tenant.view` (the IT Admin and the Registrar). A new `settings.branding.manage` (privileged, step-up) covers the colour, logo, letterhead and email naming, held by the IT Admin; the Registrar holds it too, because the letterhead is the Registry's. | One permission per boundary: the Registrar can publish the letterhead without being able to touch the gateway keys. |
| Q24 | **No outbox event** for settings, connections or branding, beyond the emails Q14 sends. | Spec 0048 B15's rule: an event is added when a module needs one. |

## Threats

| # | Threat | How | Defence |
| --- | --- | --- | --- |
| T43 | **Integration secrets leak** (spec 0040) | A key shown back, logged, exported or read by an IT Admin | Q10, Q11: test keys only for now; write-only; no decrypting code; excluded from logs, audit and the export; tested with planted values |
| T51 | **Fees redirected** (new) | A stolen or dishonest administrator session swaps the institution's gateway keys for their own | Q10: no live keys yet. Q14: step-up, a notice to every administrator, and two people for anything live |
| T52 | **A forged payment notice** (new) | A provider's fixed webhook value is copied once, then sent with an invented amount | Q12: such a webhook never credits; only the provider's own verify answer does |

## The API (`@Product('core')`)

| Route | Permission | Notes |
| --- | --- | --- |
| `GET`/`PUT`/`DELETE /settings…` | as spec 0007 | Views gain the group, help and kind (Q3) |
| `GET /integrations` | `settings.tenant.view` | Each provider: its public values, which secrets are set, when and by whom |
| `PUT /integrations/:provider`, `POST /integrations/:provider/remove` | `settings.integration.manage` | Step-up; `If-Match`; a secret left out keeps its value |
| `GET`/`PUT /messaging/identity`, `POST …/reply-to/confirm` | `settings.tenant.view` / `settings.branding.manage` | The sender ID request, the email name, and the reply address with its code (Q15, Q16) |
| `PUT /branding/colour`, `PUT`/`DELETE /branding/logo` | `settings.branding.manage` | Step-up (Q17) |
| `GET /letterhead`, `PUT /letterhead/draft`, `POST /letterhead/publish` | `settings.tenant.view` / `settings.branding.manage` | Saving and publishing need step-up and `If-Match` (Q18, C9) |
| `GET /letterhead/versions/:number/logo` | `settings.tenant.view` | A published version's own copy of the logo (C5) |
| `GET /setup` | `settings.tenant.view` | The checklist (Q22) |

The console's API gains one route for the storage limit (Q7).

## The data

**Tenant (forced RLS):**
- `integration_connection`: provider, mode, public values, version; one per provider and mode.
- `integration_secret`: connection, field, `value_enc`, set by and at. Listed for the key sweep, and excluded from the export as `secret`.
- `messaging_identity`: the sender ID and its status, the email name choice, the reply address and when it was confirmed.
- `letterhead_version`: number, contents, the logo's bytes and hash, status, published by and at. A trigger refuses any change to a published one.

**Platform:** the storage limit on `tenant`; an `INSERT`/`UPDATE` grant on `tenant_branding`'s columns for the institution's side (Q17).

## Acceptance criteria

**PR A, settings and guardrails:**

1. **The registry's description** drives the forms: each kind has a tested form with help, reset, step-up and a conflict; a key with no description fails a test.
2. **Session limits:** a stricter value applies to new sessions and to a running one at its next use; a looser one is refused by the schema for every role.
3. **Import retention:** 7 to 30 days, read by the clean-up.
4. **The storage limit:** the institution can't change it through any route; the console can, with step-up and audit; uploads are held to it; the institution sees its limit and use.
5. **The guardrail suite** (Q20) passes, and each case fails when its control is removed.

**PR B, integrations and messaging:**

6. **Secrets never come back:** planted values are searched for in every response of the route sweep, the logs, the traces, audit and a full export, and none is found. A static test holds that only the key sweep and the restore's check decrypt them.
7. **Each provider's form** checks what can be checked; a live key is refused by format where it can be; a secret left out is kept; removing a connection erases its secrets.
8. **Key rotation** re-encrypts them; destroying the institution's key makes them unreadable.
9. **Every change** needs step-up, is audited without values, and emails every administrator.
10. **Email** carries the chosen name and the confirmed reply address; an unconfirmed one is never used; a line break in any field is refused.

**PR C, branding and the checklist:**

11. **Colour and logo:** the console's checks hold; a failed audit undoes the change; one institution can't write another's.
12. **The letterhead:** a published version can't change, through the API or the database; publishing makes a new one; the preview matches what's published.
13. **The checklist** is right for an empty, a half-set and a complete institution; Academics' items appear only while it's on.
14. **E2E, desktop and phone, with axe:** the IT Admin follows the checklist, connects a test gateway, sets the branding and publishes a letterhead; the Registrar sees the connections without being able to change them.

**Every PR:** each new table has a cross-tenant test; each new route is in the sweep with its permission; unauthorised cases are tested.

**After the release:**

15. **Released, deployed and checked on the stack by the owner:** connect a test gateway, publish a letterhead, and confirm that nothing on the page shows a secret.

## The PRs and the size

- **PR A:** the settings home and forms, the two new settings, the storage limit, the guardrail suite (1 to 5).
- **PR B:** the integrations module and messaging identity, with their screens (6 to 10).
- **PR C:** branding, the letterhead, the checklist and the journey (11 to 14).

**Size M,** smaller than S6, which took six days from approval (18 December) to its last merge (24 December). PR B needs the closest security review.

## The owner's steps

- ~~Approve or change Q1 to Q24, T51, T52 and ADR-043.~~ Approved 2026-12-24. **The ones hardest to undo later:**
  - **Q2:** settings arrive with the code that reads them, not all at once;
  - **Q8 and Q11:** one module holds every secret, and nothing shows any part of one;
  - **Q12:** a fixed-value webhook never credits a payment;
  - **Q18:** letterhead versions never change once published.
- ~~Confirm the fourth payment provider.~~ Credo (credocentral.com), confirmed 2026-12-24.
- **For the official meeting with the pilot institution** (nothing in S7 waits for these):
  - which gateway accounts it holds, and who holds them;
  - whether it has a registered SMS sender ID;
  - a sample of its letterhead.

## Affected docs

The rules (the settings register, ADR-043, the webhook rule, Credo, the threat rows, the roadmap) change with this spec; what's built is recorded with each PR.

- [03](../03-domain-model.md): `GatewayConfig` becomes the integrations entities; the letterhead.
- [04](../04-business-rules.md): the settings register (Q2).
- [05 §3](../05-modules-and-features.md): what's built, and what waits.
- [06](../06-api-guidelines.md) and [15 §1](../15-integrations.md): Credo; Paystack's newer signature; Q12's rule.
- [07](../07-data-and-database.md) and [16 §5](../16-compliance-ndpa.md): import retention's bounds.
- [08](../08-security.md): T43 as built, T51, T52, session limits as a setting.
- [18](../18-roadmap.md): P2-S7, and Credo in Phase 3's adapters.
- [19](../19-decision-log.md): ADR-043 (integration secrets, and which webhooks may credit a payment); Credo added to ADR-011.

## Decisions made while building

**PR A (approved by the owner on 2026-12-31):**

| # | Decision | Why |
| --- | --- | --- |
| A1 | **A fifth kind, `limits`:** a small table of numbers (who, by which limit), beside Q3's number, range, choice and switch. The session limits use it. | One key holds six numbers that are set together. Six keys would mean six step-ups and six audit entries for one decision. |
| A2 | **The unit limits are drawn by the generic form too,** and their own card goes. The bar showing the range is now part of the `range` kind. | Two forms with the same step-up, reset and conflict handling would drift apart. A key can still have its own card when one needs it. |
| A3 | **No key uses `choice` or `switch` yet.** Their forms are built and tested by drawing them; the browser journeys cover the kinds in use. Saving, step-up, reset and conflicts are one piece of code for every kind. | Q2: no setting is added only to exercise a form. |
| A4 | **Session limits have a floor as well as a ceiling:** at least 5 minutes idle and 1 hour in total. | A limit of 0 would sign everyone out, including the only person who could change it back. |
| A5 | **A running session is measured from when it began and was last used,** against today's limits, on every request. One past them is ended for good, so loosening the limit later doesn't bring it back. A session never outlives what it was given when it began. | Q5's "the next time it's used". Shortening only the stored expiry would leave an unused session alive until its old time. |
| A6 | **If the stored session limits can't be read as valid, sessions use docs/08 §3.3's own values,** and the error is logged. Every other setting still fails closed. | Failing closed here would lock the whole institution out, with nobody able to sign in to fix it. The baseline is the loosest value allowed, so nothing is weakened past it. |
| A7 | **Reading a setting becomes its own small service (`SettingsReader`),** used by sessions, files and the worker. It can read inside the caller's transaction. | The settings API depends on sessions, and sessions now depend on settings: one service would be a circular import. A read on a second connection inside a transaction can exhaust the pool. |
| A8 | **Import retention is applied by the clean-up, not stamped on the import.** An import keeps its 30-day date as the ceiling; the clean-up removes it at that date or at the setting's, whichever is first. | A shorter period then covers files already held, which is why an institution would shorten it. Nothing is ever kept beyond 30 days. |
| A9 | **The storage limit is `tenant.storage_limit_bytes`,** 1 GB by default, set in the console in whole GB from 1 to 10,240, with a reason. The permission is `platform.tenant.entitlements` (step-up), the one that grants products. | Storage is part of the plan (Q7), and a plan change already needs that permission and a reason. |
| A10 | **`files.storageQuotaBytes` leaves the registry now,** so every settings route answers 404 for it. A stored row is ignored and reported in the log, and a migration in the next release deletes it. **A limit raised through the old route isn't carried over.** | That route is the gap Q7 closes, so carrying its values over would keep the result. UniVarse sets any larger limit in the console. |
| A11 | **A limit below what's already stored deletes nothing:** new uploads are refused until there's room. | The limit is about cost. Losing documents isn't an acceptable result of a plan change. |
| A12 | **`GET /storage`** (`settings.tenant.view`) answers the institution's limit and use. | Q7: the institution sees both. Neither is a setting any more, so they don't belong in the settings list. |
| A13 | **The database holds part of the plan guardrail:** the institution side's role can't update `storage_limit_bytes` or `entitled`, and can't delete a product row. **It can still add a missing product row,** because provisioning and the seed use the same role. | Code was the only thing in the way. Closing the last part needs a separate role for provisioning, which is work of its own. |
| A14 | **The Settings page shows every value first; a form opens only on "Change",** in place, one at a time. A form with unsaved changes isn't closed for another: it says to save or cancel first. | The page now holds several settings. Every form open at once would mean several main buttons and long scrolling, and swapping silently would lose what was typed. |
| A15 | **"Who can change it" is worked out from the system roles' own permissions,** not written by hand. | It can't go out of date when a role changes. No screen edits a system role's permissions today; the slice that adds one reads them from the institution instead. |

**PR B (approved by the owner on 2026-12-31):**

| # | Decision | Why |
| --- | --- | --- |
| B1 | **Removing a connection deletes its secrets and clears its public values, but keeps its row,** marked removed. Its version keeps counting. | If the count started again, a page left open from before the removal could overwrite a new connection. The audit log keeps who connected what, and when. |
| B2 | **The database holds two of the rules itself:** it refuses a connection in live mode, and a secret that isn't encrypted. | Q10 and Q11 then don't rest on the API's code alone. Phase 3 lifts the first with its first adapter. |
| B3 | **A secret typed into a public field is refused:** one that looks like any provider's secret, or that matches a secret in the same form. No message repeats what was typed. | Public values are shown in full, so this mistake is the likeliest way a secret would leak. |
| B4 | **What a format can prove is checked, and nothing more is claimed.** Paystack's and Flutterwave's keys show their mode, so live ones are refused. Credo's public key must start `0PUB`. Remita's IDs are digits. Remita's API key and Credo's secret key show nothing, so the form asks for test ones in words. | Q10. A check that guesses would refuse a good key or give false comfort. |
| B5 | **Paystack's webhook signing secret is optional.** | It belongs to the newer scheme, which a person still has to confirm. The adapter that needs it can require it. |
| B6 | **The audit entry and the administrators' email name the fields that changed, never a value,** public ones included. Saving with nothing changed writes nothing and emails nobody. | Acceptance 9. A notice that goes out when nothing happened teaches people to ignore it. |
| B7 | **No service reads a secret yet,** not even one for later. A test lists every place in the API that decrypts anything and fails on a new one. | Q11. The reader comes with the first adapter, and is reviewed with it. |
| B8 | **"Every administrator" means active accounts, with an address, holding the IT Admin's permission:** the rule the platform's notices already use, now in one shared function. The person who made the change gets it too. | If their session was stolen, they are the first who should know. |
| B9 | **Each part of the messaging identity is saved on its own:** the sender ID, the email name, the reply address. A part left out of the request stays as it is. | Saving the sender ID mustn't send another code to a reply address that is waiting. |
| B10 | **A reply address follows the rules for changing your own address:** a 6-digit code, 15 minutes, 5 tries, and at most 5 codes an hour for the institution. The old address keeps working until the new one is confirmed. | The same proof, already reviewed. The limit stops the form from being used to flood a stranger's inbox. |
| B11 | **A new or removed reply address also emails every administrator.** | A thief's own address would pass the code. Replies from students would then go to them, so it deserves Q14's notice. |
| B12 | **The name and reply address are applied when an email is sent, not when it's queued,** in the one place that sends. UniVarse's own notices and offboarding warnings always go out as UniVarse. | An email waiting to be retried then follows the current choice, and no feature can forget it. A notice from UniVarse mustn't look like the institution's own. |
| B13 | **Until an institution chooses, its email still says "UniVarse",** as today. | A release shouldn't change how people's mail looks without anyone deciding it. |
| B14 | **Two pages under Settings: Payment connections and Email and SMS.** The Settings page links to both. | They have their own permissions and their own warnings, and the Settings page is already long. |
| B15 | **An email warning administrators of a change never carries the institution's reply address:** not the one about reply addresses, nor the ones about payment connections. | Added after the code review. The person warned might press Reply to ask about it, and that would reach whoever made the change. |

**PR C (written before the code, for the owner's approval):**

| # | Decision | Why |
| --- | --- | --- |
| C1 | **A new Core module, `branding`,** holds the colour and logo changes and the letterhead. | They are one job, for the same people, under one permission. |
| C2 | **The undo after a failed audit only undoes its own change.** If someone changed the same thing again meanwhile, theirs stays; if they changed the other one, the undo still puts this one back and leaves theirs, with their name on the row. As in the console, the last save wins, and both sides' audit logs show it. | Q17's pattern. An undo that put back an older value could wipe out a colleague's or UniVarse staff's change. |
| C3 | **The institution's side may add or change its branding row, by named columns, and never delete it.** It can't move a row to another institution, and the institution always comes from the web address. | Q17's narrow grant. The database holds which columns can change. It can't tell one institution from another there (one role, no RLS), so which row is changed rests on the API, as for everything else on the platform database. |
| C4 | **What a letterhead holds:** a motto (up to 120 characters), an address (1 to 4 lines), up to 3 phone numbers, an email address and a website. **Only the address is needed to publish.** Line breaks and invisible characters are refused. | Q18's list, with limits that fit the page. Institutions differ on the rest. |
| C5 | **A published version also keeps the registered name, the colour and the template's number,** beside its copy of the logo. | Any of them can change later, and an old document must still come out the same. |
| C6 | **Publishing sends back a fingerprint of the preview.** If the name, colour, logo or wording changed since the page was opened, it's refused and the new preview is shown. | Acceptance 12: what's published is what the person saw. |
| C7 | **One draft at a time. A version gets its number when it's published:** 1, 2, 3, with no gaps. Publishing something identical to the latest version is refused. | Numbers that never skip are easy to check. A copy would add a version that means nothing. |
| C8 | **A new logo, colour or registered name doesn't change the letterhead by itself.** The page says the latest version is out of date, and offers to publish a new one. | Q18: versions never change. Nobody should find a new letterhead they didn't publish. |
| C9 | **Saving a draft asks for the password and code too,** at most once in 5 minutes. | The permission is a sensitive one everywhere else, and an exception would need its own rules. |
| C10 | **One template, in the shared UI package, drawn to the page's own scale.** The institution's colour is used for lines and never for text. | Phase 3 prints the same template, so the preview can't differ from it. Some colours are unreadable as text on white paper. |
| C11 | **When each item on the checklist passes:**<ul><li>structure, staff and programmes: at least one that's active;</li><li>heads: every active unit that can have a Head of Department has one in office today, acting or not;</li><li>curricula, only while Academics is on: every active programme has a published one;</li><li>the calendar: an active session, and at least one window in it;</li><li>the colour, the logo, a published letterhead, and a confirmed reply address.</li></ul>With no departments or no active programmes yet, the heads and curricula items stay open. | Q22, made exact. "All 0 of 0 done" would tick something nobody has started. |
| C12 | **A check that fails to run says so, and the rest still show.** It never counts as done. | A fault in one part mustn't hide the others (ADR-020), or claim something is finished. |
| C13 | **The checklist has its own page under Settings. Home shows a short card** with what's left, for the people who can see Settings, until everything passes. | Q22, without pushing the rest of Home down the page. |
| C14 | **Branding and letterhead changes are audited, with no email to administrators.** | Q14's emails are for where money and replies go. An email for every colour change would teach people to ignore them. |

## Out of scope

- Taking a payment, provider adapters, "test this connection", webhooks and live mode (Phase 3).
- Sending SMS, registering a sender ID, and an institution's own email domain.
- Generating documents and PDFs, and signatures on them (Phase 3 on).
- Editing what a role may do (Q21); settings for one faculty or programme (Phase 4, spec 0007).
- JAMB, WAEC, NECO and NIN connections (Phase 3, each once its terms are known).
