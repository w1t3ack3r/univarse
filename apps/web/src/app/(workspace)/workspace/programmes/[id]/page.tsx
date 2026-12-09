import { ArrowRight, ChevronRight } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { duration, fullName, instant, day, STATUSES, STUDY_MODES } from '../words';
import { Accreditation } from './Accreditation';
import { Coordinator, type Holder } from './Coordinator';
import { Ladder } from './Ladder';
import { ProgrammeActions } from './ProgrammeActions';
import '../../worklist.css';
import '../../staff/staff.css';
import '../catalogue.css';

export const metadata: Metadata = { title: 'Programme' };

const CHANGE_WORDS: Record<string, string> = {
  CREATED: 'Set up',
  RENAMED: 'Renamed',
  DESCRIBED: 'Description changed',
  AWARD_CORRECTED: 'Award corrected',
  DURATIONS_CHANGED: 'Durations changed',
  GRADUATION_UNITS_CHANGED: 'Units to graduate changed',
  FIRST_SESSION_CHANGED: 'First session changed',
  CODE_CORRECTED: 'Code corrected',
  CODE_CHANGED: 'Code changed',
  OWNER_CHANGED: 'Owner changed',
  PARTICIPANTS_CHANGED: 'Participating units changed',
  ENTRY_ROUTES_CHANGED: 'Entry routes changed',
  OPTIONS_CHANGED: 'Options changed',
  PROGRESSIONS_CHANGED: 'HND links changed',
  ACTIVATED: 'Made active',
  PHASED_OUT: 'Phasing out',
  CLOSED: 'Closed',
  REOPENED: 'Planned again',
};

/**
 * Spec 0047 PR D1: one programme. Its facts, the ladder of its levels with each entry route arriving at its rung, its
 * options or combinations, its ND → HND links (a separate relationship, never a rung), accreditation, the coordinator
 * and the history. What's drawn follows what the person may see and do; the API decides every change.
 */
