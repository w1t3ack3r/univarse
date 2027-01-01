---
name: UniVarse Web
description: The institution's own front door — sign-in journeys and the workspace shell, in a warm consumer-app world.
colors:
  deep: "#485550"
  deep-soft: "#E3E9E1"
  lime: "#C0EB6A"
  lime-strong: "#ADDB52"
  lime-wash: "#EEF8D9"
  offwhite: "#F4F6F0"
  white: "#FFFFFF"
  text-muted: "#5D6964"
  on-deep-muted: "#DFE5DC"
  border: "#D7DDD4"
  input-border: "#8A958F"
  danger: "#B42318"
  danger-bg: "#FDECEA"
  success: "#2F6B2F"
  success-bg: "#E8F3E4"
  info: "#275A8A"
  info-bg: "#E6EFF8"
typography:
  display:
    fontFamily: "Poppins, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "clamp(2rem, 1.35rem + 2.9vw, 3.5rem)"
    fontWeight: 600
    lineHeight: 1.04
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Poppins, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "clamp(1.5rem, 1.2rem + 1.2vw, 2rem)"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Poppins, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.2
  body:
    fontFamily: "Poppins, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: "Poppins, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Poppins, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 500
    lineHeight: 1.3
  caption:
    fontFamily: "Poppins, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.45
  code-digit:
    fontFamily: "Poppins, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1
    fontFeature: "'tnum'"
  mono:
    fontFamily: "ui-monospace, 'Cascadia Mono', 'Roboto Mono', 'Droid Sans Mono', Menlo, Consolas, monospace"
    fontSize: "0.9375rem"
    fontWeight: 600
    letterSpacing: "0.02em"
    fontFeature: "'tnum'"
rounded:
  sm: "10px"
  md: "14px"
  card: "22px"
  pill: "999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  "10": "40px"
  "12": "48px"
  tap: "48px"
components:
  button-action:
    backgroundColor: "{colors.lime}"
    textColor: "{colors.deep}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "0 24px"
    height: "48px"
  button-action-hover:
    backgroundColor: "{colors.lime-strong}"
    textColor: "{colors.deep}"
  button-action-disabled:
    backgroundColor: "{colors.offwhite}"
    textColor: "{colors.input-border}"
  button-quiet:
    backgroundColor: "{colors.deep-soft}"
    textColor: "{colors.deep}"
    rounded: "{rounded.md}"
    padding: "0 24px"
    height: "48px"
  button-plain:
    textColor: "{colors.deep}"
    typography: "{typography.label}"
    padding: "0 8px"
    height: "44px"
  card:
    backgroundColor: "{colors.white}"
    rounded: "{rounded.card}"
    padding: "24px"
  input:
    backgroundColor: "{colors.white}"
    textColor: "{colors.deep}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "52px"
  code-cell:
    backgroundColor: "{colors.offwhite}"
    textColor: "{colors.deep}"
    typography: "{typography.code-digit}"
    rounded: "{rounded.md}"
  code-cell-filled:
    backgroundColor: "{colors.white}"
  icon-tile:
    backgroundColor: "{colors.lime-wash}"
    textColor: "{colors.deep}"
    size: "44px"
  pill:
    backgroundColor: "{colors.white}"
    textColor: "{colors.deep}"
    rounded: "{rounded.pill}"
    padding: "0 12px"
    height: "32px"
  status-on:
    backgroundColor: "{colors.lime-wash}"
    textColor: "{colors.deep}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  status-off:
    backgroundColor: "{colors.deep-soft}"
    textColor: "{colors.text-muted}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  notice-danger:
    backgroundColor: "{colors.danger-bg}"
    textColor: "{colors.danger}"
    rounded: "{rounded.md}"
    padding: "16px"
  notice-info:
    backgroundColor: "{colors.info-bg}"
    textColor: "{colors.info}"
    rounded: "{rounded.md}"
    padding: "16px"
  notice-success:
    backgroundColor: "{colors.success-bg}"
    textColor: "{colors.success}"
    rounded: "{rounded.md}"
    padding: "16px"
  navlink-active:
    backgroundColor: "{colors.lime}"
    textColor: "{colors.deep}"
    height: "48px"
  rail:
    backgroundColor: "{colors.deep}"
    textColor: "{colors.offwhite}"
    width: "248px"
  expiry-track:
    backgroundColor: "{colors.deep-soft}"
    rounded: "{rounded.pill}"
    height: "6px"
  expiry-fill:
    backgroundColor: "{colors.deep}"
  switch-on:
    backgroundColor: "{colors.lime}"
    rounded: "{rounded.pill}"
    width: "52px"
    height: "30px"
  switch-off:
    backgroundColor: "{colors.deep-soft}"
    rounded: "{rounded.pill}"
    width: "52px"
    height: "30px"
---

# Design System: UniVarse Web

## Overview

**Creative North Star: "The Friendly Front Desk"**

The tenant web app is the institution's own front desk, staffed by an app you already trust. The institution's name is the biggest thing on the screen; UniVarse sits in a small white pill or a rail footer as the trust mark. Every screen holds one task on one borderless white card resting on a sage off-white ground, written in plain words with exactly one lime thing to press.

