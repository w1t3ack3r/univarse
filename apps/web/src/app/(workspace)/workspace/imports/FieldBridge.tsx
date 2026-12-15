'use client';

import { messageFor } from '@univarse/contracts';
import { Button, Card, Notice } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useEffect, useMemo, useState, type ReactNode, type SubmitEvent } from 'react';
import { ApiError, client, unwrap } from '@/lib/client-api';
import { FileColumns, Lines, useColumns, useLines } from './bridge-parts';
import { columnName, headingKey, type Importer, type ImportView, type Layout, type SheetView } from './words';

type Col = number | null;
type Cols = Partial<Record<string, Col>>;
/** A layout's settings that aren't columns (a default study mode, whether struck rows are retired). */
export type Extras = Record<string, string | boolean | undefined>;
type FieldMap = { column: number; values?: readonly { from: string; to: string | null }[] };
const NONE = '';

/** What a bridge needs to know of its importer: its layout's kind, the fields in order, which are needed. */
export interface BridgeConfig {
  importer: string;
  kind: Extract<Layout, { kind: 'programmes' | 'courses' }>['kind'];
  groups: readonly { title: string; keys: readonly string[] }[];
  hints: Readonly<Record<string, string>>;
  needed: readonly string[];
  /** Shown when a needed column isn't chosen. */
  missing: string;
  /** A saved matching's example name. */
  example: string;
  /** The layout's other settings, with their controls. */
  extras?: (value: Extras, set: (v: Extras) => void) => ReactNode;
}

/** Q6: a first guess from the headings: each field takes the first column whose heading is one of its synonyms. */
function guess(fields: Importer['fields'], headings: readonly string[]): Cols {
  const out: Cols = {};
  const used = new Set<number>();
  for (const f of fields) {
    const says = new Set([f.label, f.key, ...f.synonyms].map(headingKey));
    const i = headings.findIndex((h, n) => !used.has(n) && says.has(headingKey(h)));
    if (i >= 0) {
      out[f.key] = i;
      used.add(i);
    }
  }
  return out;
}

const split = (l: Layout | undefined, kind: string): { cols: Cols; extras: Extras } | null => {
  if (!l || l.kind !== kind) return null;
  const cols: Cols = {};
  const extras: Extras = {};
  for (const [k, v] of Object.entries(l)) {
    if (k === 'kind') continue;
    if (v !== null && typeof v === 'object' && 'column' in v) cols[k] = (v as FieldMap).column;
    else if (typeof v === 'string' || typeof v === 'boolean') extras[k] = v;
  }
  return { cols, extras };
};

/**
 * Spec 0043 Q6, spec 0047 Q28: an importer's bridge, from its config. The file's columns on the left, joined by the
 * bridge's lines to UniVarse's fields on the right, grouped as the file reads. The selects are the control (all a phone
 * shows). A field's value map is kept while its column stays the same (the check step maps values). The staff bridge
 * is its own (its names come in two ways); the catalogue's importers share this one.
 */
