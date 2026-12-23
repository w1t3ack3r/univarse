import { ArrowLeft, Card } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { moment, nextName } from '../words';
import { runChip, runWords } from './parts';
import { StartRollover } from './StartRollover';
import '../../worklist.css';
import '../calendar.css';

export const metadata: Metadata = { title: 'Rollover' };

const OPEN = new Set(['CONFIRMED', 'RUNNING', 'AWAITING_ACTIVATION', 'PARTIAL']);

/**
 * Spec 0049 Q15–Q20: the session rollover, the Registrar's (`calendar.rollover.run`). One run is open at a time: while one
 * is, this page leads to it; otherwise it starts a dry run to the session after the active one.
 */
export default async function RolloverPage() {
  await requireSession();
  const [runs, overview] = await Promise.all([serverGet((api) => api.GET('/api/v1/calendar/rollover')), serverGet((api) => api.GET('/api/v1/calendar'))]);
  if (runs.status === 403 || runs.status === 404 || !runs.data) notFound();
  const open = runs.data.data.find((r) => OPEN.has(r.status));
  const active = overview.status === 200 ? overview.data?.session : null;
  return (
    <div className="page page--wide cal">
      <Link className="back" href="/workspace/calendar">
        <ArrowLeft aria-hidden="true" /> Calendar
      </Link>
      <div className="cal__head-text">
        <h1 className="page__title">Rollover</h1>
        <p className="page__lede">
          Move the institution into its next session: a dry run first, then the new session prepared a year on, checked, reviewed by you, and activated when you say.
        </p>
      </div>
      <Card>
        {open ? (
          <div className="cal-hint">
            <h2 className="cal-panel__title">A rollover is under way</h2>
            <p className="cal__note">
              To {open.targetName}: {runWords(open.status).toLowerCase()}. Finish or cancel it before starting another.
            </p>
            <Link className="uv-btn uv-btn--action" href={`/workspace/calendar/rollover/${open.id}`}>
              Open the rollover to {open.targetName}
            </Link>
          </div>
        ) : (
          <div className="cal-hint">
            <h2 className="cal-panel__title">{active ? `From ${active.name}` : 'No session is active'}</h2>
            <p className="cal__note">
              {active
                ? `A dry run says what rolling over to ${nextName(active.name)} would do, and changes nothing.`
                : 'There’s nothing to copy from: set the new session up first (its semesters and windows), then roll over to it to check and activate it.'}
            </p>
            <StartRollover suggested={active ? nextName(active.name) : ''} />
          </div>
        )}
      </Card>
      {runs.data.data.length ? (
        <Card className="cal-sessions">
          <h2 className="cal-panel__title">Runs</h2>
          <ul className="cal-rows">
            {runs.data.data.map((r) => (
              <li key={r.id}>
                <span className="cal-row__main">
                  <Link href={`/workspace/calendar/rollover/${r.id}`}>
                    {r.sourceName ? `${r.sourceName} to ${r.targetName}` : `To ${r.targetName}`}
                  </Link>
                  <span className="cal-row__sub">
                    {r.startedBy.displayName} · {moment(r.startedAt)}
                  </span>
                </span>
                <span className={`cal-chip ${runChip(r.status)}`}>{runWords(r.status)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
