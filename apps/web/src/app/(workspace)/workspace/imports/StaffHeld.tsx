'use client';

import { messageFor } from '@univarse/contracts';
import { Button, Card, Check, Notice } from '@univarse/ui';
import { useEffect, useMemo, useState } from 'react';
import { ApiError, client, unwrap, type ResponseBody } from '@/lib/client-api';
import type { ImportRow, ImportView, Layout } from './words';

type StaffLayout = Extract<Layout, { kind: 'staff' }>;
/** The staff importer's list fields: the values a staff import holds. */
type Field = 'unit' | 'category' | 'cadre' | 'rank' | 'grade' | 'employmentType' | 'status' | 'office';
type ValueRow = ResponseBody<'/api/v1/imports/{id}/values', 'get'>['data'][number] & { field: Field };

const FIELD_WORDS: Record<Field, string> = {
  unit: 'Units',
  category: 'Categories',
  cadre: 'Cadres',
  rank: 'Ranks',
  grade: 'Grades',
  employmentType: 'Kinds of employment',
  status: 'Statuses',
  office: 'Offices',
};
const EMPTY = '\u0000empty';
const NAMES_SHOWN = 50;
const asError = (err: unknown) => (err instanceof ApiError ? err : new ApiError(0, undefined, undefined));

/**
 * Spec 0044 Q23: what holds a staff import's add. Each value the file uses that isn't one of the institution's entries is
 * matched here (a rank's certain abbreviation is suggested; no employment term ever is), saved as the field's value map,
 * and the rows checked again. A full name split where UniVarse can't be sure waits for the person to confirm it.
 */
export function StaffHeld({ view, onChanged }: { view: ImportView; onChanged: (v: ImportView) => void }) {
  const held = view.held ?? { values: 0, names: 0, struck: 0 };
  return (
    <>
      {held.values > 0 ? <Values view={view} onChanged={onChanged} /> : null}
      {held.names > 0 ? <Names view={view} onChanged={onChanged} /> : null}
    </>
  );
}