export function FieldBridge({
  config,
  view,
  onMapped,
  onCancel,
  cancelLabel,
  startSheet,
}: {
  config: BridgeConfig;
  view: ImportView;
  onMapped: (v: ImportView) => void;
  onCancel: () => void;
  cancelLabel: string;
  /** PR D2: the sheet to open first, for another sheet of a workbook imported before (Q28). */
  startSheet?: number | undefined;
}) {
  const sheets = (view.sheets ?? []).filter((s) => s.rows > 0);
  const firstVisible = sheets.find((s) => !s.hidden) ?? sheets[0];
  const kept = split(view.mapping?.layout, config.kind);
  const [importer, setImporter] = useState<Importer | null>(null);
  const [sheet, setSheet] = useState<number>(view.mapping?.sheet ?? sheets.find((s) => s.index === startSheet)?.index ?? firstVisible?.index ?? 0);
  const [sv, setSv] = useState<SheetView | null>(null);
  const [headerRow, setHeaderRow] = useState<number | null>(view.mapping?.headerRow ?? null);
  const [cols, setCols] = useState<Cols | null>(kept?.cols ?? null);
  const [extras, setExtras] = useState<Extras>(kept?.extras ?? {});
  const [savedName, setSavedName] = useState<string | null>(null);
  const [save, setSave] = useState(false);
  const [saveAs, setSaveAs] = useState('');
  const [problem, setProblem] = useState<{ text: string; requestId?: string | undefined } | null>(null);
  const [pending, setPending] = useState(false);
  const [more, setMore] = useState(false);
  const [hot, setHot] = useState<string | null>(null);

  useEffect(() => {
    unwrap(client.GET('/api/v1/importers'))
      .then((r) => setImporter(r.data.find((i) => i.key === config.importer) ?? null))
      .catch(() => setImporter(null));
  }, [config.importer]);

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
        const saved = s.savedMapping && s.savedMapping.mapping.sheet === sheet ? split(s.savedMapping.mapping.layout, config.kind) : null;
        if (s.savedMapping && saved) {
          setSavedName(s.savedMapping.name);
          setHeaderRow(s.savedMapping.mapping.headerRow);
          setCols(saved.cols);
          setExtras(saved.extras);
          return;
        }
        setSavedName(null);
        setCols(guess(importer.fields, s.rows.find((r) => r.n === hr)?.cells ?? []));
      })
      .catch((err: unknown) => {
        if (!live) return;
        const e = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
        setProblem({ text: e.code ? messageFor(e.code) : e.message, requestId: e.requestId });
      });
    return () => {
      live = false;
    };
  }, [sheet, view.id, view.mapping, importer, config.kind]);

  const columns = useColumns(sv, headerRow);
  const fields = useMemo(() => new Map((importer?.fields ?? []).map((f) => [f.key, f])), [importer]);
  const links = useMemo(
    () =>
      Object.entries(cols ?? {})
        .filter(([, v]) => v !== null && v !== undefined)
        .map(([k, v]) => ({ col: v as number, target: k })),
    [cols],
  );
  const used = new Set(links.map((l) => l.col));
  const { stage, lines, chipRef, targetRef } = useLines(links, hot, [more, columns.length, sv]);
  const label = (i: number) => {
    const c = columns.find((x) => x.i === i);
    return `${columnName(i)} · ${c?.heading || c?.samples[0] || 'no heading'}`;
  };
  const missing = !cols || config.needed.some((k) => cols[k] == null);

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setProblem(null);
    if (!cols || headerRow === null) return;
    if (missing) {
      setProblem({ text: config.missing });
      return;
    }
    const before = view.mapping?.layout.kind === config.kind ? (view.mapping.layout as unknown as Record<string, FieldMap | undefined>) : null;
    const layout: Record<string, unknown> = { kind: config.kind };
    for (const [k, v] of Object.entries(extras)) if (v !== undefined && v !== '') layout[k] = v;
    for (const [k, v] of Object.entries(cols)) {
      if (v === null || v === undefined) continue;
      const prev = before?.[k];
      // A value map belongs to its column: kept while the field reads the same column.
      layout[k] = prev && prev.column === v ? prev : { column: v };
    }
    const name = saveAs.trim();
    if (save && !name) {
      setProblem({ text: `Give the matching a name to keep it, like “${config.example}”.` });
      return;
    }
    setPending(true);
    unwrap(
      client.PUT('/api/v1/imports/{id}/mapping', {
        params: { path: { id: view.id }, header: { 'If-Match': `"v${String(view.version)}"` } },
        body: { sheet, headerRow, layout: layout as Layout, ...(save ? { saveAs: name } : {}) },
      }),
    )
      .then(onMapped)
      .catch((err: unknown) => {
        const x = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
        setProblem({ text: x.code ? messageFor(x.code) : x.message, requestId: x.requestId });
      })
      .finally(() => setPending(false));
  };

  const field = (k: string) => {
    const f = fields.get(k);
    if (!f) return null;
    const value = cols?.[k] ?? null;
    return (
      <div key={k} className={`bridge__field${value !== null ? ' is-set' : ''}${hot === k ? ' is-hot' : ''}`} ref={targetRef(k)}>
        <span className="bridge__need">{config.needed.includes(k) ? 'Needed' : 'Optional'}</span>
        <SelectField
          label={f.label}
          hint={config.hints[k]}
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
        {config.extras?.(extras, setExtras)}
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
            {config.groups.map((g) => (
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
        {save ? <TextField label="Name it" value={saveAs} maxLength={80} onChange={(e) => setSaveAs(e.target.value)} placeholder={config.example} /> : null}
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
