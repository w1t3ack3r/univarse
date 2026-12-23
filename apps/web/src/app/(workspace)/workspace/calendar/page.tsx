import { ArrowRight, Card } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { NewSession } from './NewSession';
import { Ribbon } from './Ribbon';
import { days, lagosDay, nextName, sessionAround, SESSION_WORDS, STATE_WORDS, windowTimes, type WindowBrief } from './words';
import '../worklist.css';
import './calendar.css';

export const metadata: Metadata = { title: 'Calendar' };

function WindowRows({ windows, href, empty }: { windows: readonly WindowBrief[]; href: (w: WindowBrief) => string; empty: string }) {
  if (windows.length === 0) return <p className="cal__note">{empty}</p>;
  return (
    <ul className="cal-rows">
      {windows.map((w) => (
        <li key={w.id}>
          <span className="cal-row__main">
            <Link className="cal-row__name" href={href(w)}>
              {w.typeName}
            </Link>
            <span className="cal-row__sub">{windowTimes(w.opensAt, w.closesAt)}</span>
          </span>
          <span className={`cal-chip cal-chip--${w.state.toLowerCase()}`}>{STATE_WORDS[w.state]}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Spec 0049 Q22: the Calendar. The active session at a glance, drawn as its year (the ribbon), with the windows open now
 * and opening next; then every session (drafts for the Registry only). States come from the server's clock (Q9, T44).
 */
export default async function CalendarPage() {
  const me = await requireSession();
  // Spec 0049 Q20: the rollover, for those who may run it (the Registrar).
  const rolls = me.permissions.includes('calendar.rollover.run');
  const [overview, list] = await Promise.all([serverGet((api) => api.GET('/api/v1/calendar')), serverGet((api) => api.GET('/api/v1/calendar/sessions'))]);
  const o = overview.status === 200 ? overview.data : null;
  const sessions = list.status === 200 && list.data ? list.data : { data: [], canManage: false };
  const active = o?.session ? await serverGet((api) => api.GET('/api/v1/calendar/sessions/{id}', { params: { path: { id: o.session?.id ?? '' } } })) : null;
  const s = active?.status === 200 ? active.data : null;
  const today = lagosDay(new Date());
  const manage = sessions.canManage;
  const latest = [...sessions.data].sort((a, b) => b.name.localeCompare(a.name))[0];
  const suggested = latest ? { name: nextName(latest.name), startDay: `${latest.name.slice(5, 9)}-09-01`, endDay: `${String(Number(latest.name.slice(5, 9)) + 1)}-08-31` } : sessionAround(today);
  const sessionHref = (id: string) => `/workspace/calendar/sessions/${id}`;
  return (
    <div className="page page--wide cal">
      <div className="cal__head">
        <div className="cal__head-text">
          <h1 className="page__title">Calendar</h1>
          <p className="page__lede">
            {s ? `${s.name} is the active session${o?.semester ? `, in its ${o.semester.name}` : ''}. Every time here is Lagos time.` : 'The institution’s sessions, their semesters and special periods, and when each window opens and closes.'}
          </p>
        </div>
        {manage ? (
          <div className="cal__actions">
            {s ? (
              <Link className="uv-btn uv-btn--quiet" href={sessionHref(s.id)}>
                Open {s.name} <ArrowRight aria-hidden="true" />
              </Link>
            ) : null}
            <NewSession suggested={suggested} lead={!s} />
          </div>
        ) : null}
        {rolls ? (
          <Link className="uv-btn uv-btn--quiet" href="/workspace/calendar/rollover">
            Roll over{s ? ` to ${nextName(s.name)}` : ''} <ArrowRight aria-hidden="true" />
          </Link>
        ) : null}
      </div>

      {s ? (
        <>
          <Card className="cal__card">
            <div className="cal__card-head">
              <h2 className="cal-panel__title">
                <Link href={sessionHref(s.id)}>{s.name}</Link>
              </h2>
              <span className="cal-row__sub">{days(s.startDay, s.endDay)}</span>
            </div>
            <Ribbon session={s} periods={s.periods} windows={s.windows} today={today} hrefFor={(x) => `${sessionHref(s.id)}?window=${x}#cal-window`} />
          </Card>
          <div className="cal-now">
            <Card>
              <h2 className="cal-panel__title">Open now</h2>
              <WindowRows windows={o?.openNow ?? []} href={(w) => `${sessionHref(w.sessionId)}?window=${w.id}`} empty="No window is open right now." />
            </Card>
            <Card>
              <h2 className="cal-panel__title">Opening next</h2>
              <WindowRows windows={o?.next ?? []} href={(w) => `${sessionHref(w.sessionId)}?window=${w.id}`} empty="Nothing else is planned this session yet." />
            </Card>
          </div>
        </>
      ) : (
        <Card>
          <div className="cal-hint">
            <h2 className="cal-panel__title">No active session yet</h2>
            <p className="cal__note">{manage ? 'Create the session, add its semesters and windows, schedule it, then make it active.' : 'When the Registry makes a session active, its windows show here.'}</p>
          </div>
        </Card>
      )}

      <Card className="cal-sessions">
        <h2 className="cal-panel__title">Sessions</h2>
        {sessions.data.length === 0 ? <p className="cal__note">None yet.</p> : null}
        <ul className="cal-rows">
          {[...sessions.data]
            .sort((a, b) => b.name.localeCompare(a.name))
            .map((x) => (
              <li key={x.id}>
                <span className="cal-row__main">
                  <Link href={sessionHref(x.id)}>{x.name}</Link>
                  <span className="cal-row__sub">{days(x.startDay, x.endDay)}</span>
                </span>
                <span className={`cal-chip ${x.status === 'ACTIVE' ? 'cal-chip--on' : x.status === 'DRAFT' ? 'cal-chip--draft' : x.status === 'COMPLETED' || x.status === 'ARCHIVED' ? 'cal-chip--done' : ''}`}>{SESSION_WORDS[x.status]}</span>
                <ArrowRight aria-hidden="true" className="cal-row__go" />
              </li>
            ))}
        </ul>
      </Card>
    </div>
  );
}
