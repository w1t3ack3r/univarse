import { ArrowLeft, ArrowRight, Card, Check, Notice } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { progress, setupRows, type SetupRow } from './words';
import '../settings.css';
import './setup.css';

export const metadata: Metadata = { title: 'Setup checklist' };

const STATE = { DONE: 'Done', TO_DO: 'To do', UNKNOWN: 'Not checked' } as const;

function Row({ row }: { row: SetupRow }) {
  const inside = (
    <>
      <span className="setup__mark" data-state={row.state}>
        {row.state === 'DONE' ? <Check size={18} /> : null}
      </span>
      <span className="list__text">
        <span className="list__title">{row.title}</span>
        <span className="list__meta">{row.says}</span>
      </span>
      <span className={row.state === 'DONE' ? 'status status--on' : 'status status--wait'}>{STATE[row.state]}</span>
      {row.href ? <ArrowRight /> : null}
    </>
  );
  return (
    <li>
      {row.href ? (
        <Link className="list__row" href={row.href}>
          {inside}
        </Link>
      ) : (
        <div className="list__row">{inside}</div>
      )}
    </li>
  );
}

/** Spec 0050 Q22, C13: what's left to set up, computed from what the institution has. Nobody ticks anything, and it blocks nothing. */
export default async function SetupPage() {
  const me = await requireSession();
  const [res, products] = await Promise.all([serverGet((api) => api.GET('/api/v1/setup')), serverGet((api) => api.GET('/api/v1/products'))]);
  if (res.status === 403 || res.status === 404) notFound();
  const rows = res.status === 200 && res.data ? setupRows(res.data, me, products.data?.data ?? ['core']) : null;
  const { done, of } = progress(rows ?? []);
  return (
    <div className="page">
      <Link className="back" href="/workspace/settings">
        <ArrowLeft size={18} />
        Settings
      </Link>
      <h1 className="page__title">Setup checklist</h1>
      <p className="page__lede">What your institution needs in place. Each item ticks itself as soon as it’s done, and nothing here stops anyone working.</p>
      {rows ? (
        <Card>
          <div className="setup__sum">
            <h2 className="section-title">{res.data?.complete ? 'Everything is set up' : `${String(done)} of ${String(of)} done`}</h2>
            <span className="setup__bar" aria-hidden="true">
              <span style={{ width: `${String(of > 0 ? (done / of) * 100 : 0)}%` }} />
            </span>
          </div>
          <ul className="list">
            {rows.map((r) => (
              <Row key={r.item} row={r} />
            ))}
          </ul>
        </Card>
      ) : (
        <Notice requestId={res.requestId}>The checklist couldn’t be loaded. Reload the page to try again.</Notice>
      )}
    </div>
  );
}
