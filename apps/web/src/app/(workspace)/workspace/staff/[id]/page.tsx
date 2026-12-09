import { ArrowLeft, Card, Clock } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { AppointmentBoard, ChangeTerm } from '../AppointmentActions';
import { ServiceChip } from '../Roll';
import { TermLanes, type Bar, type Lane } from '../TermLanes';
import { ACCOUNT_WORDS, day, HOLD_WORDS, fullName, instant, isUuid, place, POSITION_WORDS, today, type Appointment } from '../words';
import { History } from './History';
import { PersonActions } from './PersonActions';
import { Roles } from './Roles';
import '../../worklist.css';
import '../staff.css';

export const metadata: Metadata = { title: 'Staff member' };

const initials = (s: { firstName: string; surname: string }) => `${s.firstName[0] ?? ''}${s.surname[0] ?? ''}`.toUpperCase();

/**
 * Spec 0044 PR C: a staff member's page. What shows is what the API returned for the caller (Q20): a viewer (an HOD)
 * sees the person, their units, offices and memberships, and whether they're in service; a manager also sees contact
 * details, the exact status, the account and its holds, roles with their source and the history, and acts on them.
 */
export default async function StaffMemberPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireSession();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const res = await serverGet((api) => api.GET('/api/v1/staff/{id}', { params: { path: { id } } }));
  if (res.status !== 200 || !res.data) notFound();
  const s = res.data;
  const manager = s.can.manage;
  const held = (p: string) => me.permissions.includes(p) || (me.unitPermissions ?? []).includes(p);

  const [appointments, history, roles, roleOptions, catalogues, units] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/appointments', { params: { query: { staffId: id, current: s.can.appoint ? 'false' : 'true', limit: '200' } } })),
    manager ? serverGet((api) => api.GET('/api/v1/staff/{id}/history', { params: { path: { id } } })) : null,
    manager ? serverGet((api) => api.GET('/api/v1/staff/{id}/roles', { params: { path: { id } } })) : null,
    s.can.grant ? serverGet((api) => api.GET('/api/v1/staff/roles')) : null,
    manager ? serverGet((api) => api.GET('/api/v1/staff/catalogues')) : null,
    manager && held('org.unit.view') ? serverGet((api) => api.GET('/api/v1/org/units')) : null,
  ]);
  const t = today();
  const terms = (appointments.data?.data ?? []).filter((a) => !a.cancelled);
  const bar = (a: Appointment): Bar => ({
    id: a.id,
    from: a.startsOn,
    to: a.endsOn,
    kind: a.endedAt ? 'ended' : a.acting ? (a.coversAppointmentId ? 'cover' : 'acting') : 'term',
    who: a.acting ? `Acting ${a.office.name}` : a.office.name,
    note: a.endedAt ? `ended ${instant(a.endedAt)}` : undefined,
  });
  const running = (a: Appointment) => !a.endedAt && (a.endsOn === null || a.endsOn >= t);
  const lanes: Lane[] = [];
  for (const a of terms) {
    const key = `${a.office.id}:${a.unit?.id ?? ''}`;
    let lane = lanes.find((l) => l.key === key);
    if (!lane) {
      lane = { key, title: a.office.name, sub: place(a.unit), bars: [] };
      lanes.push(lane);
    }
    (lane.bars as Bar[]).push(bar(a));
  }
  if (s.can.appoint)
    for (const lane of lanes) {
      const live = terms.filter((a) => `${a.office.id}:${a.unit?.id ?? ''}` === lane.key && running(a));
      if (live.length)
        lane.actions = live.map((a) => <ChangeTerm key={a.id} appointment={a} label={live.length > 1 ? `Change the term from ${day(a.startsOn)}` : 'Change the term'} />);
    }
  const account = s.account;
  const cat = catalogues?.status === 200 && catalogues.data ? catalogues.data : null;
  const names = new Map<string, string>(
    cat
      ? [
          ...cat.categories,
          ...cat.cadres,
          ...cat.cadres.flatMap((c) => c.ranks),
          ...cat.grades,
          ...cat.employmentTypes,
          ...cat.employmentStatuses,
        ].map((e) => [e.id, e.name])
      : [],
  );

  return (
    <div className="page page--wide staff person">
      <Link className="back" href="/workspace/staff">
        <ArrowLeft size={18} />
        Staff
      </Link>

      <Card className="person__card">
        <div className="person__head">
          <span className="person__initials" aria-hidden="true">
            {initials(s)}
          </span>
          <div className="person__who">
            <h1 className="person__name">{fullName(s)}</h1>
            <p className="person__line">
              <span className="person__number">{s.staffNumber}</span>
              <ServiceChip state={s.serviceState} />
              {s.status ? <span className="person__status">{s.status.name}</span> : null}
            </p>
            <p className="person__sub">
              {[s.rank?.name, s.units.find((u) => u.primary)?.unit.name].filter(Boolean).join(', ') || 'No rank or unit recorded'}
            </p>
          </div>
        </div>
        {account ? (
          <p className="person__account">
            <span className={`status ${account.state === 'ACTIVE' ? 'status--on' : 'status--off'}`}>{ACCOUNT_WORDS[account.state]}</span>
            {account.state === 'PENDING_ACTIVATION' ? <span>{account.invitedAt ? `Invited ${instant(account.invitedAt)}` : 'Not invited yet'}</span> : null}
            {account.holds.map((h) => (
              <span key={`${h.reason}${h.placedAt}`} className="person__hold">
                <Clock size={16} />
                Held: {HOLD_WORDS[h.reason] ?? 'on hold'}, since {instant(h.placedAt)}
              </span>
            ))}
            {account.heldEmailChange ? <span className="person__hold">An email change waits for a second person</span> : null}
          </p>
        ) : null}
        {manager ? (
          <PersonActions
            view={s}
            catalogues={cat}
            units={units?.status === 200 && units.data ? units.data.data.filter((u) => u.parentId !== null && u.state === 'ACTIVE') : []}
          />
        ) : null}
      </Card>

      <div className="person__grid">
        <Card className="person__section">
          <h2 className="section-title">Record</h2>
          <dl className="facts">
            <div>
              <dt>Category</dt>
              <dd>{s.category?.name ?? 'Not set'}</dd>
            </div>
            <div>
              <dt>Cadre</dt>
              <dd>{s.cadre?.name ?? 'Not set'}</dd>
            </div>
            <div>
              <dt>Rank</dt>
              <dd>{s.rank?.name ?? 'Not set'}</dd>
            </div>
            {manager ? (
              <>
                <div>
                  <dt>Grade</dt>
                  <dd>{s.grade?.name ?? 'Not set'}</dd>
                </div>
                <div>
                  <dt>Employment</dt>
                  <dd>{s.employmentType?.name ?? 'Not set'}</dd>
                </div>
                <div>
                  <dt>Email</dt>
                  <dd className="facts__wrap">{s.email ?? 'None'}</dd>
                </div>
                <div>
                  <dt>Phone</dt>
                  <dd>{s.phone ?? 'None'}</dd>
                </div>
              </>
            ) : null}
          </dl>
        </Card>

        <Card className="person__section">
          <h2 className="section-title">Units</h2>
          <ul className="plain-rows">
            {s.units.map((u) => (
              <li key={u.unit.id} className="plain-row">
                <span className="plain-row__main">
                  {u.unit.name}
                  {u.unit.code ? <span className="code-chip">{u.unit.code}</span> : null}
                </span>
                <span className="plain-row__meta">
                  {u.primary ? 'Primary unit' : 'Joint appointment'} · since {day(u.startsOn)}
                </span>
              </li>
            ))}
            {s.units.length === 0 ? <li className="plain-row plain-row--none">No current unit.</li> : null}
          </ul>
        </Card>
      </div>

      <Card className="person__section">
        <h2 className="section-title">Offices</h2>
        {lanes.length ? (
          <AppointmentBoard>
            <TermLanes lanes={lanes} today={t} label={`${fullName(s)}’s offices over time`} />
          </AppointmentBoard>
        ) : (
          <p className="person__none">{s.can.appoint ? 'No offices in this period.' : 'Holds no office now.'}</p>
        )}
      </Card>

      {s.memberships.length ? (
        <Card className="person__section">
          <h2 className="section-title">Governance bodies</h2>
          <ul className="plain-rows">
            {s.memberships.map((m) => (
              <li key={m.membershipId} className="plain-row">
                <Link className="plain-row__main plain-row__link" href={`/workspace/staff/bodies/${m.body.id}`}>
                  {m.body.name}
                </Link>
                <span className="plain-row__meta">
                  {POSITION_WORDS[m.position]}
                  {m.unit ? `, ${m.unit.name}` : ''} · {m.endsOn ? `${day(m.startsOn)} to ${day(m.endsOn)}` : `since ${day(m.startsOn)}`}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {roles?.status === 200 && roles.data ? (
        <Roles staff={s} grants={roles.data.data} options={roleOptions?.status === 200 && roleOptions.data ? roleOptions.data.data : null} />
      ) : null}

      {history?.status === 200 && history.data ? <History history={history.data} names={names} /> : null}
    </div>
  );
}
