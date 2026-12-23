import { ArrowRight, ChevronRight } from '@univarse/ui';
import { institutionSessions } from '../../calendar/institution-sessions';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { duration, fullName, instant, day, STATUSES, STUDY_MODES } from '../words';
import { Accreditation } from './Accreditation';
import { Coordinator, type Holder } from './Coordinator';
import { Curricula } from './Curricula';
import { Ladder } from './Ladder';
import { ProgrammeActions } from './ProgrammeActions';
import { ProgrammeWindows } from './ProgrammeWindows';
import '../../worklist.css';
import '../../staff/staff.css';
import '../catalogue.css';
import '../../curricula/curricula.css';
import '../../calendar/calendar.css';

export const metadata: Metadata = { title: 'Programme' };

type HndChoice = { id: string; name: string; code: string | null; abbreviation: string };

/** One page of a qualification's programmes (the list's pages hold at most 100). */
const programmesOf = (qualificationId: string, cursor: string | null) =>
  serverGet((api) => api.GET('/api/v1/programmes', { params: { query: { qualificationId, limit: '100', ...(cursor ? { cursor } : {}) } } }));
type ProgrammesPage = Awaited<ReturnType<typeof programmesOf>>;

/** Every programme of the given qualifications, a page at a time. */
async function hndChoices(qualificationIds: readonly string[]): Promise<HndChoice[]> {
  const out: HndChoice[] = [];
  for (const qualificationId of qualificationIds) {
    let cursor: string | null = null;
    do {
      const page: ProgrammesPage = await programmesOf(qualificationId, cursor);
      if (page.status !== 200 || !page.data) break;
      for (const x of page.data.data) out.push({ id: x.id, name: x.name, code: x.code, abbreviation: x.qualification.abbreviation });
      cursor = page.data.page.nextCursor;
    } while (cursor !== null);
  }
  return out;
}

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
  const heldHere = (p: string) => held(p) || (me.programmePermissions ?? []).includes(p);
  const seesStaff = held('staff.profile.view');
  const appointer = held('staff.appointment.manage');

  const found = await serverGet((api) => api.GET('/api/v1/programmes/{id}', { params: { path: { id } } }));
  if (found.status !== 200 || !found.data) notFound();
  const p = found.data;
  const manage = p.can.manage;
  // Spec 0049 Q13: its windows this session, for anyone who reads the calendar (every role).
  const windows = held('calendar.view') || (me.programmePermissions ?? []).includes('calendar.view') ? await serverGet((api) => api.GET('/api/v1/calendar/applies', { params: { query: { programmeId: p.id } } })) : null;

  const [history, accreditation, appointments, offices, settings, units, curricula] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/programmes/{id}/history', { params: { path: { id } } })),
    p.accreditation !== null ? serverGet((api) => api.GET('/api/v1/programmes/{id}/accreditation', { params: { path: { id } } })) : null,
    seesStaff ? serverGet((api) => api.GET('/api/v1/appointments', { params: { query: { programmeId: id } } })) : null,
    seesStaff ? serverGet((api) => api.GET('/api/v1/offices')) : null,
    manage ? serverGet((api) => api.GET('/api/v1/catalogue/settings')) : null,
    manage ? serverGet((api) => api.GET('/api/v1/org/units')) : null,
    // Spec 0048 Q25: answered only while Academics is on and the person may read curricula; otherwise no section.
    serverGet((api) => api.GET('/api/v1/curricula', { params: { query: { programmeId: id, limit: '100' } } })),
  ]);

  const office = (offices?.data?.data ?? []).find((o) => o.onProgramme && o.status === 'ACTIVE') ?? null;
  const holders: Holder[] = (appointments?.data?.data ?? [])
    .filter((a) => a.programme?.id === id && (office === null || a.office.id === office.id))
    .map((a) => ({ id: a.id, acting: a.acting, startsOn: a.startsOn, endsOn: a.endsOn, staff: { id: a.staff.id, name: a.staff.name } }));
  const unitChoices = (units?.data?.data ?? []).filter((u) => u.parentId !== null && u.state === 'ACTIVE').map((u) => ({ id: u.id, name: u.name, code: u.code })).sort((a, b) => a.name.localeCompare(b.name));
  // Q13: an ND programme's HND choices, every one of each HND qualification (a polytechnic may have hundreds of programmes),
  // and the ones it already leads to, whatever their status.
  const hnd = manage && p.qualification.family === 'nd' ? await hndChoices((settings?.data?.qualifications ?? []).filter((q) => q.family === 'hnd').map((q) => q.id)) : [];
  for (const l of p.leadsTo) if (!hnd.some((h) => h.id === l.programme.id)) hnd.push({ id: l.programme.id, name: l.programme.name, code: l.programme.code, abbreviation: 'HND' });
  // The coordinator is shown only when the appointments answered: out of the viewer's scope, saying "none" would be false.
  const knowsCoordinator = appointments?.status === 200;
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

          {windows?.status === 200 && windows.data ? (
            <section className="uv-card pcard" aria-labelledby="windows-title">
              <h2 id="windows-title" className="pcard__title">
                This session’s windows
              </h2>
              <ProgrammeWindows data={windows.data} />
            </section>
          ) : null}

          {knowsCoordinator ? (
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

      {curricula.status === 200 && curricula.data ? (
        <Curricula programmeId={p.id} rows={curricula.data.data} more={curricula.data.page.nextCursor !== null} canStart={heldHere('curriculum.version.prepare') && p.status !== 'CLOSED'} own={await institutionSessions()} />
      ) : null}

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
