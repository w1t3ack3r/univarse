// Spec 0043 Q7–Q9, Q13 (P2-S2): the org-units importer's plan, as a pure function. Given the file's rows, the person's
// mapping and the tree as it is, it decides each row's outcome (a unit to create, one already there, a row skipped, a
// row in error) and the units to create, parents first. The engine writes nothing the plan didn't decide, and the plan
// changes nothing that exists: a match is "already there", whatever differs is a warning (Q9).
import { applyCleanups, applyValueMap, cellValue, collapseSpaces, isNoneMarker, splitNameCode, type Cleanup, type SourceRow, type ValueMapEntry } from './cells.js';
import { codeProblem, depthBelowRoot, mayContain, ORG_LIMITS, type TypeRef, type UnitState } from '../org/tree.js';

/** Where a field's value comes from, and how it's cleaned (Q6). */
export interface FieldMap {
  /** The column, 0-based. */
  readonly column: number;
  readonly cleanups?: readonly Cleanup[];
  readonly values?: readonly ValueMapEntry[];
}

/** A level column (Q7): one unit per cell, under the cell to its left. */
export interface LevelMap {
  readonly name: FieldMap;
  /** Its own code column; otherwise, with `codeInName`, the code in the cell's last brackets ("Name (CODE)"). */
  readonly code?: FieldMap;
  readonly codeInName?: boolean;
  /** The type a unit at this level takes unless its name or the type column says otherwise (Q8). */
  readonly typeId: string;
}

export type OrgLayout =
  | {
      readonly kind: 'list';
      readonly name: FieldMap;
      readonly code?: FieldMap;
      /** The parent, by its code or its name; empty means the institution itself. */
      readonly parent?: FieldMap;
      readonly type?: FieldMap;
      readonly description?: FieldMap;
      /** The type a unit takes when neither a type column nor its name gives one; without it, such a row is in error. */
      readonly defaultTypeId?: string;
    }
  | {
      readonly kind: 'levels';
      readonly levels: readonly LevelMap[];
      /** The deepest unit's type, when given. */
      readonly type?: FieldMap;
      readonly description?: FieldMap;
      /** A blank level cell repeats the one above (a none marker never does). */
      readonly fillDown?: boolean;
    };

export interface PlanType extends TypeRef {
  readonly key: string;
  readonly name: string;
}

export interface PlanUnit {
  readonly id: string;
  readonly parentId: string | null;
  readonly path: string;
  readonly name: string;
  readonly code: string | null;
  readonly typeId: string | null;
  readonly state: UnitState;
}

export interface OrgSnapshot {
  readonly units: readonly PlanUnit[];
  /** Every code the institution has used, current or not, and the unit it belongs to (Q8 of spec 0042). */
  readonly codes: ReadonlyMap<string, string>;
  readonly types: readonly PlanType[];
}

export type TypeSource = 'column' | 'name' | 'level' | 'default';

/** A unit the import will create. `parent` is a unit that exists, or another planned unit by its `ref`. */
export interface PlannedUnit {
  readonly ref: string;
  readonly name: string;
  readonly code: string | null;
  readonly typeId: string;
  readonly typeFrom: TypeSource;
  readonly description: string | null;
  readonly parent: { readonly unitId: string } | { readonly ref: string };
  /** The first row that names it. */
  readonly row: number;
}

export interface RowNote {
  readonly code: string;
  /** What the person needs to read it: UniVarse's own name for a unit, say. Data, never logged. */
  readonly detail?: string;
}

export type RowOutcome = 'create' | 'exists' | 'skipped' | 'error';

export interface RowPlan {
  readonly n: number;
  readonly outcome: RowOutcome;
  /** The units this row adds (a levels row may add its faculty too). */
  readonly creates: readonly string[];
  /** The unit the row's own unit matched, when it's already there. */
  readonly existingId: string | null;
  /** The row's own unit, as it would be written. */
  readonly unit: { readonly name: string; readonly code: string | null; readonly typeId: string | null; readonly typeFrom: TypeSource | null } | null;
  readonly errors: readonly RowNote[];
  readonly warnings: readonly RowNote[];
}

export interface OrgPlan {
  readonly rows: readonly RowPlan[];
  /** Parents before children. Units in error, and those under them, are left out (Q10's skip). */
  readonly creates: readonly PlannedUnit[];
  readonly counts: { readonly rows: number; readonly create: number; readonly exists: number; readonly skipped: number; readonly errors: number };
}

