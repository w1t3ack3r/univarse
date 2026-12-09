import { ArrowLeft, Card } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { BODY_KIND_WORDS, day, isUuid, POSITION_WORDS } from '../../words';
import { BodyActions, EndMember } from '../BodyForms';
import '../../../worklist.css';
import '../../staff.css';

export const metadata: Metadata = { title: 'Governance body' };

const RANK = { CHAIR: 0, SECRETARY: 1, MEMBER: 2 } as const;

/** One body and its current members in the caller's scope; those who manage bodies add, end, rename and archive. */
export default async function BodyPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireSession();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const res = await serverGet((api) => api.GET('/api/v1/governance-bodies/{id}', { params: { path: { id } } }));
  if (res.status !== 200 || !res.data) notFound();
  const b = res.data;
  const canManage = me.permissions.includes('governance.body.manage');
  const units = canManage && b.scope === 'UNIT' ? await serverGet((api) => api.GET('/api/v1/org/units')) : null;
  const members = [...b.members].sort((x, y) => RANK[x.position] - RANK[y.position] || x.staff.name.localeCompare(y.staff.name));
  return (
    <div className="page staff">
      <Link className="back" href="/workspace/staff/bodies">
        <ArrowLeft size={18} />
        Governance bodies
      </Link>
      <div className="staff__head">
        <div>
          <h1 className="page__title">{b.name}</h1>
          <p className="page__lede">
            {BODY_KIND_WORDS[b.kind]} body · {b.scope === 'INSTITUTION' ? 'the whole institution' : 'one in each unit'}
            {b.status === 'ARCHIVED' ? ' · archived' : ''}
          </p>
        </div>
      </div>
      {canManage ? (
        <BodyActions body={b} etag={`"v${String(b.version)}"`} units={units?.status === 200 && units.data ? units.data.data.filter((u) => u.parentId !== null && u.state === 'ACTIVE') : []} />
      ) : null}
      <Card>
        <h2 className="section-title">Members ({members.length})</h2>
        <ul className="plain-rows">
          {members.map((m) => (
            <li key={m.id} className="plain-row plain-row--split">
              <span className="plain-row__text">
                <Link className="plain-row__main plain-row__link" href={`/workspace/staff/${m.staff.id}`}>
                  {m.staff.name}
                </Link>
                <span className="plain-row__meta">
                  {POSITION_WORDS[m.position]}
                  {m.exOfficio ? ' (ex officio)' : ''}
                  {m.unit ? `, ${m.unit.name}` : ''} · {m.endsOn ? `${day(m.startsOn)} to ${day(m.endsOn)}` : `since ${day(m.startsOn)}`}
                </span>
              </span>
              {canManage ? <EndMember bodyId={b.id} member={m} /> : null}
            </li>
          ))}
          {members.length === 0 ? <li className="plain-row plain-row--none">No members you can see.</li> : null}
        </ul>
      </Card>
    </div>
  );
}