The world is a warm consumer app, not a bank and not a SaaS template: Poppins at real, generous sizes in deep-green ink, soft 22px card corners, round pale-green icon tiles, 48px touch targets, and a floating thumb bar on phones that becomes a deep-green rail on desktop. Security moments (codes, two-step setup, step-up) stay calm: fixed one-digit code cells, a step strip that shows where you are in a flow, and a bar whose length is the exact time left.

Density is low and phone-first. Depth is a single soft, offset shadow under cards; nothing glows, nothing has a hard border except fields that need a 3:1 outline.

**Key Characteristics:**
- Sage off-white ground, borderless white cards, soft offset shadow.
- Deep green (#485550) for all ink, focus and progress; lime only as the fill of pressable things.
- Institution name as hero (display size); UniVarse as a small trust mark.
- One task per card; flows keep one fixed card frame with a step strip.
- Signature: six fixed code cells plus a draining expiry bar.
- Phone: floating thumb bar. Desktop (≥900px): 248px deep-green rail.

## Colors

A two-ink brand palette (deep green and lime) on a sage-and-white ground, with quiet tinted status pairs that always travel with words and an icon.

### Primary
- **Library Deep Green** (deep): All text, headings, icons, focus rings, step-strip progress and the expiry bar on light surfaces (7.80:1 on white, 7.17:1 on off-white). Also the ground of the desktop rail and the name-plate initials tile.
- **Press-Me Lime** (lime): The action colour. Fills the primary button, the current nav item (thumb bar and rail), the "on" switch track and text selection — always under deep-green labels (5.70:1). On the deep rail it may become ink (the initials in the name plate) and the focus ring.
- **Pressed Lime** (lime-strong): Hover fill for the lime action (deep text 4.84:1).

### Secondary
- **Sage Leaf** (deep-soft): Quiet fills on light ground — the quiet button, step-strip and expiry tracks, "off" switch track, "off" status chip, field-toggle hover (deep text 6.32:1).
- **Lime Wash** (lime-wash): Pale green for things that are *done* or *on*, never pressable: round icon tiles, the success/done mark, the welcome seal, the "on" status chip (deep text 7.09:1).

### Neutral
- **Sage Off-White** (offwhite): The page ground everywhere; also empty code cells, recovery-code tray, checkbox rows, the disabled action fill.
- **Card White** (white): Cards, dialog, inputs, filled code cells, trust pill, thumb bar.
- **Muted Moss** (text-muted): Secondary text — ledes, hints, metadata, inactive nav, footers (5.72:1 on white, 5.26:1 on off-white).
- **Rail Mist** (on-deep-muted): Muted text on the deep rail (6.09:1 on deep).
- **Field Outline** (input-border): Resting outline of inputs, code cells and switch track (3.1:1 on white, meets WCAG 1.4.11). Darkens to text-muted on hover and to deep on focus.
- **Hairline** (border): Decorative dividers only — list rows and table rows (1.38:1, never a control boundary).

### Status
- **Danger** (danger on danger-bg): Errors, invalid fields and code cells (6.57:1 on white). Always with an alert icon and, on notices, a support reference.
- **Success** (success on success-bg) and **Info** (info on info-bg): Notice tones, always with an icon.

### Named Rules
**The Lime Is a Button Rule.** Lime fills only things you can press, and its label is always deep green. Lime is never text, an icon or a focus ring on a light surface (1.37:1 on white). A disabled action loses lime entirely and drops to off-white with a hairline inset — lime always means "you can press this now".

**The Wash Is Not Lime Rule.** States that are finished or on (done marks, icon tiles, "On" chips) use lime-wash, not lime, so they never read as pressable.

**The Never Colour Alone Rule.** Every status carries words and an icon; colour is the third signal, not the first.

## Typography

**Display Font:** Poppins (self-hosted via @fontsource, with system-ui fallback)
**Body Font:** Poppins
**Label/Mono Font:** ui-monospace stack, only for TOTP secrets and recovery codes

**Character:** One rounded geometric family does everything: 600 for anything that names or commands, 500 for labels and links, 400 for reading. Tight negative tracking at display size gives the institution name a confident, friendly heft.

### Hierarchy
- **Display** (600, clamp(2rem → 3.5rem), 1.04, -0.03em): The institution name on sign-in screens (drops to clamp(1.75rem → 2.5rem) under 960px) and workspace page titles ("Good afternoon, Ada", "Products"). Balanced wrap.
- **Headline** (600, clamp(1.5rem → 2rem), 1.2, -0.015em): The task heading inside a card ("Welcome back", "Check your email") — the h1 screen readers land on. Also the welcome name on activation done.
- **Title** (600, 1.25rem, 1.2): Section titles in the workspace; institution name at the top of the desktop rail.
- **Body** (400, 1rem, 1.5): Default reading text and all input text (16px minimum: no zoom on focus). Ledes cap at ~30–38rem.
- **Body small** (400, 0.9375rem, 1.55): Card sub-lines, list metadata, notices, table cells.
- **Label** (500, 0.9375rem, 1.3): Field labels; button text uses 600 at 1rem.
- **Caption** (400, 0.8125rem, 1.45): Hints, field errors, step-strip labels, expiry label, footers, status chips (600).
- **Code digit** (600, 1.5rem, tabular): One digit per code cell.

### Named Rules
**The Sixteen Floor Rule.** Anything you type into is 16px (1rem) or larger.

**The Name Is the Hero Rule.** On a tenant address the institution's name is the largest type on the page; UniVarse never out-scales it.

## Layout

A 4pt spacing scale (4, 8, 12, 16, 20, 24, 32, 40, 48) with a 48px touch target. Page gutters are fluid: clamp(16px, 4vw, 40px).

**Sign-in shell:** a three-row grid (top trust pill, body, quiet footer) at full dynamic viewport height. Under 960px it is one column: institution name, then the card, then two quiet link rows beneath it; the lede is hidden. At ≥960px the body becomes two columns within 1120px: hero copy left (name + lede, vertically centred), card column right at up to 460px, one continuous ground, no imagery. Card internals stack at 20px gaps; forms at 16px.

**Workspace shell:** under 900px a sticky translucent top bar (institution name left, name plate right) and a floating thumb bar fixed 12px from the bottom and sides, respecting the safe-area inset; main content reserves 96px at the bottom. At ≥900px a 248px sticky deep-green rail on the left (institution name, nav, "Secured by UniVarse" foot) and content padded 32px. An ordinary page's content (home, settings, a form) caps at 980px with 24px gaps; a tool page (the structure, the catalogue, staff, imports, curricula: `page--wide`) fills the width beside the rail, so a wide screen shows more of its chart, lists and side panel.

**Responsive data:** tables restack into two-column rows under 600px (name and number left, status right) so status is never clipped; anything wider scrolls inside its card, never the page.

## Elevation & Depth

Mostly flat tonal layering — white on sage — lifted by one soft, offset, deep-green-tinted shadow. Shadows are always offset downward with negative spread; there is no zero-offset halo and no hard border on cards.

### Shadow Vocabulary
- **Card rest** (`box-shadow: 0 1px 2px rgb(72 85 80 / 0.06), 0 8px 24px -12px rgb(72 85 80 / 0.18)`): Cards and the trust pill.
- **Raised** (`box-shadow: 0 2px 4px rgb(72 85 80 / 0.08), 0 18px 40px -16px rgb(72 85 80 / 0.28)`): Things floating over content — the step-up dialog and the phone thumb bar.
- **Action lift** (`box-shadow: 0 1px 0 rgb(72 85 80 / 0.12), 0 6px 16px -8px rgb(120 160 40 / 0.55)`): Under the lime action button only.

### Named Rules
**The Two Heights Rule.** Content rests (card); overlays float (raised). Nothing else gets its own elevation.

## Shapes

Soft, friendly corners scaled to the object: 10px for small controls (field toggle, skip link), 14px for buttons, inputs, code cells, notices and the name-plate tile, 22px for cards, the dialog and the thumb bar, and full pills for chips, tracks and the trust mark. Icon tiles, the welcome seal and the switch thumb are true circles. Borders appear only where a control needs a visible boundary (1.5px field outline) or as a hairline row divider. Icons are an authored set on a 24px grid, 1.75 stroke, round caps and joins, currentColor.

## Components

### Buttons
Tactile and plain: a 48px-tall rounded block that presses in.
- **Shape:** gently rounded (14px), min height 48px, 0 24px padding, Poppins 600 1rem.
- **Action (primary):** lime fill, deep-green label, action-lift shadow. Hover (pointer devices only) to lime-strong; active scales to 0.98. One per screen.
- **Disabled action:** off-white fill, muted grey-green label, 1.5px hairline inset; no lime.
- **Quiet:** sage-leaf fill, deep label; hover to a slightly deeper sage. Used for secondary actions (copy, sign out).
- **Plain:** text-only, underlined (1px, 2px on hover), 500 weight, 44px tall, left aligned; for "Change account", "Send a new code".
- **Pending:** a 18px currentColor spinner precedes the label; `aria-busy`.
- **Focus (all):** 3px deep-green outline, 3px offset (lime on the deep rail).

### Chips
- **Trust pill:** white, card shadow, 32px tall, caption 500, UniVarse mark at 18px.
- **Status:** pill, caption 600; "on" is lime-wash/deep, "off" or "not in plan" is sage-leaf/muted.

### Cards / Containers
- **Corner Style:** 22px.
- **Background:** white on the off-white ground.
- **Shadow Strategy:** card rest (see Elevation).
- **Border:** none.
- **Internal Padding:** 24px, 32px from 640px up.

### Inputs / Fields
- **Style:** white, 1.5px field-outline border, 14px corners, 52px tall, 16px text; label above (500), hint below (caption, muted).
- **Focus:** border turns deep green with a 3px deep-green ring at 22% opacity.
- **Error:** border turns danger; message below with an alert icon, linked by `aria-describedby`.
- **Password:** 44px show/hide toggle inside the right edge, sage hover.

### Navigation
- **Phone thumb bar:** floating white bar, 22px corners, raised shadow; items are icon over 12px label, 52px tall, 16px corners. Current item is a lime block with deep label.
- **Desktop rail:** deep-green column, 248px; items 48px tall with icon and 15px label in rail-mist; hover a faint white wash; current item lime with deep label.
- **Name plate:** 40px deep tile with lime initials, name (600) and number (caption, tabular), then a quiet sign-out button. Under 480px only the initials remain.

### Code Field (signature)
One real input drawn as six fixed one-digit cells (4:5 aspect, 8px gaps, max 360px). Empty cells are off-white with a field outline; filled cells turn white; the active cell gets a 2px deep inset, a soft deep ring and a blinking caret. Invalid turns every cell's outline danger. Paste, autofill (`one-time-code`) and screen readers all go through the hidden input.

### Expiry Bar (signature)
A 6px sage-leaf track with a deep-green fill whose length is the exact time left, draining linearly; a clock icon and plain words ("Valid for 15 more minutes") always accompany it. Under reduced motion the bar stops animating; the words remain.

### Step Strip
A row of 4px pill bars with caption labels beneath; done and current bars are deep green, the current label goes deep and 600. Each flow keeps one card frame and the strip shows the stage.

### Notices
Tinted panel (14px corners, 16px padding) with an 18px icon; danger notices are `role="alert"` and carry a "Support reference" line. No coloured side stripe.

### Icon Tiles and Moments
Round 44px lime-wash tiles carry a deep icon beside headings and list rows. Completion moments use a 64px lime-wash mark (20px corners) or an 88px lime-wash seal with an inner white ring, popping in with the ease-out curve.

### Switch
A 52×30 pill track with a 22px thumb. Off: sage-leaf track, field-outline inset, white thumb. On: lime track, deep inset, deep thumb slid 22px. Paired with an "On"/"Off" word.

### A Suspended Institution (spec 0037)
The sign-in shell, unchanged: the institution's name leads, in its own colour. The panel's card holds a pause mark in the institution's colour (`auth__paused-mark`), "Temporarily unavailable", the fixed message ("Please contact your ICT unit"), and a reassurance under a hairline that nothing is lost. No form, no retry: there's nothing to do here but ask the ICT unit. The workspace sends a suspended institution's visitors here, never to the error page. No logo: the logo is a request too, and every request there is refused.

### Notices from UniVarse (spec 0037)
A calm strip, not an alarm, at the top of the sign-in shell (maintenance) and of the workspace's content: maintenance on the info wash with a clock, announcements and release notes on sage with a megaphone, in a white icon tile. The kind leads as a small word ("Planned maintenance", "From UniVarse", "What's new"), then the title, the window in Nigerian time, and the message as plain text with its line breaks; long words and links wrap. Signed in, each has a 44 px dismiss button named for its title.

### Service Status (spec 0037)
Above any notice, an incident affecting the institution: the warning wash with an alert while open, the success wash with a check once resolved (it stays a day). The status leads in words ("Investigating", "Cause found, fixing", "Fixed, watching", "Resolved") with when it was last updated, then the title and the latest public update as plain text. Everyone sees it; it isn't dismissible.

### Closing (spec 0038)
While an institution is leaving, a strip on the warning wash with a clock leads every page, above any incident or notice: "UniVarse closes for {institution} at the end of {day}", then a line on what happens. Once archived, the sign-in shell shows the institution's name and a card headed "This account has closed": a single-bar mark (not the pause's two: it isn't coming back on its own), the fixed message and where to ask. No form. IT Admins' strip ends with a link to Data export.

### Data Export (spec 0038)
The IT Admin's own page, behind step-up like Products. One card asks: an archive icon tile beside three plain facts (what's in it, the passphrase, the 7 days), and the one lime action, "Prepare an export"; while one is being prepared, or within the day, the action gives way to a line saying when. Asking turns the card into the passphrase moment: a key tile, a focused heading, the passphrase in the recovery codes' tray as six groups of five (three columns on a phone, six from 640px), a quiet copy button, and "Done" waiting on a promise to keep it. The list card shows each export with a status chip (Preparing on the info wash, Ready on lime-wash, Didn't finish on the danger wash, Deleted on sage), its size and counts, when it's kept until, the SHA-256 behind a disclosure, and a quiet Download. The closing banner gives IT Admins a link here.

