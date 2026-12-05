'use client';

import { messageFor } from '@univarse/contracts';
import { ArrowLeft, ArrowRight, Button, Notice } from '@univarse/ui';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { ApiError, client, unwrap } from '@/lib/client-api';
import { Filters, type Values } from './Filters';
import { Roll } from './Roll';
import type { Catalogues, StaffRow, Unit } from './words';

const PAGE = '50';
const EMPTY: Values = { q: '', unitId: '', categoryId: '', rankId: '', serviceState: '', statusId: '', invitable: false };

/** The address keeps the filters' ids only, never the search (a name): the desk's and the unit page's links land here. */
function addressOf(v: Values): string {
  const p = new URLSearchParams();
  for (const k of ['unitId', 'categoryId', 'rankId', 'serviceState', 'statusId'] as const) if (v[k]) p.set(k, v[k]);
  if (v.invitable) p.set('invitable', 'true');
  const qs = p.toString();
  return qs ? `/workspace/staff?${qs}` : '/workspace/staff';
}

/**
 * The staff roll: its search and filters, then a page of rows. The first page comes from the server for the filters in
 * the address; a search, another filter or another page is fetched here, through the API (whose logs and traces drop
 * query strings), so a name never reaches the address bar, the history or the edge's logs.
 */
export function RollView({
  initial,
  start,
  catalogues,
  units,
  manager,
}: {
  initial: { rows: readonly StaffRow[]; next: string | null; failed: string | null };
  start: Values;
  catalogues: Catalogues | null;
  units: readonly Unit[];
  manager: boolean;
}) {
  const router = useRouter();
  const [values, setValues] = useState<Values>(start);
  const [rows, setRows] = useState(initial.rows);
  const [next, setNext] = useState(initial.next);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const [form, setForm] = useState(0);
  const asked = useRef(0);

  const load = (v: Values, at: string | null) => {
    const n = ++asked.current;
    setBusy(true);
    setProblem(null);
    const query: Record<string, string> = { limit: PAGE };
    for (const k of ['q', 'unitId', 'categoryId', 'rankId', 'serviceState', 'statusId'] as const) if (v[k]) query[k] = v[k];
    if (v.invitable) query.invitable = 'true';
    if (at) query.cursor = at;
    unwrap(client.GET('/api/v1/staff', { params: { query } }))
      .then((r) => {
        if (n !== asked.current) return;
        setRows(r.data);
        setNext(r.page.nextCursor);
        setCursor(at);
      })
      .catch((err: unknown) => {
        if (n === asked.current) setProblem(err instanceof ApiError ? err : new ApiError(0, undefined, undefined));
      })
      .finally(() => {
        if (n === asked.current) setBusy(false);
      });
  };

  const apply = (v: Values) => {
    setValues(v);
    // Cleared: the form is drawn again from the empty values (its fields hold their own state).
    if (JSON.stringify(v) === JSON.stringify(EMPTY)) setForm((f) => f + 1);
    window.history.replaceState(null, '', addressOf(v));
    load(v, null);
  };

  const filtered = JSON.stringify(values) !== JSON.stringify(EMPTY);

  return (
    <>
      <h2 id="roll-title" className="section-title">
        {values.invitable ? 'Not invited yet' : 'The staff roll'}
      </h2>
      <Filters key={form} values={values} catalogues={catalogues} units={units} manager={manager} filtered={filtered} onApply={apply} />
      {initial.failed && rows === initial.rows ? <Notice requestId={initial.failed}>The staff roll couldn’t be loaded. Reload the page to try again.</Notice> : null}
      {problem ? <Notice requestId={problem.requestId}>{problem.code ? messageFor(problem.code) : problem.message}</Notice> : null}
      <div className="roll__live" aria-busy={busy || undefined}>
        <p className="uv-visually-hidden" role="status">
          {busy ? 'Finding staff…' : ''}
        </p>
        {initial.failed && rows === initial.rows ? null : (
          <Roll
            rows={rows}
            manager={manager}
            invitable={values.invitable}
            filtered={filtered}
            continued={cursor !== null}
            onChanged={() => {
              load(values, cursor);
              router.refresh();
            }}
          />
        )}
      </div>
      {cursor || next ? (
        <nav className="pager" aria-label="Pages of staff">
          {cursor ? (
            <Button type="button" variant="quiet" disabled={busy} onClick={() => load(values, null)}>
              <ArrowLeft size={18} />
              Back to the first page
            </Button>
          ) : null}
          {next ? (
            <Button type="button" variant="quiet" className="pager__next" disabled={busy} onClick={() => load(values, next)}>
              Next page
              <ArrowRight size={18} />
            </Button>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}