export interface PlanOptions {
  /** Q13: whether the person may add units under this existing unit (the ORG_UNIT scope). */
  readonly inScope: (unitId: string) => boolean;
}

const nameKey = (v: string) => collapseSpaces(v).toLowerCase();

/** A field's value: `none` when the cell holds a none marker or a value map empties it; null when blank. */
function field(row: SourceRow, f: FieldMap | undefined): { value: string | null; none: boolean } {
  if (!f) return { value: null, none: false };
  const raw = row.cells[f.column];
  if (isNoneMarker(raw)) return { value: null, none: true };
  const v = cellValue(raw);
  if (v === null) return { value: null, none: false };
  const cleaned = applyCleanups(v, f.cleanups ?? ['collapse_spaces']);
  const mapped = applyValueMap(cleaned, f.values ?? []);
  return mapped === null ? { value: null, none: true } : { value: mapped, none: false };
}

/** Q8: a type named in a cell, by its name or its key, ignoring case and spacing. */
function typeByWord(types: readonly PlanType[], word: string): PlanType | null {
  const k = nameKey(word);
  return types.find((t) => nameKey(t.name) === k || t.key === k.replace(/\s+/g, '_')) ?? null;
}

/** Q8: the type a name starts with ("Directorate of …", "Centre for …"), the longest type name first. */
export function typeFromName(types: readonly PlanType[], name: string): PlanType | null {
  const active = types.filter((t) => t.status === 'ACTIVE').sort((a, b) => b.name.length - a.name.length);
  const n = nameKey(name);
  return active.find((t) => new RegExp(`^${nameKey(t.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(of|for|in)\\b`).test(n)) ?? null;
}

interface Draft {
  ref: string;
  name: string;
  code: string | null;
  type: PlanType | null;
  typeFrom: TypeSource;
  description: string | null;
  parent: { unitId: string } | { ref: string };
  row: number;
  errors: RowNote[];
}

