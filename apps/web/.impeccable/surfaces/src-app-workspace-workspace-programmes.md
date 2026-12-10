---
version: 1
slug: "src-app-workspace-workspace-programmes"
primary_target: "src/app/(workspace)/workspace/programmes"
related_targets: ["src/app/(workspace)/workspace/courses","src/app/(workspace)/workspace/equivalences","src/app/(workspace)/workspace/academic-settings"]
---

# Surface brief: the academic catalogue (Programmes, a programme's page, Academic settings; then Courses and Equivalences)

Scope: spec 0047, P2-S4 PR D, in two PRs (the owner, 2026-12-09). **D1:** Programmes (the desk and the list), a programme's page (facts, the ladder of levels and entry routes, ND → HND links, options or combinations, participants, accreditation, the coordinator, history), Academic settings (qualifications, entry modes, course levels, course tags, teaching subjects), and the programme import. **D2:** Courses and a course's page, Equivalences with their two-person decisions, the unit page's programmes and courses, and the course import. Mode: **Operate**. Inherits the workspace's world (DESIGN.md, "The Friendly Front Desk"); no new identity.

Audience and job (owner, 2026-12-09): **the Registry or Academic Planning officer on a desktop**, who owns the institution's catalogue: creates and edits programmes and courses, imports them, records accreditation and keeps the lists. **Deans, HODs, coordinators and lecturers** read the same pages within their authority, on a phone too, and use only the workflows their permissions give them (an HOD proposes an equivalence without any catalogue editing). The API enforces every permission and scope; the screens only follow it.

## Direction contract

THESIS: Programmes opens on the catalogue officer's desk: the few programmes that need attention today, each card a short worklist that links to the filtered list, with the institution's whole programme list prominent beneath. It refuses the bare admin table that opens on row one, and it refuses burying management under a dashboard: creating and editing programmes stays the page's main act.

OWN-WORLD: Sage ground, white 22px cards, deep-green ink, Poppins. Desk cards hold real rows (a programme, its regulator and the day), never a big number. Accreditation standing as words plus a chip (full on lime-wash, interim and approved to run on sage, expired and denied on the danger wash, none recorded dashed). A programme's levels drawn as a ladder: one deep-green rung per level label, each entry route an arrow arriving at its rung with its duration; an ND → HND link is a separate bridge to another programme, never a rung. Lime only on the one pressable action of the moment.

STORY: The Registry officer sees accreditation ending within 180 days and active programmes with none recorded (only where the qualification has a regulator). They open one, record a decision or fix the programme, and return to the list to search, filter, add or import. A Dean or HOD sees the list and pages for their part, with nothing to manage; a coordinator sees their programme's accreditation.

FIRST VIEWPORT: Desktop (≥ 1100px): the title "Programmes", its lede, a toolbar (the lime "Add a programme", quiet "Import programmes" and "Academic settings"). The desk: up to three compact white cards across (accreditation ending within 180 days, active with none recorded; D2 adds equivalences waiting on you), each with up to three rows and "See all N", shown only to those who may act. Below, the list: search (name or code), filters (unit, qualification, study mode, status), then the table (name and qualification, code, owner, mode and duration, status chip, accreditation chip), paged. Phone: cards stack, filters fold behind "Filters", rows restack.

FORM: the desk first, the third dealt of the surface roll (seed dfc042e7, index 2 of seven grounded structures; the owner locked it over "two keys" and "the programme ladder"). The ladder (index 3) lends a programme's page its levels and entry routes, and "two keys" (index 7) lends the Equivalences page its two-person decision strip, at the owner's request.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Owner's refinements (2026-12-09)

1. The attention cards are compact, actionable and permission-aware, each linking to its filtered list. Accreditation gaps only where accreditation applies (the qualification has a regulator).
2. The searchable, filterable list stays prominent beneath the cards; creating and managing programmes stays central.
3. A programme's page shows the ladder of levels and entry routes. ND → HND is its own progression relationship, never a level transition.
4. Equivalence proposals and approvals live on the Equivalences page, as two-person decision strips (D2).
5. Registry-first and desktop-first for administration; useful phone views for lookup, review and permitted approvals.
6. Two PRs. D1 defines the needs-attention route's contract; D2 extends it additively with equivalences. D2's E2E includes a journey across both.

## Unresolved

- The desk's route (`GET /catalogue/desk`) and the list's accreditation filter are added in D1.
