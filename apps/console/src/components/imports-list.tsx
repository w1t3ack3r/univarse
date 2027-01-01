'use client';

import type { PlatformImport, PlatformImports } from '@univarse/contracts';
import { Button, Notice } from '@univarse/ui';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, asApiError, type ApiError } from '../lib/api';
import { when } from '../lib/device';
import { counted, importerLabel, standing } from '../lib/imports';

/**
 * Spec 0051 Q21, Q24: imports, newest first, a page at a time. Counts, states and times only, and nothing to press but
 * "Show more": an import belongs to its institution, which cancels or finishes it on its own page.
 */
export function ImportsList({ path, query, again = 0, one = false, empty }: { path: string; query: string; again?: number; one?: boolean; empty: string }) {
  const [rows, setRows] = useState<PlatformImport[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  /** Which list is on the page: an answer for an earlier one is dropped, a first page or a next one. */
  const list = useRef(0);
  const url = (after?: string) => {
    const s = new URLSearchParams(query);
    if (after) s.set('cursor', after);
    return s.size ? `${path}?${s.toString()}` : path;
  };

  useEffect(() => {
    const mine = ++list.current; // on a slow network an older search can answer after a newer one
    setRows(null);
    setCursor(null);
    setMore(false);
    setError(null);
    api<PlatformImports>('GET', url())
      .then((r) => {
        if (list.current !== mine) return;
        setRows(r.data);
        setCursor(r.page.nextCursor);
      })
      .catch((err: unknown) => {
        if (list.current === mine) setError(asApiError(err));
      });
    return () => {
      list.current++;
    };
    // `url` reads exactly `path` and `query`; `again` asks for the same list anew.
  }, [path, query, again]);

  const loadMore = () => {
    if (!cursor) return;
    const mine = list.current;
    setMore(true);
    setError(null);
    api<PlatformImports>('GET', url(cursor))
      .then((r) => {
        if (list.current !== mine) return;
        setRows((held) => [...(held ?? []), ...r.data]);
        setCursor(r.page.nextCursor);
      })
      .catch((err: unknown) => {
        if (list.current === mine) setError(asApiError(err));
      })
      .finally(() => {
        if (list.current === mine) setMore(false);
      });
  };

  return (
    <>
      {error ? <Notice requestId={error.requestId}>{error.message}</Notice> : null}
      {rows === null && !error ? <div className="pc-skeleton pc-skeleton--body" aria-hidden="true" /> : null}
      {rows?.length === 0 ? <p className="pc-empty">{empty}</p> : null}
      {rows && rows.length > 0 ? (
        <table className="pc-table pc-imports">
          <thead>
            <tr>
              <th scope="col">Import</th>
              <th scope="col">Where it stands</th>
              <th scope="col" className="pc-table__num">Created</th>
              <th scope="col" className="pc-table__num">Already there</th>
              <th scope="col" className="pc-table__num">Skipped</th>
              <th scope="col" className="pc-table__num">In error</th>
              <th scope="col">Last moved</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => (
              <ImportRow key={i.id} i={i} one={one} />
            ))}
          </tbody>
        </table>
      ) : null}
      {cursor ? (
        <div className="pc-row-actions pc-row-actions--start">
          <Button type="button" variant="quiet" pending={more} onClick={loadMore}>
            Show more
          </Button>
        </div>
      ) : null}
    </>
  );
}

function ImportRow({ i, one }: { i: PlatformImport; one: boolean }) {
  const s = standing(i);
  return (
    <tr>
      <td>
        <span className="pc-table__strong">{importerLabel(i.importer)}</span>
        {one ? null : (
          <Link className="uv-link pc-imports__who" href={`/institutions/${i.institution.id}`}>
            {i.institution.name ?? i.institution.slug ?? 'An institution'}
          </Link>
        )}
        <span className="pc-imports__line">Started {when(i.startedAt)}</span>
      </td>
      <td>
        <span className={`pc-status ${s.tone}`}>{s.label}</span>
        <span className="pc-imports__line">{s.line}</span>
      </td>
      <Count label="Created" n={i.created} />
      <Count label="Already there" n={i.existing} />
      <Count label="Skipped" n={i.skipped} />
      <Count label="In error" n={i.errors} />
      <td data-label="Last moved">{when(i.changedAt)}</td>
    </tr>
  );
}

function Count({ label, n }: { label: string; n: number | null }) {
  return (
    <td data-label={label} data-none={n === null ? '' : undefined} className="pc-table__num">
      {counted(n)}
    </td>
  );
}