/** Q7–Q9: the plan. Pure: the same inputs give the same plan. */
export function planOrgImport(rows: readonly SourceRow[], layout: OrgLayout, tree: OrgSnapshot, opts: PlanOptions): OrgPlan {
  const root = tree.units.find((u) => u.parentId === null);
  if (!root) throw new Error('the tree has no root');
  const byId = new Map(tree.units.map((u) => [u.id, u]));
  const typeById = new Map(tree.types.map((t) => [t.id, t]));
  const childrenByName = new Map<string, PlanUnit[]>();
  for (const u of tree.units) {
    if (u.parentId === null) continue;
    const k = `${u.parentId}|${nameKey(u.name)}`;
    childrenByName.set(k, [...(childrenByName.get(k) ?? []), u]);
  }
  const drafts = new Map<string, Draft>();
  /** A planned unit's identity in the file: its parent and its code, or its parent and its name. */
  const draftKeys = new Map<string, string>();
  let next = 0;

  const out: { n: number; outcome: RowOutcome; creates: string[]; existingId: string | null; unit: RowPlan['unit']; errors: RowNote[]; warnings: RowNote[]; refs: string[] }[] = [];

  /** Finds or plans one unit under `parent`; returns where it lives, and notes what differs from UniVarse. */
  const place = (
    row: number,
    parent: { unitId: string } | { ref: string },
    name: string,
    code: string | null,
    type: { t: PlanType | null; from: TypeSource; error?: RowNote },
    description: string | null,
    warnings: RowNote[],
    creates: string[],
  ): { unitId: string } | { ref: string; errors: RowNote[] } => {
    // An existing unit, by a code it holds or once held.
    if (code !== null) {
      const id = tree.codes.get(code);
      const unit = id ? byId.get(id) : undefined;
      if (unit) {
        if (nameKey(unit.name) !== nameKey(name)) warnings.push({ code: 'import.org.exists_named', detail: unit.name });
        if ('unitId' in parent && unit.parentId !== parent.unitId) warnings.push({ code: 'import.org.exists_elsewhere', detail: byId.get(unit.parentId ?? '')?.name ?? '' });
        if ('ref' in parent) warnings.push({ code: 'import.org.exists_elsewhere', detail: byId.get(unit.parentId ?? '')?.name ?? '' });
        if (type.from === 'column' && type.t && unit.typeId !== type.t.id) warnings.push({ code: 'import.org.exists_typed', detail: typeById.get(unit.typeId ?? '')?.name ?? '' });
        if (unit.state === 'ARCHIVED') warnings.push({ code: 'import.org.exists_archived' });
        return { unitId: unit.id };
      }
    }
    // By its name under an existing parent.
    if ('unitId' in parent) {
      const same = childrenByName.get(`${parent.unitId}|${nameKey(name)}`) ?? [];
      const live = same.filter((u) => u.state !== 'ARCHIVED');
      const hit = live[0] ?? same[0];
      if (hit && (code === null || hit.code === null)) {
        if (hit.state === 'ARCHIVED') warnings.push({ code: 'import.org.exists_archived' });
        return { unitId: hit.id };
      }
    }
    // Already planned by an earlier row?
    const parentKey = 'unitId' in parent ? `u:${parent.unitId}` : `r:${parent.ref}`;
    const byCode = code !== null ? draftKeys.get(`code|${code}`) : undefined;
    const byName = draftKeys.get(`${parentKey}|${nameKey(name)}`);
    const seen = byCode ?? byName;
    if (seen) {
      const d = drafts.get(seen);
      if (d) {
        if (nameKey(d.name) !== nameKey(name) || (code !== null && d.code !== null && d.code !== code)) {
          return { ref: seen, errors: [{ code: 'import.org.code_twice', detail: d.name }] };
        }
        return { ref: seen, errors: [] };
      }
    }
    // A new unit.
    const errors: RowNote[] = [];
    if (type.error) errors.push(type.error);
    if (code !== null) {
      const p = codeProblem(code);
      if (p) errors.push({ code: p.code });
    }
    const ref = `u${String((next += 1))}`;
    drafts.set(ref, { ref, name, code, type: type.t, typeFrom: type.from, description, parent, row, errors });
    if (code !== null) draftKeys.set(`code|${code}`, ref);
    draftKeys.set(`${parentKey}|${nameKey(name)}`, ref);
    creates.push(ref);
    return { ref, errors };
  };

  const typeFor = (row: SourceRow, name: string, typeField: FieldMap | undefined, fallback: { id: string | undefined; from: TypeSource }): { t: PlanType | null; from: TypeSource; error?: RowNote } => {
    const named = field(row, typeField).value;
    if (named !== null) {
      const t = typeByWord(tree.types, named);
      return t ? { t, from: 'column' } : { t: null, from: 'column', error: { code: 'import.org.type_unknown', detail: named } };
    }
    const fromName = typeFromName(tree.types, name);
    if (fromName) return { t: fromName, from: 'name' };
    if (fallback.id === undefined) return { t: null, from: fallback.from, error: { code: 'import.org.type_missing' } };
    return { t: typeById.get(fallback.id) ?? null, from: fallback.from };
  };

  // ── The rows. A levels row names its parents itself; a list row names its parent, which may come later in the file.
  const fail = (n: number): (typeof out)[number] => ({ n, outcome: 'skipped', creates: [], existingId: null, unit: null, errors: [{ code: 'import.row.no_name' }], warnings: [], refs: [] });
  if (layout.kind === 'levels') {
    let above: (string | null)[] = [];
    for (const row of rows) {
      const warnings: RowNote[] = [];
      const creates: string[] = [];
      const description = field(row, layout.description).value;
      const cells = layout.levels.map((lv, i) => {
        const f = field(row, lv.name);
        if (f.value === null && !f.none && layout.fillDown !== false) return { value: above[i] ?? null, filled: true };
        return { value: f.value, filled: false };
      });
      // The row's own unit is its deepest cell written in the row itself; cells above it may repeat the row above.
      const own = cells.findLastIndex((c) => c.value !== null && !c.filled);
      if (own < 0) {
        out.push(fail(row.n));
        continue;
      }
      above = cells.map((c) => c.value);
      let parent: { unitId: string } | { ref: string } = { unitId: root.id };
      const errors: RowNote[] = [];
      let unit: RowPlan['unit'] = null;
      for (let i = 0; i <= own; i++) {
        const c = cells[i];
        const lv = layout.levels[i];
        if (!c || !lv || c.value === null) continue;
        let name = c.value;
        let code = field(row, lv.code).value;
        if (lv.codeInName) {
          const s = splitNameCode(name);
          name = s.name;
          code = code ?? s.code;
        }
        code = code === null ? null : code.toUpperCase();
        const type = typeFor(row, name, i === own ? layout.type : undefined, { id: lv.typeId, from: 'level' });
        const placed = place(row.n, parent, name, code, type, i === own ? description : null, i === own ? warnings : [], creates);
        if ('errors' in placed) errors.push(...placed.errors);
        parent = 'unitId' in placed ? { unitId: placed.unitId } : { ref: placed.ref };
        unit = { name, code, typeId: type.t?.id ?? null, typeFrom: type.from };
      }
      out.push({ n: row.n, outcome: 'unitId' in parent ? 'exists' : 'create', creates, existingId: 'unitId' in parent ? parent.unitId : null, unit, errors, warnings, refs: 'ref' in parent ? [parent.ref] : [] });
    }
  } else {
    interface ListRow {
      row: SourceRow;
      name: string;
      code: string | null;
      type: { t: PlanType | null; from: TypeSource; error?: RowNote };
      description: string | null;
      parentValue: string | null;
    }
    const list: (ListRow | null)[] = rows.map((row) => {
      const nameF = field(row, layout.name);
      if (nameF.value === null) return null;
      let name = nameF.value;
      let code = field(row, layout.code).value;
      if (!layout.code) {
        const s = splitNameCode(name);
        name = s.name;
        code = s.code;
      }
      code = code === null ? null : code.toUpperCase();
      return { row, name, code, type: typeFor(row, name, layout.type, { id: layout.defaultTypeId, from: 'default' }), description: field(row, layout.description).value, parentValue: field(row, layout.parent).value };
    });
    // A parent named in a cell: a row of the file by code, a unit by code, a row by name, then a unit by name.
    const resolveParent = (v: string): { row: number } | { unitId: string } | { error: RowNote } => {
      const code = v.toUpperCase().replace(/\s+/g, '');
      const rowByCode = list.findIndex((l) => l?.code === code);
      if (rowByCode >= 0) return { row: rowByCode };
      const unitByCode = tree.codes.get(code);
      if (unitByCode) return { unitId: unitByCode };
      const rowsByName = list.flatMap((l, i) => (l && nameKey(l.name) === nameKey(v) ? [i] : []));
      if (rowsByName.length === 1 && rowsByName[0] !== undefined) return { row: rowsByName[0] };
      const unitsByName = tree.units.filter((u) => nameKey(u.name) === nameKey(v) && u.state !== 'ARCHIVED');
      if (rowsByName.length === 0 && unitsByName.length === 1 && unitsByName[0]) return { unitId: unitsByName[0].id };
      return { error: { code: rowsByName.length + unitsByName.length > 1 ? 'import.org.parent_ambiguous' : 'import.org.parent_unknown', detail: v } };
    };
    // Each row once its parent is placed: parents first, wherever they are in the file.
    const done = new Map<number, (typeof out)[number]>();
    const placing = new Set<number>();
    const placeRow = (i: number): { unitId: string } | { ref: string } | null => {
      const prior = done.get(i);
      if (prior) return prior.outcome === 'skipped' ? null : prior.existingId ? { unitId: prior.existingId } : prior.refs[0] ? { ref: prior.refs[0] } : null;
      const l = list[i];
      const n = rows[i]?.n ?? 0;
      if (!l) {
        done.set(i, fail(n));
        return null;
      }
      const errors: RowNote[] = [];
      let parent: { unitId: string } | { ref: string } | null = { unitId: root.id };
      if (l.parentValue !== null) {
        const p = resolveParent(l.parentValue);
        if ('error' in p) {
          errors.push(p.error);
          parent = null;
        } else if ('unitId' in p) parent = { unitId: p.unitId };
        else if (p.row === i || placing.has(p.row)) {
          errors.push({ code: 'import.org.parent_cycle' });
          parent = null;
        } else {
          placing.add(i);
          parent = placeRow(p.row);
          placing.delete(i);
          if (!parent) errors.push({ code: 'import.org.parent_in_error', detail: l.parentValue });
        }
      }
      const warnings: RowNote[] = [];
      const creates: string[] = [];
      const unit = { name: l.name, code: l.code, typeId: l.type.t?.id ?? null, typeFrom: l.type.from };
      if (!parent) {
        done.set(i, { n, outcome: 'error', creates, existingId: null, unit, errors, warnings, refs: [] });
        return null;
      }
      const placed = place(n, parent, l.name, l.code, l.type, l.description, warnings, creates);
      if ('errors' in placed) errors.push(...placed.errors);
      const r = { n, outcome: ('unitId' in placed ? 'exists' : 'create') as RowOutcome, creates, existingId: 'unitId' in placed ? placed.unitId : null, unit, errors, warnings, refs: 'ref' in placed ? [placed.ref] : [] };
      done.set(i, r);
      return errors.length ? null : 'unitId' in placed ? { unitId: placed.unitId } : { ref: placed.ref };
    };
    rows.forEach((_, i) => placeRow(i));
    rows.forEach((_, i) => {
      const r = done.get(i);
      if (r) out.push(r);
    });
  }

  // ── Each planned unit against the tree's rules (Q8: as the Structure page checks them), parents first.
  const depthOf = new Map<string, number>();
  const anchorOf = new Map<string, string>();
  const failed = new Set<string>();
  const ordered: Draft[] = [];
  const visiting = new Set<string>();
  const visit = (d: Draft): void => {
    if (depthOf.has(d.ref) || failed.has(d.ref)) return;
    if (visiting.has(d.ref)) {
      d.errors.push({ code: 'import.org.parent_cycle' });
      failed.add(d.ref);
      return;
    }
    visiting.add(d.ref);
    let parentDepth: number;
    let parentType: PlanType | null;
    let parentActive: boolean;
    let anchor: string;
    if ('unitId' in d.parent) {
      const p = byId.get(d.parent.unitId);
      parentDepth = p ? depthBelowRoot(p.path) : 0;
      parentType = p?.typeId ? (typeById.get(p.typeId) ?? null) : null;
      parentActive = p?.state === 'ACTIVE';
      anchor = d.parent.unitId;
    } else {
      const p = drafts.get(d.parent.ref);
      if (!p) {
        d.errors.push({ code: 'import.org.parent_unknown' });
        failed.add(d.ref);
        visiting.delete(d.ref);
        return;
      }
      visit(p);
      if (failed.has(p.ref)) {
        d.errors.push({ code: 'import.org.parent_in_error', detail: p.name });
        failed.add(d.ref);
        visiting.delete(d.ref);
        return;
      }
      parentDepth = depthOf.get(p.ref) ?? 0;
      parentType = p.type;
      parentActive = true;
      anchor = anchorOf.get(p.ref) ?? root.id;
    }
    visiting.delete(d.ref);
    if (!d.type) {
      if (!d.errors.length) d.errors.push({ code: 'import.org.type_unknown' });
    } else if (d.type.status !== 'ACTIVE') d.errors.push({ code: 'org.unit.type_archived' });
    else if (!parentActive) d.errors.push({ code: 'org.unit.parent_not_active' });
    else if (!mayContain(parentType, d.type.id)) d.errors.push({ code: 'org.unit.type_not_allowed', detail: parentType?.name ?? '' });
    if (parentDepth + 1 > ORG_LIMITS.maxDepthBelowRoot) d.errors.push({ code: 'org.unit.too_deep' });
    if (!opts.inScope(anchor)) d.errors.push({ code: 'import.org.out_of_scope' });
    if (d.errors.length) {
      failed.add(d.ref);
      return;
    }
    depthOf.set(d.ref, parentDepth + 1);
    anchorOf.set(d.ref, anchor);
    ordered.push(d);
  };
  for (const d of drafts.values()) visit(d);

  // Q3 of spec 0042: the institution's limit, counted on what would exist after the import.
  const room = ORG_LIMITS.maxUnits - tree.units.length;
  for (const d of ordered.slice(Math.max(0, room))) {
    d.errors.push({ code: 'org.unit.too_many' });
    failed.add(d.ref);
  }
  const creates = ordered.filter((d) => !failed.has(d.ref));

  // ── Each row's outcome: an error in any unit it adds (or the unit it ends on) makes the row an error.
  const rowsOut: RowPlan[] = out.map((r) => {
    const own = [...r.creates, ...r.refs].map((ref) => drafts.get(ref)).filter((d): d is Draft => d !== undefined);
    const errors = [...r.errors];
    for (const d of own) for (const e of d.errors) if (!errors.some((x) => x.code === e.code && x.detail === e.detail)) errors.push(e);
    const outcome: RowOutcome = r.outcome === 'skipped' ? 'skipped' : errors.length ? 'error' : r.outcome;
    return { n: r.n, outcome, creates: outcome === 'error' ? [] : r.creates, existingId: r.existingId, unit: r.unit, errors: outcome === 'skipped' ? r.errors : errors, warnings: r.warnings };
  });

  const count = (o: RowOutcome) => rowsOut.filter((r) => r.outcome === o).length;
  return {
    rows: rowsOut,
    creates: creates.map((d) => ({
      ref: d.ref,
      name: d.name,
      code: d.code,
      typeId: d.type?.id ?? '',
      typeFrom: d.typeFrom,
      description: d.description,
      parent: d.parent,
      row: d.row,
    })),
    counts: { rows: rowsOut.length, create: creates.length, exists: count('exists'), skipped: count('skipped'), errors: count('error') },
  };
}