function Values({ view, onChanged }: { view: ImportView; onChanged: (v: ImportView) => void }) {
  const [rows, setRows] = useState<readonly ValueRow[] | null>(null);
  const [options, setOptions] = useState<Partial<Record<Field, readonly { value: string; label: string }[]>>>({});
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([
      unwrap(client.GET('/api/v1/imports/{id}/values', { params: { path: { id: view.id } } })),
      unwrap(client.GET('/api/v1/staff/catalogues')),
      unwrap(client.GET('/api/v1/offices')),
      unwrap(client.GET('/api/v1/org/units')),
    ])
      .then(([v, c, o, u]) => {
        if (!live) return;
        const named = (xs: readonly { name: string; status: string }[]) => xs.filter((x) => x.status === 'ACTIVE').map((x) => ({ value: x.name, label: x.name }));
        setOptions({
          category: named(c.categories),
          cadre: named(c.cadres),
          rank: c.cadres.flatMap((cd) => cd.ranks.filter((r) => r.status === 'ACTIVE').map((r) => ({ value: r.name, label: `${r.name} (${cd.name})` }))),
          grade: named(c.grades),
          employmentType: named(c.employmentTypes),
          status: named(c.employmentStatuses),
          office: named(o.data),
          // A unit is matched by its code when it has one (names can repeat), else its name.
          unit: u.data.filter((x) => x.parentId !== null && x.state === 'ACTIVE').map((x) => ({ value: x.code ?? x.name, label: x.code ? `${x.name} (${x.code})` : x.name })),
        });
        const staffRows = v.data.filter((r): r is ValueRow => Object.hasOwn(FIELD_WORDS, r.field));
        setRows(staffRows);
        setChosen(Object.fromEntries(staffRows.filter((r) => r.status === 'suggested' && r.suggestion).map((r) => [`${r.field}:${r.value}`, r.suggestion as string])));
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
    const m = new Map<Field, ValueRow[]>();
    for (const r of open) m.set(r.field, [...(m.get(r.field) ?? []), r]);
    return m;
  }, [rows]);
  const decided = open.filter((r) => chosen[`${r.field}:${r.value}`]).length;

  const save = () => {
    const layout = view.mapping?.layout;
    if (!layout || layout.kind !== 'staff' || !view.mapping) return;
    const next: StaffLayout = { ...layout };
    for (const r of open) {
      const pick = chosen[`${r.field}:${r.value}`];
      if (!pick) continue;
      const f = next[r.field];
      if (!f) continue;
      const values = (f.values ?? []).filter((e) => e.from !== r.value);
      next[r.field] = { ...f, values: [...values, { from: r.value, to: pick === EMPTY ? null : pick }] };
    }
    setPending(true);
    setProblem(null);
    unwrap(
      client.PUT('/api/v1/imports/{id}/mapping', {
        params: { path: { id: view.id }, header: { 'If-Match': `"v${String(view.version)}"` } },
        body: { sheet: view.mapping.sheet, headerRow: view.mapping.headerRow, layout: next },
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
          <legend className="held__field">{FIELD_WORDS[field]}</legend>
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

function Names({ view, onChanged }: { view: ImportView; onChanged: (v: ImportView) => void }) {
  const [rows, setRows] = useState<readonly ImportRow[] | null>(null);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const total = view.held?.names ?? 0;

  useEffect(() => {
    const run = { live: true };
    (async () => {
      const found: ImportRow[] = [];
      let cursor: string | null = null;
      for (let n = 0; n < 10 && found.length < NAMES_SHOWN; n++) {
        const page: ResponseBody<'/api/v1/imports/{id}/rows', 'get'> = await unwrap(client.GET('/api/v1/imports/{id}/rows', { params: { path: { id: view.id }, query: { limit: '200', ...(cursor ? { cursor } : {}) } } }));
        found.push(...page.data.filter((r) => r.staff?.nameFrom === 'proposed' && !r.staff.confirmed));
        cursor = page.page.nextCursor;
        if (!cursor) break;
      }
      if (run.live) setRows(found.slice(0, NAMES_SHOWN));
    })().catch((err: unknown) => {
      if (run.live) setProblem(asError(err));
    });
    return () => {
      run.live = false;
    };
  }, [view.id, view.version]);

  const confirm = (body: { all: true } | { rows: number[] }) => {
    setPending(true);
    setProblem(null);
    unwrap(client.POST('/api/v1/imports/{id}/names', { params: { path: { id: view.id }, header: { 'If-Match': `"v${String(view.version)}"` } }, body }))
      .then(onChanged)
      .catch((err: unknown) => setProblem(asError(err)))
      .finally(() => setPending(false));
  };

  return (
    <Card className="held">
      <h2 className="held__title">Names to confirm</h2>
      <p className="held__lede">
        {total === 1 ? 'One full name doesn’t say' : `${total.toLocaleString('en-NG')} full names don’t say`} which part is the surname, so UniVarse proposes a split. Check them; if some are wrong,
        put the surname first followed by a comma in your file (“OBI, Ada Chioma”) and upload it again.
      </p>
      {problem ? <Notice requestId={problem.requestId}>{problem.code ? messageFor(problem.code) : problem.message}</Notice> : null}
      {rows === null && !problem ? <p role="status">Finding the names…</p> : null}
      {rows?.length ? (
        <table className="held__names">
          <caption className="uv-visually-hidden">Proposed name splits</caption>
          <thead>
            <tr>
              <th scope="col">Row</th>
              <th scope="col">Surname</th>
              <th scope="col">First name</th>
              <th scope="col">Other names</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.n}>
                <td className="check__n">{r.n}</td>
                <td>{r.staff?.surname}</td>
                <td>{r.staff?.firstName}</td>
                <td>{r.staff?.otherNames ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {rows && total > rows.length ? <p className="held__more">The first {rows.length} are shown.</p> : null}
      <div className="held__actions">
        {/* One lime at a time: while values wait to be matched, that's the lime; this steps back. */}
        <Button type="button" variant={view.held?.values ? 'quiet' : 'action'} pending={pending} onClick={() => confirm({ all: true })}>
          <Check size={20} />
          {total === 1 ? 'The split is right' : `All ${total.toLocaleString('en-NG')} splits are right`}
        </Button>
      </div>
    </Card>
  );
}
