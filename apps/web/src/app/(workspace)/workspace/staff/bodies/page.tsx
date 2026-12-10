import { ArrowLeft, ArrowRight, Card, Users } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { BODY_KIND_WORDS } from '../words';
import { NewBody } from './BodyForms';
import '../../worklist.css';
import '../staff.css';

export const metadata: Metadata = { title: 'Governance bodies' };

/** Q27: the institution's governance bodies (Council, Senate, boards), each opening on its members. */
export default async function BodiesPage() {
  await requireSession();
  const res = await serverGet((api) => api.GET('/api/v1/governance-bodies'));
  if (res.status !== 200 || !res.data) notFound();
  const { data, canManage } = res.data;
  const active = data.filter((b) => b.status === 'ACTIVE');
  const archived = data.filter((b) => b.status === 'ARCHIVED');
  const row = (b: (typeof data)[number]) => (
    <li key={b.id}>
      <Link className="list__row" href={`/workspace/staff/bodies/${b.id}`}>
        <span className="uv-icon-tile">
          <Users />
        </span>
        <span className="list__text">
          <span className="list__title">{b.name}</span>
          <span className="list__meta">
            {BODY_KIND_WORDS[b.kind]} · {b.scope === 'INSTITUTION' ? 'The whole institution' : 'One in each unit'}
          </span>
        </span>
        <ArrowRight size={20} />
      </Link>
    </li>
  );
  return (
    <div className="page staff">
      <Link className="back" href="/workspace/staff">
        <ArrowLeft size={18} />
        Staff
      </Link>
      <div className="staff__head">
        <div>
          <h1 className="page__title">Governance bodies</h1>
          <p className="page__lede">Council, Senate, the boards and committees, and who sits on them.</p>
        </div>
      </div>
      {canManage ? <NewBody /> : null}
      <Card>
        {active.length ? <ul className="list">{active.map(row)}</ul> : <p className="person__none">No governance body yet.</p>}
      </Card>
      {archived.length ? (
        <details className="disclosure">
          <summary>Archived ({archived.length})</summary>
          <Card>
            <ul className="list">{archived.map(row)}</ul>
          </Card>
        </details>
      ) : null}
    </div>
  );
}
