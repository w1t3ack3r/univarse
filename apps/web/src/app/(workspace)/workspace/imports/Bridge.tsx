'use client';

import { messageFor } from '@univarse/contracts';
import { Button, Card, Notice, Plus } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import { ApiError, client, unwrap } from '@/lib/client-api';
import type { UnitType } from './ImportFlow';
import { columnName, headingKey, type ImportView, type Layout, type SheetView } from './words';

/** Up to this many of the file's columns show before the rest fold away (the brief's "N more columns"). */
const SHOWN = 12;
const NONE = '';

type ListField = 'name' | 'code' | 'parent' | 'type' | 'description';
const LIST_FIELDS: readonly { key: ListField; label: string; hint: string; required?: true }[] = [
  { key: 'name', label: 'Name', hint: 'The unit’s full name.', required: true },
  { key: 'code', label: 'Code', hint: 'A short code, like PHY.' },
  { key: 'parent', label: 'Sits under', hint: 'The code or name of the unit it belongs to.' },
  { key: 'type', label: 'Type', hint: 'Faculty, department, office…' },
  { key: 'description', label: 'Description', hint: 'Notes about the unit.' },
];
// What a heading may say for each field (the importer's synonyms, spec 0043 Q6), as heading keys.
const SAYS: Record<ListField, readonly string[]> = {
  name: ['name', 'unit', 'unit name', 'department', 'title'],
  code: ['code', 'unit code', 'dept code', 'abbreviation', 'short code'],
  parent: ['sits under', 'parent', 'parent unit', 'parent code', 'under', 'faculty', 'school'],
  type: ['type', 'unit type', 'kind', 'category'],
  description: ['description', 'remarks', 'notes', 'comment'],
};

type Col = number | null;
interface Level {
  name: Col;
  code: Col;
  codeInName: boolean;
  typeId: string;
}
interface Draft {
  kind: 'list' | 'levels';
  list: Record<ListField, Col>;
  defaultTypeId: string;
  levels: Level[];
  typeCol: Col;
  descriptionCol: Col;
  fillDown: boolean;
}

const emptyList = (): Record<ListField, Col> => ({ name: null, code: null, parent: null, type: null, description: null });

/** Q6: a first guess from the headings: each field takes the first column whose heading says it, each column once. */
function guess(headings: readonly string[]): Record<ListField, Col> {
  const out = emptyList();
  const used = new Set<number>();
  for (const f of LIST_FIELDS) {
    const i = headings.findIndex((h, n) => !used.has(n) && SAYS[f.key].includes(headingKey(h)));
    if (i >= 0) {
      out[f.key] = i;
      used.add(i);
    }
  }
  return out;
}

/** A saved layout as this screen edits it; a staff layout (spec 0044) has its own screen, so none here. */
function fromLayout(l: Layout): Draft | null {
  if (l.kind === 'staff') return null;
  const base: Draft = { kind: l.kind, list: emptyList(), defaultTypeId: '', levels: [], typeCol: null, descriptionCol: null, fillDown: true };
  if (l.kind === 'list') {
    return {
      ...base,
      list: { name: l.name.column, code: l.code?.column ?? null, parent: l.parent?.column ?? null, type: l.type?.column ?? null, description: l.description?.column ?? null },
      defaultTypeId: l.defaultTypeId ?? '',
    };
  }
  return {
    ...base,
    levels: l.levels.map((v) => ({ name: v.name.column, code: v.code?.column ?? null, codeInName: v.codeInName === true, typeId: v.typeId })),
    typeCol: l.type?.column ?? null,
    descriptionCol: l.description?.column ?? null,
    fillDown: l.fillDown !== false,
  };
}

const field = (column: number, cleanups?: ('collapse_spaces' | 'upper_case' | 'tidy_code')[]) => (cleanups ? { column, cleanups } : { column });

function toLayout(d: Draft): Layout | string {
  if (d.kind === 'list') {
    if (d.list.name === null) return 'Choose the column that holds each unit’s name.';
    const { code, parent, type, description } = d.list;
    return {
      kind: 'list',
      name: field(d.list.name, ['collapse_spaces']),
      ...(code !== null ? { code: field(code, ['tidy_code']) } : {}),
      ...(parent !== null ? { parent: field(parent, ['collapse_spaces']) } : {}),
      ...(type !== null ? { type: field(type, ['collapse_spaces']) } : {}),
      ...(description !== null ? { description: field(description) } : {}),
      ...(d.defaultTypeId ? { defaultTypeId: d.defaultTypeId } : {}),
    };
  }
  if (d.levels.length === 0) return 'Add the first level: the column of the units at the top.';
  for (const [i, v] of d.levels.entries()) {
    if (v.name === null) return `Choose the column for level ${String(i + 1)}.`;
    if (!v.typeId) return `Choose the type of the units in level ${String(i + 1)}.`;
  }
  return {
    kind: 'levels',
    levels: d.levels.map((v) => ({
      name: field(v.name ?? 0, ['collapse_spaces']),
      ...(v.code !== null ? { code: field(v.code, ['tidy_code']) } : {}),
      ...(v.codeInName ? { codeInName: true } : {}),
      typeId: v.typeId,
    })),
    ...(d.typeCol !== null ? { type: field(d.typeCol, ['collapse_spaces']) } : {}),
    ...(d.descriptionCol !== null ? { description: field(d.descriptionCol) } : {}),
    fillDown: d.fillDown,
  };
}