### The Structure Page (spec 0042)
The institution's org tree, drawn as its own organisation chart (Operate; the owner chose the chart over columns and a directory list). Every change is made in a panel beside the chart, never on the chart itself.
- **Trunk:** the institution as one full-width card in deep green (the rail's colour, off-white text): "the institution leads". Below it, its units hang as **branches** in columns of at least 232px.
- **Connectors:** 1.5px field-outline lines. A spine from the trunk runs to each row's rail; each branch has a 16px stub down from its rail; units inside a branch hang on an indented stem with a 10px elbow into each card. On a phone the branches stack and hang from one spine.
- **Unit card:** white, 14px corners, card-rest shadow. Name (600), then type and code (tabular). A fold row under a hairline ("2 units", with a chevron). **Selected** is a 2px deep inset ring with the raised shadow, never lime. **Inactive** keeps the card with a sage "Inactive" chip (pause icon); **archived** is off-white with a dashed field-outline edge and a dashed chip (archive icon). A unit that no longer fits its parent's rules carries a warning-wash chip (alert icon).
- **Dragging (desktop pointers):** where a unit may go keeps a deep ring, everything else steps back to 42% opacity, the card under the pointer turns sage. A drop opens the move form; nothing moves on the drop. The drag's hint ("Drop it on the unit it should sit under…") floats as a deep-green pill at the foot of the window, out of the layout: a drag's start must never shift the chart, or the browser cancels it.
- **Panel:** a white card, 22px corners, sticky below the workspace's top bar from 1100px; under 1100px it takes the chart's place (and the toolbar steps aside) with "Back to the structure". Breadcrumb (44px links, drawn chevrons), the unit's name at headline size, its type and a code chip, facts in two columns, then two action groups of quiet buttons: changes (edit, add inside, move, new code), and its status (deactivate, reactivate, archive) under a hairline. History is a disclosure of rows: day, what changed, by whom, the reason.
- **Forms in the panel:** one task at a time; its submit is the page's one lime action (the toolbar's "Add a unit" drops to quiet meanwhile). Every change has "Takes effect", a date field that never accepts a later day. The move form lists the units it may go under as a findable radio list (a search only past six), and says how many units move with it and that roles on the old parent stop covering it.
- **As at a day:** the toolbar's date field; the chart shows that day's structure under an info notice, with nothing to change.
- **Unit types page:** one card listing each type (name, kind, units, "May hold …"), each editable in place (name, a checkbox grid of what it may hold, an archive switch).
- **Fields added to the set:** a select drawn as the field with the set's chevron, and a text area at the field's type size.
- **Sticky under the top bar:** the panel's offset is the top bar's own height token (`--ws-top-h`, 68px on a phone, 80px from 900px) plus 16px, never a hard-coded number.
- **Leadership and Staff (spec 0044):** under the unit's facts, for those who may see its staff. Plain rows under a hairline: the office (muted) and its holder (a link; "Acting" before an acting one), a vacancy in a dashed chip; then the first 8 staff with their rank and "See them all in Staff". Not shown as at a past day.

