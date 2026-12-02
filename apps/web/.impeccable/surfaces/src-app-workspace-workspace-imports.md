---
version: 1
slug: "src-app-workspace-workspace-imports"
primary_target: "src/app/(workspace)/workspace/imports"
related_targets: ["src/app/(workspace)/workspace/structure"]
---

# Surface brief: Imports (the import flow) and "Import units" on the Structure page

Scope: spec 0043, P2-S2 PR B: the Imports page (the person's imports, "New import"), one import's flow (template and upload, map columns, check, add), and the "Import units" button on the Structure page that starts it. Mode: **Operate**. Inherits the workspace's world (DESIGN.md, "The Friendly Front Desk"); no new identity.

Audience and job (owner, 2026-12-02): **the Registrar or the IT Admin on a desktop**, loading the institution's units once at set-up and occasionally after. The owner wants a UniVarse template for them to fill in instead of a random messy sheet: a generated Excel file (a Units sheet with the institution's types as a drop-down, and a how-to sheet). A filled-in template is recognised and skips the mapping. Messy sheets are still handled through the mapping.

## Direction contract

THESIS: An import is a bridge from the institution's file to UniVarse's fields, drawn as the Structure page's own connector lines. Every column visibly lands somewhere or is left out on purpose. It refuses the generic upload-then-table wizard, where mapping is a stack of unlabeled dropdowns.

OWN-WORLD: Sage ground, white cards, deep-green ink. File columns are white chips carrying three sample values. UniVarse fields are white cards marked required or optional. 1.5px field-outline connector lines join a chip to its field: solid when mapped, absent when left out. Lime appears only on the one pressable action of the moment. The steps show on the workspace’s own step strip (Upload · Match columns · Check · Add).

STORY: The Registrar downloads the UniVarse template, fills it in and uploads it. UniVarse says it recognised its own template, skips the bridge and shows the check. With a messy sheet instead, they see their columns joined to UniVarse's fields with the matches already guessed, fix one line, check, read the counts and every row's outcome, step up and add the units. They then go to see them on the Structure page.

FIRST VIEWPORT: Desktop (≥ 1100px):
- The title "Import units" with the steps strip beside it.
- On the Upload step, two cards side by side: "Start from the UniVarse template" (download) and the drop zone.
- On the Map step, the bridge fills the width: file columns on the left (about 4/12), the lines in the middle (about 3/12), UniVarse's fields on the right (about 5/12). The layout choice (list or levels) and the sheet and header-row controls sit above it; the lime "Check these rows" sits bottom right.

Phone: the steps strip wraps. The bridge becomes a list where each field shows its chosen column as a select, with no lines.

FORM: the mapping bridge, index 3 of the seven ranked structures (dealt 5, 3, 7; the owner locked the bridge over the roll and the checklist), seed key 2c12fa0b.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved

- Past about 12 file columns, the unmapped ones collapse under "N more columns, left out". The lines stay drawn only for mapped columns.
