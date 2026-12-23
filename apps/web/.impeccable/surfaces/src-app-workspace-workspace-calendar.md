---
version: 1
slug: "src-app-workspace-workspace-calendar"
primary_target: "src/app/(workspace)/workspace/calendar"
related_targets: ["src/app/(workspace)/workspace/programmes","src/app/(workspace)/workspace/academic-settings"]
---

# Surface brief: the academic calendar (Calendar, a session's page, which window applies; a programme's windows; the period and window types)

Scope: spec 0049, P2-S6 PR C, in two PRs (the owner, 2026-12-23). **C1:** the Calendar (the active session at a glance and the sessions list), a session's page (its periods, its windows with their overrides, change history and actions, step-up where Q10 says), which window applies (on a window, pick a programme; and a "This session's windows" card on a programme's page), and the period and window types in Academic settings. **C2:** the rollover wizard and the J2 journey. Mode: **Operate**. Inherits the workspace's world (DESIGN.md, "The Friendly Front Desk"); no new identity.

Audience and job (owner, 2026-12-23): **Registry first, on a desktop**: the Registrar sets the calendar up a few times a year (sessions, semesters, special periods, windows, overrides) and changes it when dates move. **Everyone else reads it** (lecturers, HODs, later students), often on a phone: what's open now, when it closes, and which times apply to their programme. The API enforces every permission; the screens follow it (reasons and history only for those who manage the calendar).

## Direction contract

THESIS: A session is drawn as its year: one September-to-August ribbon where semesters and special periods are bands and every window is a bar under them, with today a deep line, so the Registrar sees the session's shape, gaps and overlaps at once. It refuses the generic month-grid calendar and the plain table of dates.

OWN-WORLD: Sage ground, white 22px cards, deep-green ink, Poppins. The ribbon sits in a white card over a month axis. Period bands are sage (semesters) and lime-wash (special periods). A window bar is deep green with off-white text once it has opened (open or closed; closed muted), and lime-wash with a 1.5px deep edge while upcoming; an open window carries an "Open" word and a dot. An override is a thin 6px bar under its window. Today is a 2px deep line with its label. Lime only on the one pressable action.

STORY: The Registrar opens the Calendar, sees the active session's ribbon with what's open now and next, opens a session, scans the year, selects a bar, and in the panel beside it changes times, adds an override for a department, sees which times apply to a programme, or closes a window early (step-up and a reason once it has opened). A reader sees the same ribbon and panel with nothing to change, and no reasons or history.

FIRST VIEWPORT: Desktop (≥ 1100px): title (the session's name), status chip, quiet actions (schedule, activate, archive by state) and the lime "Add a window". Under it the ribbon card: axis, today line, period bands, then a lane per window in date order grouped by its period. The selected window's panel sits beside it from 1440px, under it below that (the page scrolls to it): times in Lagos time, state, overrides with scope, which applies, history (C4: at 1280px a panel beside left the ribbon too narrow). Phone: the axis goes; each window reads as a line of text (name, dates, state) under its period's heading, and the panel takes the page with "Back to the session".

FORM: the year ribbon, index 2 of the surface roll (seed d3739d55; dealt with the setup track, which led, and the published calendar); the owner locked it on 2026-12-23 after seeing all three drawn. The published calendar lends the phone its date-ordered text rows.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, and DESIGN.md's Calendar section.

## Owner's choices (2026-12-23)

1. Registry first on a desktop; clear phone views for reading.
2. Two PRs: C1 the screens (acceptance 13), C2 the rollover wizard and J2 (14, 15).
3. A "This session's windows" card on a programme's page.
4. The year ribbon, chosen from the three drawn as screens.
5. C1 to C3 approved (override bars for the selected window only; the choice in the address; the journey's far-future sessions on demo-uni). C4 (the panel beside only from 1440px) approved too.

## PR C2 (2026-12-23)

The rollover wizard in the same world: the dry run drawn as the new session's ribbon (still), the plan read before the confirmation, the workspace's step strip following the run, checks as ringed lines, and the pause leading to the new session's own page. C5 to C8 in spec 0049, for the owner's approval.

## Unresolved

- How many windows a session holds in practice (the profile lists eleven types): the ribbon must stay readable at twelve-plus lanes.
