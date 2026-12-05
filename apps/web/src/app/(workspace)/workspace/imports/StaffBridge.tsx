'use client';

import { messageFor } from '@univarse/contracts';
import { Button, Card, Notice } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useEffect, useMemo, useState, type SubmitEvent } from 'react';
import { ApiError, client, unwrap } from '@/lib/client-api';
import { FileColumns, Lines, useColumns, useLines } from './bridge-parts';
import { columnName, headingKey, STAFF_IMPORTER, type Importer, type ImportView, type Layout, type SheetView } from './words';

type StaffLayout = Extract<Layout, { kind: 'staff' }>;
type FieldKey = Exclude<keyof StaffLayout, 'kind'>;
type Col = number | null;
const NONE = '';

/** The fields in the bridge's order, grouped as a person reads a roll. The name is its parts, or one full-name column. */
const GROUPS: readonly { title: string; keys: readonly FieldKey[] }[] = [
  { title: 'Who they are', keys: ['staffNumber', 'title', 'surname', 'firstName', 'otherNames', 'fullName'] },
  { title: 'Where they work', keys: ['unit', 'office', 'appointedFrom'] },
  { title: 'Their post', keys: ['category', 'cadre', 'rank', 'grade', 'employmentType', 'status'] },
  { title: 'How to reach them', keys: ['email', 'phone'] },
];
const PARTS: readonly FieldKey[] = ['surname', 'firstName', 'otherNames'];
const HINTS: Partial<Record<FieldKey, string>> = {
  staffNumber: 'Each person’s number: it becomes their username.',
  unit: 'The unit’s code or name. A person in two units has a row for each, the primary one first.',
  fullName: 'One column with the whole name: UniVarse proposes where it splits, for you to confirm.',
  office: 'HOD, Dean, Director…: they become appointments at the unit.',
  appointedFrom: 'When their office began.',
  status: 'Leave, suspension, retired…: mapped to your statuses.',
  email: 'Nobody is emailed by the import.',
};

/** Q6: a first guess from the headings: each field takes the first column whose heading is one of its synonyms. */
function guess(fields: Importer['fields'], headings: readonly string[]): Partial<Record<FieldKey, Col>> {
  const out: Partial<Record<FieldKey, Col>> = {};
  const used = new Set<number>();
  for (const f of fields) {
    const says = new Set([f.label, f.key, ...f.synonyms].map(headingKey));
    const i = headings.findIndex((h, n) => !used.has(n) && says.has(headingKey(h)));
    if (i >= 0) {
      out[f.key as FieldKey] = i;
      used.add(i);
    }
  }
  return out;
}

const fromLayout = (l: Layout): Partial<Record<FieldKey, Col>> => {
  if (l.kind !== 'staff') return {};
  const out: Partial<Record<FieldKey, Col>> = {};
  for (const [k, v] of Object.entries(l)) if (k !== 'kind' && typeof v === 'object' && 'column' in v) out[k as FieldKey] = v.column;
  return out;
};

/**
 * Spec 0044 Q23, PR C: the staff importer's bridge. The file's columns on the left, joined by the bridge's lines to
 * UniVarse's staff fields on the right, grouped as a roll reads. The selects are the control (all a phone shows). The
 * staff number and the unit are needed, and the name comes from its parts or one full-name column. A field's value map
 * is kept while its column stays the same (the check step maps values).
 */