### Imports (spec 0043)
Bringing records in from a spreadsheet (Operate; the owner chose the bridge over a growing page and a checklist of stages). The page follows the import's state under the workspace's step strip (Upload · Match columns · Check · Add).
- **Start:** two cards side by side from 900px. "Start from the UniVarse template" (a quiet download button and an underlined "Just the headings, as CSV") and the drop zone: a white card with a 1.5px dashed field-outline inset 10px; a drag over it turns the outline deep and the card lime-wash; focus is the deep 2px outline. "Choose a file" is the page's one lime action. Upload progress is a deep bar on deep-soft (scaled, never a width animation), then words: "Checking the file for viruses…".
- **The bridge (signature):** the file's columns on the left (about 4/12), UniVarse's fields on the right (about 5/12), and 1.5px field-outline connector lines between them, each turning at its own place in the gap. A column chip is white with a deep-soft letter tile (A, B…), its heading (600) and up to three sample values (muted, one line). A column left out has no line, no card ground, a dashed outline and "Left out" in italic; past twelve, the unused ones fold under "N more columns, left out". A field card says "Needed" or "Optional" and holds a select of the columns: the select is the control (and all a phone shows, with no lines). Hovering a chip or focusing a field draws its line and both ends deep (2px ring). "When a row has no type" sits apart on the sage ground in a hairline frame; "Check these rows" is the lime action at the bottom right.
- **Recognised template:** a success notice says UniVarse matched its own template, with "Match them yourself" as a text link.
- **Check:** filter pills (count in tabular figures, then the outcome; the chosen one is deep with white text, never lime), then the rows in a white card: row number, the unit (name in 600, code in a deep-soft chip), its type and where it came from, the outcome as a pill (lime-wash new, deep-soft already there or skipped, danger-wash can't import) with each reason below it. On a phone the rows stack (number in a column, the rest beside it), never scrolling sideways. The add card sits sticky beside it from 1100px: "N units to add", the counts in a sentence, the rows-to-fix download (underlined), the choice to leave rows in error out, the "They're part of the structure from" date (today or earlier), and the lime "Add N units", held until the rows in error are left out.
- **Done:** a lime-wash tile with a tick, "N units added" at headline size, the day they take effect, the lime "See them in the Structure" and "Import another file".
- **Staff (spec 0044):** the same steps. The staff bridge groups its fields (who, contact, where, grading, employment, offices) and asks whether names come as parts or one column. Above the check, white cards hold what keeps the add back: **values to match** (each value as written in quotes, its row count, a select of the institution's entries or "Leave it empty"; a suggested rank already chosen) and **names to confirm** (the proposed splits in a small table, "All N splits are right", quiet while values wait). The lime "Add N staff" is held while either waits. A batched commit shows a deep bar and "N of M batches done". Done says nobody has been emailed yet and links to the not-invited list.

### Staff (spec 0044)
The Registry's staff workspace, which is also the HODs' and Deans' staff directory (Operate; the owner chose "the desk first" over a directory-first list and a timeline-first page). What a person may see decides what's drawn: a viewer gets the roll and nothing to manage.
- **The desk:** up to three white cards in a row (each at least 300px, stacking on a phone): "Email changes to approve", "Terms ending in 60 days", "Not invited yet". Each has its title with a count pill (tabular), one line on why it matters, up to three rows of its people under hairlines (the name as a link, then the number and what's due, muted), and a link with an arrow at its foot to the whole worklist. A card with nothing waiting is left out; with nothing at all, one calm line ("Nothing is waiting on you"). Never a row of big numbers.
- **The roll:** the search field with a search icon, then selects (unit, category, rank, service; a manager's exact status and a "Not invited yet" checkbox) in a white card; on a phone they fold behind a "Filters" button. The table in a white card: name (a link, 600) over the staff number (tabular, muted), unit, rank ("Not set" muted), the service chip, and a manager's account column. On a phone each row restacks as a block. Service chips: in service lime-wash with a tick, away deep-soft with a pause, separated outlined in the field border.
- **Choosing and inviting:** a manager's checkbox column; a chosen row turns sage. The bar above the table says how many can be invited; "Invite N people" becomes the page's lime (the toolbar's "Import staff" drops to quiet), a step-up, then a success notice in words.
- **The head:** the page title and lede, then quiet links (Offices, Governance bodies, a cataloguer's Staff settings) and a manager's lime "Import staff".
- **A staff member's page:** a white header card: an initials tile on deep-soft, the full name at headline size, the number, the service chip and the exact status, the account's state and holds. Then cards: Record (facts in two columns; contact details for a manager only), Units (primary first), Offices as lanes, Governance bodies, a grantor's Roles (each grant with a source chip: direct, from an office), and a manager's History as a disclosure. A manager's actions are quiet buttons under the header; each opens one task frame (its heading takes focus; its submit is the lime).
- **Term lanes (signature):** a lane per office and unit: its label column (office in 600, the place muted, "Vacant today" in a dashed chip, an appointer's plain buttons), then a track over a month axis from 120 days back to 240 ahead. Today is a 2px deep line; the next 60 days are a deep-soft band. A term is a deep-green bar (off-white text), an acting term lime-wash with a 1.5px deep edge, a cover on a second row of the same lane, an ended term deep-soft and muted; a term ending inside the band says "ends soon" in its dates (no stripe: lime stays on what can be pressed). A bar running past the window's edge loses its rounded corners on that side. A vacant lane's track is hatched in off-white. Under 760px the axis goes and each bar reads as a line of text: who, then the dates.
- **Offices:** pills (every office, vacant, ending in 60 days; the chosen one deep) and filters by office and by unit (a unit with the units under it; on a phone the two selects stack full width), the lanes in a white card, a key under them. "Appoint someone" is the lime until a form opens; changes to a term open a panel under the lanes, never on a bar.
- **Lists of a few** (governance bodies, a body's members, email changes): plain rows in a white card, quiet actions at the right; approving a change is quiet, since the screen asks for a choice between two.
- **Staff settings:** a card per catalogue (categories, cadres with their ranks, grades, kinds of employment, statuses), each entry in place with its own small form; offices last, with their role chosen from the roles that grant no roles.

### Programmes (spec 0047)
The Registry's academic catalogue, read by Deans, HODs, coordinators and lecturers within their part (Operate; the owner chose "the desk first", Registry on a desktop first, with the ladder borrowed for a programme's page). The desk, rows, chips and task frames are Staff's, shared (`worklist.css`, `task.tsx`).
- **The desk:** Staff's cards: "Accreditation ending" (within 180 days, or ended) and "Active, none recorded", each with up to three programmes (the award and name as a link, then the regulator and its date, muted) and a link to the list filtered to them. Only someone who can record accreditation sees it; a card with nothing waiting is left out, and with nothing at all, the calm line.
- **The list:** the search field and selects (owner, qualification, study mode, status) in a white card, folding behind "Filters" on a phone, then the table: the name as a link over the award (muted), the code chip, the owner, mode and duration, a status chip, and a chip per regulator. A filtered address keeps its filters (names and codes aren't personal data).
- **Standing chips:** a word and an icon, the colour third: full on lime-wash with a tick, interim, approved to run and not yet in force on deep-soft, expired, denied and withdrawn on the danger wash, none recorded outlined with a dashed field border. Status chips: active lime-wash, planned and phasing out deep-soft, closed outlined.
- **A programme's page:** a white header card: the name at headline size, the award under it (muted), chips (code, status, mode, duration), the owner and the participating units, and a manager's quiet buttons, each opening one task frame. Then two columns (one under 1100px): the ladder in the wider; Durations (facts in two columns), Accreditation, the coordinator and options in the narrower. History is a disclosure in a card across the foot.
- **The ladder (signature):** a 4px deep-green rail from the first level up to a lime-wash graduation circle. Each level is a rung, a deep 4px bar across the rail, with its label (600, tabular) and dashed hairlines between rungs. An entry route arrives at its rung from the right as a pill (lime-wash, 1.5px deep edge, a small deep arrowhead pointing at the rail): the mode in 600 and what's left from there, muted. A screen reader reads an ordered list of levels, highest first, each with its routes in words. On a phone a rung's routes drop under its label.
- **Beyond this programme:** an ND programme's HND links sit under the ladder in an off-white panel with a field-border edge, titled "Beyond this programme" and "Another programme, not a level of this one": "Leads to" and "Comes from" rows with the other programme as a link. Never a rung.
- **Academic settings:** a card per list (qualifications, entry modes, course levels, course tags, teaching subjects) in an auto-filling grid of cards at least 460px wide, each with a line on what it's for, plain rows, and a quiet "Add" and "Change" for those who can edit; the form opens in its card.
- **The programme import:** the Imports pages' bridge and values to match, with the programme's fields grouped as a planning list reads (the programme, who owns it, how long it takes, the ways in) and a select for a row with no study mode.

### Courses and equivalences (spec 0047 PR D2)
The same catalogue language as Programmes (`catalogue.css`, `courses.css`): the Registry's, read by everyone who reads courses.
- **Courses:** the list as the programme list: the code chip then the title as one link, units (tabular), level over the usual semester (muted), the owner, and a hairline-outlined chip per tag; a retired course's title muted with a "Retired" status chip. "Equivalences" (quiet, with the swap icon), "Import courses" (quiet) and "Add a course" (lime) in the head. Above the list, when something waits, the desk's "Equivalences to decide" card alone.
- **A course's page:** the programme page's header card (code chip and title at headline size; status, units, level and semester chips; the owner), then two columns: Equivalences (each in words, with its status chip) with "Propose one" for a proposer, and the course's facts (the code and whether it's fixed, tags, contact hours as stated). History is the disclosure across the foot.
- **An equivalence (the owner's Option 1, two people):** the header card holds its two sides side by side, each a hairline panel with its courses (code chip and title as links, units and owner muted) and its units in all, joined by a 44px deep-soft disc holding the swap icon (both ways) or an arrow (one way); on a phone they stack and the disc turns. Under them, the pair in words and any difference in units. Then the trail: each proposal as two steps on a hairline rail, "Proposed" and the person, what was asked, when and why; then "Approved", "Turned down" or "Withdrawn" and the person, or "Waiting for someone else's decision". A deep dot marks a step, a success dot an approval, a muted dot a turn-down. The terms (applies from, ends from, for which programmes, which body decided and its reference) sit in the side card.
- **The lists:** pill tabs that are links, the current one filled deep green with white text; each person sees only the tabs that can hold something for them. A row is the pair in words as a link, its status chip (words and an icon), and when and for whom it applies, muted.
- **Proposing one:** two side panels, each with its chosen courses (a remove button per course, 44px) and a search; a found course is added with a quiet "Add CSC 101"; the units in all under each side. "One way only" is a checkbox; the session a select; programmes are found and added the same way. Several courses on both sides shows a notice and keeps "Propose it" disabled.
- **The unit page:** under Leadership and Staff, "Programmes" and "Courses" in the same plain rows, up to eight each, with a link to the list filtered to the unit.
- **The course import:** the programme import's bridge and values to match, grouped as a course list reads (the course, who owns it, where it sits); a struck-through question card with two answers ("Yes, retired courses" in lime, "No, add them as any other" quiet); at the end, "Import another sheet from this file" naming the next sheet.

### The Calendar (spec 0049 PR C)
A session drawn as its year (Operate; the owner chose the year ribbon over a setup track and a printed-calendar list, after seeing all three drawn as screens). Registry first, on a desktop; everyone reads it.
- **The ribbon (signature):** one white card over a month axis (the first of each month ticked; January carries its year on a second line, in deep 600; on a ribbon under 560px wide, single letters). Faint month gridlines on the off-white track. Today is a 2px deep line with a deep "Today" pill on the axis.
- **Periods:** bands on their own row, semesters in sage, special periods in lime-wash on the rows below when they overlap a semester; a running semester carries a 2px deep inset. Each band says its name and days in words, the days ending in an ellipsis when they don't fit.
- **Windows:** grouped by period (a heading with its days), then "Across the session". Each window is a lane: its name (600) and its dates and state in words in the label column, and a bar on the track. Upcoming is lime-wash with a 1.5px deep inset; open is deep green with off-white text and a lime dot; closed is sage with muted text. A bar too narrow for its words shows its colour alone (the label carries the words); its accessible name always says the window, its state, its dates and its overrides. The selected bar lifts with the raised shadow and a 2px deep ring, never lime; its overrides draw as 6px pill bars under it.
- **The panel:** beside the ribbon from 1440px (sticky under the top bar), under it below that, the address carrying `?window=` and the page scrolling to it. The window's name, its state and period chips, its opening and closing in Lagos time, quiet actions (change its times, close it now, delete while upcoming), overrides as plain rows (scope, times, a state chip, the reason for the Registry), "Which times apply" in an off-white well with a programme finder and the answer in words (the times, what decided, and why the others didn't count), and History as a disclosure. With no window chosen, the panel lists the periods.
- **On a phone** the axis and today line go: the bands stack full width and each window's bar becomes a 44px row under its label.
- **The overview:** the active session's ribbon in a card, "Open now" and "Opening next" side by side, then the sessions (status chips: active lime-wash, draft outlined, completed and archived sage).
- **Finders:** a search field whose results are 44px buttons that say whether they're chosen (`aria-pressed`, a 2px deep inset).

### The Rollover Wizard (spec 0049 PR C2)
The Registrar's move into the next session, in the Calendar's language.
- **Rollover:** a white card that either leads to the run under way (the lime "Open the rollover to …") or starts a dry run ("Roll over to", prefilled with the next session, and the lime "Make a dry run"); the runs below as plain rows with status chips (a dry run outlined, waiting and running on lime-wash with a deep edge, done lime-wash, stopped or failed on the danger wash, cancelled sage).
- **A run:** the title says "From to To" at display size; the workspace's step strip (Dry run · Prepare · Review · Activate · Done) follows its status.
- **The dry run, read first:** the new session drawn on the ribbon (still: its bars are text), three facts in words (the session, its periods, its windows), what isn't copied on an off-white well with each reason in words, the structure report, and last the activation's facts with the lime "Confirm the rollover" and a plain "Cancel".
- **Checks and steps:** a 22px ring before each line, ticked on lime-wash with a deep edge when it holds or is done, open when it warns or waits, the danger wash when it stopped.
- **Following the worker:** a spinner and one line ("Working through the steps"), announced once; the page reads the run again every two seconds.
- **The pause:** "Review To, then activate it" with a quiet "Review To" (the session's own page), what activating does now, and the lime "Activate To".

### Settings (spec 0050)
The home of what the institution configures (Operate). To be scanned: the value first, the form only on asking.
- **A group** is one white card (Signing in, Files, Course registration); its settings are rows parted by a hairline, never cards in a card.
- **A setting:** its name (600), a status chip (Default sage, Custom lime-wash), a quiet "Change" at the right; then its value as a figure at the extra-large size with its unit muted beside it, a range also on the 6px band, a table of limits as a table; a line of help; last, muted, who set it and who may.
- **Its form** opens in the row, one at a time on the page, so the page has one lime button. A form with unsaved changes isn't closed for another: it says to save or cancel first. Focus moves to the first field on opening and back to "Change" on closing.
- **Kinds:** number, range, choice and switch (both as radio rows, the default marked), limits (a group of fields per row). Each field's hint says what it allows and its default. A new key needs no new design.
- **Storage** sits with Files: used of the limit, on the same band, "Full" as a waiting chip. No control: the limit is UniVarse's.
- **Payment connections** (its own page): every provider in one card, connected or not, as setting rows. A connected one lists its fields as name over value; a secret is never dots or part of a key, only a lock and "Set on 31 December 2026 by Ada Obi". Its form starts with what to ask the provider for. Removing is asked again in the row.
- **Email and SMS** (its own page): the name on emails is shown as people meet it, one line of an inbox on an off-white well, which follows the choice as it's made. An address waiting for its code has a well of its own under the one in use, with the code's cells; its button is lime only while no form is open.
- **Branding** (its own page): the colour is shown as people meet it, a band like the top of the menu with the logo and short name, which follows the choice as it's typed; its hint says in words whether text can be read on it. A picked logo is described, and drawn only once it's saved.
- **The letterhead** is drawn to scale by the shared `Letterhead` component: the top of an A4 sheet on a sage desk, its foot cut off, dark ink on white with the institution's colour for its rules only. On a phone the sheet keeps a readable width and scrolls in its own frame. It follows the form as it's typed. Its chip says "Version 3, in use" (lime-wash) or "Changes to publish" (waiting), and a sentence says what changed. "Publish version 4" is asked again in the row. Published versions open in place under it.
- **Setup checklist** (its own page): one card, "7 of 11 done" with the 6px band, then a row for each item: a filled deep tick or an empty ring, what's there or what to do, and Done / To do / Not checked in words. The whole row opens the page it's done on; for someone who can't open that page it's plain text. **Home** has it as one short card, with the next thing to do, until everything is done.
- **On their own pages:** the other places to configure, as list rows with an icon tile, what each holds and who changes it.

### Step-up Dialog
Native dialog, max 440px, 22px corners, raised shadow, 24px padding; backdrop deep at 55%. Rises 16px and fades in over 280ms.

## Do's and Don'ts

### Do:
- **Do** put the institution's name at display size above or beside the task card, and UniVarse only in the trust pill or the rail foot.
- **Do** give every screen exactly one lime action, with a deep-green label.
- **Do** use lime-wash, not lime, for done, on and icon-tile states.
- **Do** keep every touch target at 48px (44px minimum for plain and icon controls).
- **Do** pair every status colour with words and an icon; give every error notice a support reference.
- **Do** use the ease-out curve (cubic-bezier(0.16, 1, 0.3, 1)) at 140–280ms for state changes, and honour reduced motion.
- **Do** show time limits as the expiry bar plus words, never a countdown alone.

### Don't:
- **Don't** use lime as text, an icon or a focus ring on a light surface (1.37:1 on white).
- **Don't** put a border on cards or a zero-offset glow on anything.
- **Don't** set any input text below 16px.
- **Don't** fake an institution crest or let UniVarse out-scale the institution's name.
- **Don't** use jargon ("MFA", "TOTP", "tenant") in user-facing copy.
- **Don't** use colour alone to carry status.
