---
version: 1
slug: "src-app-workspace-workspace-staff"
primary_target: "src/app/(workspace)/workspace/staff"
related_targets: []
---

# Surface brief: Staff (the desk and the roll, a person's page, Offices, Governance bodies, Staff settings, held email changes)

Scope: spec 0044, P2-S3 PR C: the Staff page (the desk and the staff roll, bulk invite), a staff member's page (profile, units, appointments, memberships, roles and their source, history, invite, holds, email), Offices (holders by unit, vacancies, acting covers, terms ending in the next 60 days), Governance bodies and their members, Staff settings (the catalogues and offices), and held email changes. "Import staff" starts the Imports flow (its own brief); the unit page's Leadership and Staff extend the Structure page (its own brief). Mode: **Operate**. Inherits the workspace's world (DESIGN.md, "The Friendly Front Desk"); no new identity.

Audience and job (owner, 2026-12-05): **the Registry or Establishments officer on a desktop**, keeping the staff record and clearing what waits on them, and **HODs and Deans** (phone or desktop) looking up their own unit's staff as a clean directory, with no management controls and no contact details (Q18 to Q21).

## Direction contract

THESIS: Staff opens on the Registry officer's desk: what waits on a person today, each item a short worklist that links to its filtered list, with the institution's staff roll beneath it. It refuses the bare admin table that opens on row one, and it refuses duplicating the org chart (the Structure page stays the place for the tree).

OWN-WORLD: Sage ground, white 22px cards, deep-green ink, Poppins. Desk items are white cards holding real rows (a name, an office and unit, a date), never a big number with a label. Service state as words plus chips (in service on lime-wash, away on sage, separated dashed). Terms and covers drawn as time: deep-green term bars on a white lane, acting covers in lime-wash laid under the leave they cover, vacancies as dashed gaps, a "today" line, and the next 60 days shaded. Lime only on the one pressable action of the moment.

STORY: The Registry officer sees the email changes waiting for a second person, the terms ending in the next 60 days and the staff not yet invited. They open one, act on it (approve, extend, invite after a step-up), and come back to the roll to search or filter and open a person's page. An HOD sees only the roll for their department, and a person's page without contact details or management.

FIRST VIEWPORT: Desktop (≥ 1100px): the title "Staff", its lede, and a toolbar row (the lime "Import staff", quiet links to Offices, Governance bodies, Settings). The desk: up to three white cards across (email changes waiting, terms ending in 60 days, not invited yet), each with up to three rows and its "See all N" link, shown only to those who may act on them. Below, the roll: search (name or number), filters (unit, category, rank, service; a manager adds status and invitation), then the table (name and number, primary unit, rank, service chip, offices), paged. Phone: the desk cards stack, the filters fold behind one "Filters" button, and the table restacks into two-column rows.

FORM: the desk first, the dealt second of the surface roll (seed 6e2d5bf8, index 7 of seven grounded structures; the owner locked it over the chart and the timeline). The timeline (index 5) lends the Offices page and a person's appointment history their lanes, at the owner's request.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Owner's refinements (2026-12-05)

1. The desk's cards are actionable and link to their filtered worklists.
2. Management cards and actions only for those with the permission and scope; HODs and Deans get the scoped roll with no Registry controls.
3. The roll is searchable, filterable and paged, desktop and phone.
4. Option 3's timeline for Offices and a person's appointment history; it doesn't replace the Staff layout.
5. The Structure page stays the place for the org tree; no chart inside Staff.
6. Contact details stay hidden from viewers (Q18 to Q21).

## Unresolved

- The desk's counts and the vacancies come from two read routes added in PR C (`GET /staff/desk`, `GET /offices/vacancies`).