export function StaffBridge({ view, onMapped, onCancel, cancelLabel }: { view: ImportView; onMapped: (v: ImportView) => void; onCancel: () => void; cancelLabel: string }) {
  const sheets = (view.sheets ?? []).filter((s) => s.rows > 0);
  const firstVisible = sheets.find((s) => !s.hidden) ?? sheets[0];
  const [importer, setImporter] = useState<Importer | null>(null);
  const [sheet, setSheet] = useState<number>(view.mapping?.sheet ?? firstVisible?.index ?? 0);
  const [sv, setSv] = useState<SheetView | null>(null);
  const [headerRow, setHeaderRow] = useState<number | null>(view.mapping?.headerRow ?? null);
  const [cols, setCols] = useState<Partial<Record<FieldKey, Col>> | null>(view.mapping ? fromLayout(view.mapping.layout) : null);
  const [oneName, setOneName] = useState(view.mapping?.layout.kind === 'staff' ? view.mapping.layout.fullName !== undefined : false);
  const [savedName, setSavedName] = useState<string | null>(null);
  const [save, setSave] = useState(false);
  const [saveAs, setSaveAs] = useState('');
  const [problem, setProblem] = useState<{ text: string; requestId?: string | undefined } | null>(null);
  const [pending, setPending] = useState(false);
  const [more, setMore] = useState(false);
  const [hot, setHot] = useState<string | null>(null);

  useEffect(() => {
    unwrap(client.GET('/api/v1/importers'))
      .then((r) => setImporter(r.data.find((i) => i.key === STAFF_IMPORTER) ?? null))
      .catch(() => setImporter(null));
  }, []);

  useEffect(() => {
    if (!importer) return;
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
        if (s.savedMapping && s.savedMapping.mapping.sheet === sheet && s.savedMapping.mapping.layout.kind === 'staff') {
          setSavedName(s.savedMapping.name);
          setHeaderRow(s.savedMapping.mapping.headerRow);
          setCols(fromLayout(s.savedMapping.mapping.layout));
          setOneName(s.savedMapping.mapping.layout.fullName !== undefined);
          return;
        }
        setSavedName(null);
        const g = guess(importer.fields, s.rows.find((r) => r.n === hr)?.cells ?? []);
        setCols(g);
        setOneName(g.fullName !== undefined && g.surname === undefined);
      })
      .catch((err: unknown) => {
        if (!live) return;
        const e = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
        setProblem({ text: e.code ? messageFor(e.code) : e.message, requestId: e.requestId });
      });
    return () => {
      live = false;
    };
  }, [sheet, view.id, view.mapping, importer]);

  const columns = useColumns(sv, headerRow);
  const fields = useMemo(() => new Map((importer?.fields ?? []).map((f) => [f.key as FieldKey, f])), [importer]);
  const visible = (k: FieldKey) => (oneName ? !PARTS.includes(k) : k !== 'fullName');
  const links = useMemo(
    () =>
      Object.entries(cols ?? {})
        .filter(([k, v]) => v !== null && visible(k as FieldKey))
        .map(([k, v]) => ({ col: v as number, target: k })),
    [cols, oneName],
  );
  const used = new Set(links.map((l) => l.col));
  const { stage, lines, chipRef, targetRef } = useLines(links, hot, [more, columns.length, sv, oneName]);
  const label = (i: number) => {
    const c = columns.find((x) => x.i === i);
    return `${columnName(i)} · ${c?.heading || c?.samples[0] || 'no heading'}`;
  };
  const missing = !cols || cols.staffNumber == null || cols.unit == null || (oneName ? cols.fullName == null : cols.surname == null || cols.firstName == null);

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setProblem(null);
    if (!cols || headerRow === null) return;
    if (missing) {
      setProblem({ text: oneName ? 'Choose the columns for the staff number, the full name and the unit.' : 'Choose the columns for the staff number, the surname, the first name and the unit.' });
      return;
    }
    const before = view.mapping?.layout.kind === 'staff' ? view.mapping.layout : null;
    const layout: Record<string, unknown> = { kind: 'staff' };
    for (const [k, v] of Object.entries(cols) as [FieldKey, Col | undefined][]) {
      if (v === null || v === undefined || !visible(k)) continue;
      const prev = before?.[k];
      // A value map belongs to its column: kept while the field reads the same column.
      layout[k] = prev && prev.column === v ? prev : { column: v };
    }
    const name = saveAs.trim();
    if (save && !name) {
      setProblem({ text: 'Give the matching a name to keep it, like “Establishment nominal roll”.' });
      return;
    }
    setPending(true);
    unwrap(
      client.PUT('/api/v1/imports/{id}/mapping', {
        params: { path: { id: view.id }, header: { 'If-Match': `"v${String(view.version)}"` } },
        body: { sheet, headerRow, layout: layout as StaffLayout, ...(save ? { saveAs: name } : {}) },
      }),
    )
      .then(onMapped)
      .catch((err: unknown) => {
        const x = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
        setProblem({ text: x.code ? messageFor(x.code) : x.message, requestId: x.requestId });
      })
      .finally(() => setPending(false));
  };

  const field = (k: FieldKey) => {
    const f = fields.get(k);
    if (!f || !visible(k)) return null;
    const value = cols?.[k] ?? null;
    const needed = k === 'staffNumber' || k === 'unit' || (oneName ? k === 'fullName' : k === 'surname' || k === 'firstName');
    return (
      <div key={k} className={`bridge__field${value !== null ? ' is-set' : ''}${hot === k ? ' is-hot' : ''}`} ref={targetRef(k)}>
        <span className="bridge__need">{needed ? 'Needed' : 'Optional'}</span>
        <SelectField
          label={f.label}
          hint={HINTS[k]}
          value={value === null ? NONE : String(value)}
          onChange={(e) => setCols((c) => ({ ...(c ?? {}), [k]: e.target.value === NONE ? null : Number(e.target.value) }))}
          onFocus={() => setHot(k)}
          onBlur={() => setHot(null)}
        >
          <option value={NONE}>Leave out</option>
          {columns.map((c) => (
            <option key={c.i} value={c.i}>
              {label(c.i)}
            </option>
          ))}
        </SelectField>
      </div>
    );
  };

  const visibleSheets = view.sheets ?? [];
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
            if (importer) setCols(guess(importer.fields, sv?.rows.find((r) => r.n === hr)?.cells ?? []));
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
          <legend className="uv-field__label">How the file gives names</legend>
          <label className="bridge__choice">
            <input type="radio" name="names" checked={!oneName} onChange={() => setOneName(false)} />
            <span>
              <strong>In separate columns</strong>
              <span>A surname column, a first-name column, and perhaps other names.</span>
            </span>
          </label>
          <label className="bridge__choice">
            <input type="radio" name="names" checked={oneName} onChange={() => setOneName(true)} />
            <span>
              <strong>In one column</strong>
              <span>“OBI, Ada Chioma” or “Dr Ada Obi”: you confirm each split.</span>
            </span>
          </label>
        </fieldset>
      </Card>

      {savedName ? <Notice tone="info">These headings match the saved matching “{savedName}”, so it’s been applied. Change anything that’s different this time.</Notice> : null}
      {problem ? <Notice requestId={problem.requestId}>{problem.text}</Notice> : null}

      {!sv || !cols || !importer ? (
        <Card className="imp-busy">
          <span className="uv-btn__spinner imp-busy__spin" aria-hidden="true" />
          <p role="status">Opening the sheet…</p>
        </Card>
      ) : (
        <div className="bridge__stage" ref={stage}>
          <FileColumns columns={columns} used={used} hot={hot} setHot={setHot} more={more} setMore={setMore} chipRef={chipRef} />
          <Lines lines={lines} />
          <section className="bridge__fields" aria-labelledby="bridge-fields-title">
            <h2 id="bridge-fields-title" className="bridge__side-title">
              In UniVarse
            </h2>
            {GROUPS.map((g) => (
              <div key={g.title} className="bridge__group" role="group" aria-label={g.title}>
                <h3 className="bridge__group-title">{g.title}</h3>
                {g.keys.map(field)}
              </div>
            ))}
          </section>
        </div>
      )}

      <Card className="bridge__end">
        <label className="bridge__check">
          <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
          Keep this matching for the next file with these headings
        </label>
        {save ? <TextField label="Name it" value={saveAs} maxLength={80} onChange={(e) => setSaveAs(e.target.value)} placeholder="Establishment nominal roll" /> : null}
        <div className="bridge__actions">
          <Button type="button" variant="plain" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button type="submit" pending={pending} disabled={!sv || !cols || missing}>
            Check these rows
          </Button>
        </div>
      </Card>
    </form>
  );
}