export default async function ProgrammePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await requireSession();
  const held = (p: string) => me.permissions.includes(p) || (me.unitPermissions ?? []).includes(p);
  const seesStaff = held('staff.profile.view');
  const appointer = held('staff.appointment.manage');

  const found = await serverGet((api) => api.GET('/api/v1/programmes/{id}', { params: { path: { id } } }));
  if (found.status !== 200 || !found.data) notFound();
  const p = found.data;
  const manage = p.can.manage;

  const [history, accreditation, appointments, offices, settings, units, others] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/programmes/{id}/history', { params: { path: { id } } })),
    p.accreditation !== null ? serverGet((api) => api.GET('/api/v1/programmes/{id}/accreditation', { params: { path: { id } } })) : null,
    seesStaff ? serverGet((api) => api.GET('/api/v1/appointments', { params: { query: { programmeId: id } } })) : null,
    seesStaff ? serverGet((api) => api.GET('/api/v1/offices')) : null,
    manage ? serverGet((api) => api.GET('/api/v1/catalogue/settings')) : null,
    manage ? serverGet((api) => api.GET('/api/v1/org/units')) : null,
    manage && p.qualification.family === 'nd' ? serverGet((api) => api.GET('/api/v1/programmes', { params: { query: { limit: '100' } } })) : null,
  ]);

  const office = (offices?.data?.data ?? []).find((o) => o.onProgramme && o.status === 'ACTIVE') ?? null;
  const holders: Holder[] = (appointments?.data?.data ?? [])
    .filter((a) => a.programme?.id === id && (office === null || a.office.id === office.id))
    .map((a) => ({ id: a.id, acting: a.acting, startsOn: a.startsOn, endsOn: a.endsOn, staff: { id: a.staff.id, name: a.staff.name } }));
  const unitChoices = (units?.data?.data ?? []).filter((u) => u.parentId !== null && u.state === 'ACTIVE').map((u) => ({ id: u.id, name: u.name, code: u.code })).sort((a, b) => a.name.localeCompare(b.name));
  const hnd = (others?.data?.data ?? []).filter((x) => x.qualification.family === 'hnd').map((x) => ({ id: x.id, name: x.name, code: x.code, abbreviation: x.qualification.abbreviation }));
  const rows = history.status === 200 && history.data ? history.data.data : [];

  return (
    <div className="page page--wide catalogue">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href="/workspace/programmes">Programmes</Link>
        <ChevronRight size={16} />
        <span aria-current="page">{fullName(p)}</span>
      </nav>

      <header className="uv-card phead">
        <div className="phead__title">
          <h1 className="phead__name">{p.name}</h1>
          <p className="phead__award">
            {p.qualification.abbreviation} · {p.qualification.name}
          </p>
        </div>
        <div className="phead__chips">
          {p.code ? <span className="code-chip">{p.code}</span> : <span className="plist__none">No code yet{p.suggestedCode ? ` (suggested: ${p.suggestedCode})` : ''}</span>}
          <span className={`pstatus pstatus--${p.status.toLowerCase()}`}>{STATUSES[p.status]}</span>
          <span className="phead__fact">{STUDY_MODES[p.studyMode]}</span>
          <span className="phead__fact">{duration(p.normalSemesters)}</span>
        </div>
        <p className="phead__owner">
          Owned by <strong>{p.owner.name}</strong>
          {p.participants.length > 0 ? `, with ${p.participants.map((u) => u.name).join(', ')}` : ''}
        </p>
        {p.description ? <p className="phead__about">{p.description}</p> : null}
        {manage ? <ProgrammeActions p={p} settings={settings?.data ?? null} units={unitChoices} hnd={hnd} /> : null}
      </header>

      <div className="pgrid">
        <section className="uv-card pcard" aria-labelledby="ladder-title">
          <h2 id="ladder-title" className="pcard__title">
            Levels and entry routes
          </h2>
          <Ladder p={p} />
          {p.leadsTo.length > 0 || p.ledFrom.length > 0 ? (
            <div className="bridge" aria-labelledby="bridge-title">
              <h3 id="bridge-title" className="bridge__title">
                Beyond this programme
              </h3>
              <p className="bridge__lede">Another programme, not a level of this one.</p>
              <ul className="bridge__links">
                {p.leadsTo.map((l) => (
                  <li key={l.programme.id} className="bridge__link">
                    <span className="bridge__dir">Leads to</span>
                    <Link className="plain-row__link" href={`/workspace/programmes/${l.programme.id}`}>
                      {l.programme.name}
                      {l.programme.code ? ` (${l.programme.code})` : ''}
                    </Link>
                    <ArrowRight size={16} />
                    {l.conditions ? <span className="bridge__conditions">{l.conditions}</span> : null}
                  </li>
                ))}
                {p.ledFrom.map((l) => (
                  <li key={l.id} className="bridge__link">
                    <span className="bridge__dir">Comes from</span>
                    <Link className="plain-row__link" href={`/workspace/programmes/${l.id}`}>
                      {l.name}
                      {l.code ? ` (${l.code})` : ''}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>

        <div className="pside">
          <section className="uv-card pcard" aria-labelledby="facts-title">
            <h2 id="facts-title" className="pcard__title">
              Durations
            </h2>
            <dl className="pfacts">
              <div>
                <dt>Normal</dt>
                <dd>{duration(p.normalSemesters)}</dd>
              </div>
              <div>
                <dt>Shortest</dt>
                <dd>{duration(p.minSemesters)}</dd>
              </div>
              <div>
                <dt>Longest</dt>
                <dd>{duration(p.maxSemesters)}</dd>
              </div>
              <div>
                <dt>Units to graduate</dt>
                <dd>{p.graduationUnits ?? 'Not set'}</dd>
              </div>
              <div>
                <dt>First session</dt>
                <dd>{p.firstSession ?? 'Not set'}</dd>
              </div>
              <div>
                <dt>Set up</dt>
                <dd>{day(p.createdOn)}</dd>
              </div>
            </dl>
          </section>

          {accreditation?.status === 200 && accreditation.data ? (
            <section className="uv-card pcard" aria-labelledby="acc-title">
              <h2 id="acc-title" className="pcard__title">
                Accreditation
              </h2>
              <Accreditation
                programmeId={p.id}
                standings={accreditation.data.standings}
                records={accreditation.data.data}
                canManage={accreditation.data.canManage}
                regulators={accreditation.data.standings.map((s) => ({ key: s.regulator, name: s.name }))}
              />
            </section>
          ) : null}

          {seesStaff ? (
            <section className="uv-card pcard" aria-labelledby="coord-title">
              <h2 id="coord-title" className="pcard__title">
                {office?.name ?? 'Programme Coordinator'}
              </h2>
              <Coordinator programmeId={p.id} officeId={office?.id ?? null} officeName={office?.name ?? 'Programme Coordinator'} holders={holders} canAppoint={appointer} />
            </section>
          ) : null}

          {p.options.length > 0 ? (
            <section className="uv-card pcard" aria-labelledby="options-title">
              <h2 id="options-title" className="pcard__title">
                {p.qualification.family === 'nce' ? 'Subject combinations' : 'Options'}
              </h2>
              <ul className="plain-rows">
                {p.options.map((o) => (
                  <li key={o.id} className="plain-row" data-archived={o.status === 'ARCHIVED' || undefined}>
                    <span className="plain-row__main">
                      {o.label}
                      {o.code ? <span className="code-chip">{o.code}</span> : null}
                      {o.status === 'ARCHIVED' ? <span className="plist__none">Archived</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>

      <section className="uv-card pcard" aria-labelledby="history-title">
        <h2 id="history-title" className="pcard__title">
          History
        </h2>
        <details className="phistory">
          <summary>{rows.length === 1 ? 'One change' : `${String(rows.length)} changes`}, newest first</summary>
          <ul className="plain-rows">
            {rows.map((h) => (
              <li key={h.id} className="plain-row">
                <span className="plain-row__main">{h.kinds.map((k) => CHANGE_WORDS[k] ?? k).join(', ')}</span>
                <span className="plain-row__meta">
                  From {day(h.effectiveFrom)}, recorded {instant(h.recordedAt)}
                  {h.actor ? ` by ${h.actor.displayName}` : ''}
                </span>
                {h.reason ? <span className="plain-row__meta">Reason: {h.reason}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      </section>
    </div>
  );
}