interface Line {
  key: string;
  d: string;
  hot: boolean;
}

/**
 * The bridge (spec 0043, Q5–Q7; the surface's direction): the file's columns on the left, each with what it holds,
 * joined by the Structure page's own connector lines to UniVarse's fields on the right. The selects on the fields
 * are the control (and all a phone shows); the lines show every column landing somewhere or left out.
 */
export function Bridge({ view, types, onMapped, onCancel, cancelLabel }: { view: ImportView; types: readonly UnitType[]; onMapped: (v: ImportView) => void; onCancel: () => void; cancelLabel: string }) {
  const sheets = (view.sheets ?? []).filter((s) => s.rows > 0);
  const firstVisible = sheets.find((s) => !s.hidden) ?? sheets[0];
  const [sheet, setSheet] = useState<number>(view.mapping?.sheet ?? firstVisible?.index ?? 0);
  const [sv, setSv] = useState<SheetView | null>(null);
  const [headerRow, setHeaderRow] = useState<number | null>(view.mapping?.headerRow ?? null);
  const [draft, setDraft] = useState<Draft | null>(view.mapping ? fromLayout(view.mapping.layout) : null);
  const [savedName, setSavedName] = useState<string | null>(null);
  const [save, setSave] = useState(false);
  const [saveAs, setSaveAs] = useState('');
  const [problem, setProblem] = useState<{ text: string; requestId?: string | undefined } | null>(null);
  const [pending, setPending] = useState(false);
  const [more, setMore] = useState(false);
  const [hot, setHot] = useState<string | null>(null);
  const active = types.filter((t) => t.status === 'ACTIVE');

  // The sheet's first rows, its suggested heading row, and a saved matching for its headings.
  useEffect(() => {
    let live = true;
    setSv(null);
    unwrap(client.GET('/api/v1/imports/{id}/sheets/{sheet}', { params: { path: { id: view.id, sheet: String(sheet) } } }))
      .then((s) => {
        if (!live) return;
        setSv(s);
        const keep = view.mapping?.sheet === sheet;
        const hr = keep && view.mapping ? view.mapping.headerRow : (s.suggestedHeaderRow ?? s.rows[0]?.n ?? 1);
        setHeaderRow(hr);
        if (keep && view.mapping) return;
        if (s.savedMapping && s.savedMapping.mapping.sheet === sheet) {
          setSavedName(s.savedMapping.name);
          setHeaderRow(s.savedMapping.mapping.headerRow);
          setDraft(fromLayout(s.savedMapping.mapping.layout));
          return;
        }
        setSavedName(null);
        const heads = s.rows.find((r) => r.n === hr)?.cells ?? [];
        setDraft({ kind: 'list', list: guess(heads), defaultTypeId: '', levels: [], typeCol: null, descriptionCol: null, fillDown: true });
      })
      .catch((err: unknown) => {
        if (!live) return;
        const e = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
        setProblem({ text: e.code ? messageFor(e.code) : e.message, requestId: e.requestId });
      });
    return () => {
      live = false;
    };
  }, [sheet, view.id, view.mapping]);

  const header = sv?.rows.find((r) => r.n === headerRow);
  const below = useMemo(() => (sv && headerRow !== null ? sv.rows.filter((r) => r.n > headerRow) : []), [sv, headerRow]);
  const width = useMemo(() => Math.max(header?.cells.length ?? 0, ...below.map((r) => r.cells.length)), [header, below]);
  const columns = useMemo(
    () =>
      Array.from({ length: width }, (_, i) => ({
        i,
        heading: (header?.cells[i] ?? '').trim(),
        samples: below
          .map((r) => (r.cells[i] ?? '').trim())
          .filter(Boolean)
          .slice(0, 3),
      })).filter((c) => c.heading || c.samples.length),
    [width, header, below],
  );
  const label = (i: number) => {
    const c = columns.find((x) => x.i === i);
    return `${columnName(i)} · ${c?.heading || c?.samples[0] || 'no heading'}`;
  };

  // Which column feeds which target (a field, or a level's name or code).
  const links = useMemo(() => {
    const out: { col: number; target: string }[] = [];
    if (!draft) return out;
    if (draft.kind === 'list') for (const f of LIST_FIELDS) if (draft.list[f.key] !== null) out.push({ col: draft.list[f.key] as number, target: f.key });
    if (draft.kind === 'levels') {
      draft.levels.forEach((v, n) => {
        if (v.name !== null) out.push({ col: v.name, target: `level-${String(n)}` });
        if (v.code !== null) out.push({ col: v.code, target: `level-${String(n)}` });
      });
      if (draft.typeCol !== null) out.push({ col: draft.typeCol, target: 'type' });
      if (draft.descriptionCol !== null) out.push({ col: draft.descriptionCol, target: 'description' });
    }
    return out;
  }, [draft]);
  const used = new Set(links.map((l) => l.col));
  const shown = more ? columns : columns.filter((c, n) => n < SHOWN || used.has(c.i));
  const folded = columns.length - shown.length;

  // The lines: measured from the rendered chips and fields, redrawn when anything moves.
  const stage = useRef<HTMLDivElement>(null);
  const chips = useRef(new Map<number, HTMLElement>());
  const targets = useRef(new Map<string, HTMLElement>());
  const [lines, setLines] = useState<Line[]>([]);
  const measure = useCallback(() => {
    const box = stage.current?.getBoundingClientRect();
    if (!box) return;
    const next: Line[] = [];
    // Each line turns at its own place in the gap, so no two run down the same path.
    links.forEach((l, k) => {
      const a = chips.current.get(l.col)?.getBoundingClientRect();
      const b = targets.current.get(l.target)?.getBoundingClientRect();
      if (!a || !b || a.width === 0 || b.width === 0) return;
      const x1 = a.right - box.left;
      const y1 = a.top + a.height / 2 - box.top;
      const x2 = b.left - box.left;
      const y2 = b.top + Math.min(28, b.height / 2) - box.top;
      const mid = Math.round(x1 + ((x2 - x1) * (k + 1)) / (links.length + 1));
      next.push({ key: `${String(l.col)}-${l.target}`, d: `M${String(x1)} ${String(y1)}H${String(mid)}V${String(y2)}H${String(x2)}`, hot: hot === l.target || hot === `col-${String(l.col)}` });
    });
    setLines(next);
  }, [links, hot]);
  useLayoutEffect(() => {
    measure();
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure, shown.length, sv]);

  const setList = (k: ListField, v: string) => setDraft((d) => (d ? { ...d, list: { ...d.list, [k]: v === NONE ? null : Number(v) } } : d));
  const setLevel = (n: number, patch: Partial<Level>) => setDraft((d) => (d ? { ...d, levels: d.levels.map((v, i) => (i === n ? { ...v, ...patch } : v)) } : d));
  const colSelect = (value: Col, onChange: (v: string) => void, lbl: string, hint?: string, target?: string) => (
    <SelectField
      label={lbl}
      hint={hint}
      value={value === null ? NONE : String(value)}
      onChange={(e) => onChange(e.target.value)}
      onFocus={() => setHot(target ?? null)}
      onBlur={() => setHot(null)}
    >
      <option value={NONE}>Leave out</option>
      {columns.map((c) => (
        <option key={c.i} value={c.i}>
          {label(c.i)}
        </option>
      ))}
    </SelectField>
  );
  const ref = (key: string) => (el: HTMLElement | null) => {
    if (el) targets.current.set(key, el);
    else targets.current.delete(key);
  };

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setProblem(null);
    if (!draft || headerRow === null) return;
    const layout = toLayout(draft);
    if (typeof layout === 'string') {
      setProblem({ text: layout });
      return;
    }
    const name = saveAs.trim();
    if (save && !name) {
      setProblem({ text: 'Give the matching a name to keep it, like “Registry structure sheet”.' });
      return;
    }
    setPending(true);
    unwrap(
      client.PUT('/api/v1/imports/{id}/mapping', {
        params: { path: { id: view.id }, header: { 'If-Match': `"v${String(view.version)}"` } },
        body: { sheet, headerRow, layout, ...(save ? { saveAs: name } : {}) },
      }),
    )
      .then(onMapped)
      .catch((err: unknown) => {
        const x = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
        setProblem({ text: x.code ? messageFor(x.code) : x.message, requestId: x.requestId });
      })
      .finally(() => setPending(false));
  };

  const visibleSheets = view.sheets ?? [];
  const missing = draft?.kind === 'list' && draft.list.name === null;

  return (
    <form method="post" className="bridge" onSubmit={submit} noValidate>
      <Card className="bridge__controls">
        {visibleSheets.length > 1 ? (
          <SelectField label="Sheet" value={String(sheet)} onChange={(e) => setSheet(Number(e.target.value))}>
            {visibleSheets.map((s) => (
              <option key={s.index} value={s.index} disabled={s.rows === 0}>
                {s.name}
                {s.hidden ? ' (hidden)' : ''} · {s.rows.toLocaleString('en-NG')} rows
              </option>
            ))}
          </SelectField>
        ) : null}
        <SelectField
          label="Headings are in row"
          value={headerRow === null ? '' : String(headerRow)}
          onChange={(e) => {
            const hr = Number(e.target.value);
            setHeaderRow(hr);
            const heads = sv?.rows.find((r) => r.n === hr)?.cells ?? [];
            setDraft((d) => (d && d.kind === 'list' ? { ...d, list: guess(heads) } : d));
          }}
          disabled={!sv}
        >
          {(sv?.rows ?? []).slice(0, 20).map((r) => (
            <option key={r.n} value={r.n}>
              {r.n} · {r.cells.filter(Boolean).slice(0, 3).join(', ').slice(0, 60) || 'empty'}
            </option>
          ))}
        </SelectField>
        <fieldset className="bridge__layout">
          <legend className="uv-field__label">How the file lists units</legend>
          <label className="bridge__choice">
            <input type="radio" name="kind" checked={draft?.kind !== 'levels'} onChange={() => setDraft((d) => (d ? { ...d, kind: 'list' } : d))} />
            <span>
              <strong>One row for each unit</strong>
              <span>Each row names a unit and what it sits under.</span>
            </span>
          </label>
          <label className="bridge__choice">
            <input
              type="radio"
              name="kind"
              checked={draft?.kind === 'levels'}
              onChange={() => setDraft((d) => (d ? { ...d, kind: 'levels', levels: d.levels.length ? d.levels : [{ name: null, code: null, codeInName: false, typeId: '' }] } : d))}
            />
            <span>
              <strong>Levels across the columns</strong>
              <span>A faculty column, then a department column, and so on.</span>
            </span>
          </label>
        </fieldset>
      </Card>

      {savedName ? <Notice tone="info">These headings match the saved matching “{savedName}”, so it’s been applied. Change anything that’s different this time.</Notice> : null}
      {problem ? <Notice requestId={problem.requestId}>{problem.text}</Notice> : null}

      {!sv || !draft ? (
        <Card className="imp-busy">
          <span className="uv-btn__spinner imp-busy__spin" aria-hidden="true" />
          <p role="status">Opening the sheet…</p>
        </Card>
      ) : (
        <div className="bridge__stage" ref={stage}>
          <section className="bridge__file" aria-labelledby="bridge-file-title">
            <h2 id="bridge-file-title" className="bridge__side-title">
              Your file’s columns
            </h2>
            <ul className="bridge__chips">
              {shown.map((c) => (
                <li
                  key={c.i}
                  className={`bridge__chip${used.has(c.i) ? ' is-used' : ''}${hot === `col-${String(c.i)}` ? ' is-hot' : ''}`}
                  ref={(el) => {
                    if (el) chips.current.set(c.i, el);
                    else chips.current.delete(c.i);
                  }}
                  onMouseEnter={() => setHot(`col-${String(c.i)}`)}
                  onMouseLeave={() => setHot(null)}
                >
                  <span className="bridge__chip-head">
                    <span className="bridge__letter">{columnName(c.i)}</span>
                    <span className="bridge__heading">{c.heading || 'No heading'}</span>
                  </span>
                  <span className="bridge__samples">{c.samples.length ? c.samples.join(' · ') : 'Empty below the headings'}</span>
                  {!used.has(c.i) ? <span className="bridge__left-out">Left out</span> : null}
                </li>
              ))}
            </ul>
            {folded > 0 || more ? (
              <button type="button" className="bridge__more" onClick={() => setMore((m) => !m)} aria-expanded={more}>
                {more ? 'Fold the unused columns' : `${String(folded)} more ${folded === 1 ? 'column' : 'columns'}, left out`}
              </button>
            ) : null}
          </section>

          <svg className="bridge__lines" aria-hidden="true" focusable="false">
            {lines.map((l) => (
              <path key={l.key} d={l.d} className={l.hot ? 'is-hot' : undefined} />
            ))}
          </svg>

          <section className="bridge__fields" aria-labelledby="bridge-fields-title">
            <h2 id="bridge-fields-title" className="bridge__side-title">
              In UniVarse
            </h2>
            {draft.kind === 'list' ? (
              <>
                {LIST_FIELDS.map((f) => (
                  <div key={f.key} className={`bridge__field${draft.list[f.key] !== null ? ' is-set' : ''}${hot === f.key ? ' is-hot' : ''}`} ref={ref(f.key)}>
                    <span className="bridge__need">{f.required ? 'Needed' : 'Optional'}</span>
                    {colSelect(draft.list[f.key], (v) => setList(f.key, v), f.label, f.hint, f.key)}
                  </div>
                ))}
                <div className="bridge__field bridge__field--rule">
                  <SelectField
                    label="When a row has no type"
                    hint="Its name may say it (“Directorate of Works”); otherwise this."
                    value={draft.defaultTypeId}
                    onChange={(e) => setDraft({ ...draft, defaultTypeId: e.target.value })}
                  >
                    <option value="">Show the row as one to fix</option>
                    {active.map((t) => (
                      <option key={t.id} value={t.id}>
                        Make it a {t.name.toLowerCase()}
                      </option>
                    ))}
                  </SelectField>
                </div>
              </>
            ) : (
              <>
                {draft.levels.map((v, n) => (
                  <div key={n} className={`bridge__field bridge__level${v.name !== null ? ' is-set' : ''}${hot === `level-${String(n)}` ? ' is-hot' : ''}`} ref={ref(`level-${String(n)}`)}>
                    <span className="bridge__need">Level {n + 1}</span>
                    {colSelect(v.name, (x) => setLevel(n, { name: x === NONE ? null : Number(x) }), 'Unit names', n === 0 ? 'The units at the top.' : 'The units under the level above.', `level-${String(n)}`)}
                    <SelectField label="They are" value={v.typeId} onChange={(e) => setLevel(n, { typeId: e.target.value })}>
                      <option value="">Choose a type</option>
                      {active.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </SelectField>
                    {v.codeInName ? null : colSelect(v.code, (x) => setLevel(n, { code: x === NONE ? null : Number(x) }), 'Their codes', undefined, `level-${String(n)}`)}
                    <label className="bridge__check">
                      <input type="checkbox" checked={v.codeInName} onChange={(e) => setLevel(n, { codeInName: e.target.checked, ...(e.target.checked ? { code: null } : {}) })} />
                      The code is in the name, like “Faculty of Science (SCI)”
                    </label>
                    {draft.levels.length > 1 ? (
                      <Button type="button" variant="plain" onClick={() => setDraft({ ...draft, levels: draft.levels.filter((_, i) => i !== n) })}>
                        Remove level {n + 1}
                      </Button>
                    ) : null}
                  </div>
                ))}
                {draft.levels.length < 8 ? (
                  <Button type="button" variant="plain" onClick={() => setDraft({ ...draft, levels: [...draft.levels, { name: null, code: null, codeInName: false, typeId: '' }] })}>
                    <Plus size={20} />
                    Add a level below
                  </Button>
                ) : null}
                <div className={`bridge__field${draft.typeCol !== null ? ' is-set' : ''}`} ref={ref('type')}>
                  <span className="bridge__need">Optional</span>
                  {colSelect(draft.typeCol, (x) => setDraft({ ...draft, typeCol: x === NONE ? null : Number(x) }), 'Type of the last level', 'When the file says it, it wins.', 'type')}
                </div>
                <div className={`bridge__field${draft.descriptionCol !== null ? ' is-set' : ''}`} ref={ref('description')}>
                  <span className="bridge__need">Optional</span>
                  {colSelect(draft.descriptionCol, (x) => setDraft({ ...draft, descriptionCol: x === NONE ? null : Number(x) }), 'Description', undefined, 'description')}
                </div>
                <label className="bridge__check">
                  <input type="checkbox" checked={draft.fillDown} onChange={(e) => setDraft({ ...draft, fillDown: e.target.checked })} />A blank cell means the same as the row above (merged cells)
                </label>
              </>
            )}
          </section>
        </div>
      )}

      <Card className="bridge__end">
        <label className="bridge__check">
          <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
          Keep this matching for the next file with these headings
        </label>
        {save ? <TextField label="Name it" value={saveAs} maxLength={80} onChange={(e) => setSaveAs(e.target.value)} placeholder="Registry structure sheet" /> : null}
        <div className="bridge__actions">
          <Button type="button" variant="plain" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button type="submit" pending={pending} disabled={!sv || !draft || missing}>
            Check these rows
          </Button>
        </div>
      </Card>
    </form>
  );
}
