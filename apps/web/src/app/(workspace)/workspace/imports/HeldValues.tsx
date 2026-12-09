'use client';

import { messageFor } from '@univarse/contracts';
import { Button, Card, Notice } from '@univarse/ui';
import { useEffect, useMemo, useState } from 'react';
import { ApiError, client, unwrap, type ResponseBody } from '@/lib/client-api';
import type { ImportView, Layout } from './words';

type ValueRow = ResponseBody<'/api/v1/imports/{id}/values', 'get'>['data'][number];
type FieldMap = { column: number; values?: readonly { from: string; to: string | null }[] };
export type Choices = Readonly<Record<string, readonly { value: string; label: string }[]>>;
const EMPTY = '\u0000empty';
const asError = (err: unknown) => (err instanceof ApiError ? err : new ApiError(0, undefined, undefined));

/**
 * Spec 0043 Q7, spec 0047 Q28: the values that hold a catalogue import's add. Each word the file uses that isn't one of
 * the institution's entries is matched here (a certain one is suggested), saved as its field's value map, and the rows
 * checked again. `fields` names the importer's list fields, in words; `load` gives each one's entries.
 */
export function HeldValues({ view, fields, load, onChanged }: { view: ImportView; fields: Readonly<Record<string, string>>; load: () => Promise<Choices>; onChanged: (v: ImportView) => void }) {
  const [rows, setRows] = useState<readonly ValueRow[] | null>(null);
  const [options, setOptions] = useState<Choices>({});
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([unwrap(client.GET('/api/v1/imports/{id}/values', { params: { path: { id: view.id } } })), load()])
      .then(([v, o]) => {
        if (!live) return;
        setOptions(o);
        const mine = v.data.filter((r) => Object.hasOwn(fields, r.field));
        setRows(mine);
        setChosen(Object.fromEntries(mine.filter((r) => r.status === 'suggested' && r.suggestion).map((r) => [`${r.field}:${r.value}`, r.suggestion as string])));
      })
      .catch((err: unknown) => {
        if (live) setProblem(asError(err));
      });
    return () => {
      live = false;
    };
  }, [view.id, view.version]);

  const open = (rows ?? []).filter((r) => r.status === 'suggested' || r.status === 'unknown');
  const byField = useMemo(() => {
    const m = new Map<string, ValueRow[]>();
    for (const r of open) m.set(r.field, [...(m.get(r.field) ?? []), r]);
    return m;
  }, [rows]);
  const decided = open.filter((r) => chosen[`${r.field}:${r.value}`]).length;

  const save = () => {
    if (!view.mapping) return;
    const next = { ...view.mapping.layout } as unknown as Record<string, FieldMap | string | boolean | undefined>;
    for (const r of open) {
      const pick = chosen[`${r.field}:${r.value}`];
      const f = next[r.field];
      if (!pick || !f || typeof f !== 'object') continue;
      const values = (f.values ?? []).filter((e) => e.from !== r.value);
      next[r.field] = { ...f, values: [...values, { from: r.value, to: pick === EMPTY ? null : pick }] };
    }
    setPending(true);
    setProblem(null);
    unwrap(
      client.PUT('/api/v1/imports/{id}/mapping', {
        params: { path: { id: view.id }, header: { 'If-Match': `"v${String(view.version)}"` } },
        body: { sheet: view.mapping.sheet, headerRow: view.mapping.headerRow, layout: next as unknown as Layout },
      }),
    )
      .then(onChanged)
      .catch((err: unknown) => setProblem(asError(err)))
      .finally(() => setPending(false));
  };

  return (
    <Card className="held">
      <h2 className="held__title">Values to match</h2>
      <p className="held__lede">
        Your file uses {open.length === 1 ? 'a word' : `${String(open.length)} words`} UniVarse doesn’t have. Say what each one means, or leave it empty. The rows are checked again, and the
        matching is kept with the import.
      </p>
      {problem ? <Notice requestId={problem.requestId}>{problem.code ? messageFor(problem.code) : problem.message}</Notice> : null}
      {rows === null && !problem ? <p role="status">Reading the values…</p> : null}
      {[...byField.entries()].map(([field, list]) => (
        <fieldset key={field} className="held__group">
          <legend className="held__field">{fields[field]}</legend>
          <ul className="held__rows">
            {list.map((r) => {
              const k = `${r.field}:${r.value}`;
              return (
                <li key={k} className="held__row">
                  <span className="held__value">
                    <span className="held__word">“{r.value}”</span>
                    <span className="held__count">
                      {r.rows.toLocaleString('en-NG')} {r.rows === 1 ? 'row' : 'rows'}
                      {r.status === 'suggested' ? ' · suggested' : ''}
                    </span>
                  </span>
                  <label className="uv-visually-hidden" htmlFor={`v-${k}`}>
                    What “{r.value}” means
                  </label>
                  <select id={`v-${k}`} className="uv-field__input uv-field__input--select held__select" value={chosen[k] ?? ''} onChange={(e) => setChosen((c) => ({ ...c, [k]: e.target.value }))}>
                    <option value="">Choose…</option>
                    {(options[field] ?? []).map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                    <option value={EMPTY}>Leave it empty</option>
                  </select>
                </li>
              );
            })}
          </ul>
        </fieldset>
      ))}
      {open.length ? (
        <div className="held__actions">
          <Button type="button" pending={pending} disabled={decided === 0} onClick={save}>
            {decided === 0 || decided === open.length ? 'Use these and check again' : `Use the ${String(decided)} matched and check again`}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
