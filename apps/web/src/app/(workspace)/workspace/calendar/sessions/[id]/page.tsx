import { ArrowLeft, Card } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { Ribbon } from '../../Ribbon';
import { SessionDesk } from '../../SessionDesk';
import { WindowPanel } from '../../WindowPanel';
import { count, days, lagosDay, SESSION_WORDS } from '../../words';
import '../../../worklist.css';
import '../../calendar.css';

export const metadata: Metadata = { title: 'Session' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Spec 0049 Q22: one session, drawn as its year (the ribbon), with the selected window's panel beside it (`?window=`),
 * or its periods when no window is chosen. Everyone with `calendar.view` reads it; the Registry changes it. A draft is
 * the Registry's alone (the API answers 404 to anyone else).
 */
export default async function SessionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ window?: string }> }) {
  const { id } = await params;
  const { window: windowId } = await searchParams;
  await requireSession();
  const found = await serverGet((api) => api.GET('/api/v1/calendar/sessions/{id}', { params: { path: { id } } }));
  if (found.status !== 200 || !found.data) notFound();
  const s = found.data;
  const [types, chosen] = await Promise.all([
    s.canManage ? serverGet((api) => api.GET('/api/v1/calendar/types')) : Promise.resolve(null),
    windowId && UUID.test(windowId) && s.windows.some((w) => w.id === windowId) ? serverGet((api) => api.GET('/api/v1/calendar/windows/{id}', { params: { path: { id: windowId } } })) : Promise.resolve(null),
  ]);
  const w = chosen?.status === 200 && chosen.data ? chosen.data : null;
  const today = lagosDay(new Date());
  const here = `/workspace/calendar/sessions/${s.id}`;
  const statusClass = s.status === 'ACTIVE' ? 'cal-chip--on' : s.status === 'DRAFT' ? 'cal-chip--draft' : s.status === 'COMPLETED' || s.status === 'ARCHIVED' ? 'cal-chip--done' : '';
  const open = s.windows.filter((x) => x.state === 'OPEN').length;
  return (
    <div className="page page--wide cal">
      <Link className="back" href="/workspace/calendar">
        <ArrowLeft aria-hidden="true" /> Calendar
      </Link>
      <div className="cal__head">
        <div className="cal__head-text">
          <h1 className="page__title">{s.name}</h1>
          <div className="cal__chips">
            <span className={`cal-chip ${statusClass}`}>{SESSION_WORDS[s.status]}</span>
            <span className="cal-chip">{days(s.startDay, s.endDay)}</span>
            <span className="cal-chip">
              {count(s.windows.length, 'window')}
              {open ? ` · ${String(open)} open now` : ''}
            </span>
          </div>
        </div>
      </div>
      {types?.status === 200 && types.data ? <SessionDesk session={s} types={types.data} part="head" /> : null}

      <div className="cal__layout">
        <Card className="cal__card">
          <Ribbon
            session={s}
            periods={s.periods}
            windows={s.windows}
            today={today}
            selected={w?.id ?? null}
            overrides={(w?.overrideList ?? []).map((o) => ({ id: o.id, scope: o.scope.kind === 'UNIT' ? o.scope.unit.name : o.scope.programme.name, opensAt: o.opensAt, closesAt: o.closesAt }))}
            hrefFor={(x) => `${here}?window=${x}#cal-window`}
          />
          <p className="ribbon-key" aria-hidden="true">
            <span className="rkey rkey--upcoming">Upcoming</span>
            <span className="rkey rkey--open">Open</span>
            <span className="rkey rkey--closed">Closed</span>
            <span className="rkey rkey--override">An override (the chosen window’s)</span>
          </p>
        </Card>
        <aside className="cal__side" id="cal-window" aria-label={w ? `${w.typeName}, its details` : 'Periods'}>
          <Card>
            {w ? (
              <WindowPanel key={w.id + String(w.version)} window={w} sessionHref={here} />
            ) : (
              <div className="cal-panel">
                <h2 className="cal-panel__title">Periods</h2>
                {s.periods.length === 0 ? <p className="cal__note">No semesters yet. A session needs at least one before it can be made active.</p> : null}
                <SessionDesk session={s} types={types?.data ?? { periodTypes: [], windowTypes: [], canManage: false }} part="periods" />
                <p className="cal-hint">Choose a window on the ribbon to see its times, its overrides and which times apply to a programme.</p>
              </div>
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
}
