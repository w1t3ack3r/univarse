import Link from 'next/link';
import type { CSSProperties } from 'react';
import { bandRows, groups, monthTicks, scale, todayAt, windowSpan } from './ribbon-layout';
import { count, days, STATE_WORDS, windowTimes, type PeriodView, type WindowBrief } from './words';

/** An override drawn under the selected window: its scope and times (only the selected window's are loaded). */
export interface RibbonOverride {
  readonly id: string;
  readonly scope: string;
  readonly opensAt: string;
  readonly closesAt: string;
}

/**
 * Spec 0049 PR C, the year ribbon (the owner's choice): the session as one ribbon over its months, semesters and
 * special periods as bands, every window a bar in its period's group, today a deep line. A bar is the link that selects
 * its window (`?window=`), so the panel beside it opens on the server and the choice survives a reload. Every bar says
 * its dates and state in words, so on a phone, and to a screen reader, the ribbon reads as a list of windows.
 */
export function Ribbon({
  session,
  periods,
  windows,
  today,
  selected,
  overrides,
  hrefFor,
  still = false,
}: {
  session: { name: string; startDay: string; endDay: string };
  periods: readonly PeriodView[];
  windows: readonly WindowBrief[];
  today: string;
  selected?: string | null;
  overrides?: readonly RibbonOverride[];
  hrefFor: (windowId: string) => string;
  /** A plan drawn, not a session: bars are text, not links (the rollover's dry run). */
  still?: boolean;
}) {
  const s = scale(session);
  const now = todayAt(session, today);
  const ticks = monthTicks(session);
  const ribbonPeriods = periods.map((p) => ({ id: p.id, name: p.name, special: p.special, number: p.number, startDay: p.startDay, endDay: p.endDay }));
  const bands = bandRows(ribbonPeriods);
  const lanes = groups(ribbonPeriods, windows);
  const style = { '--now': now === null ? '-10%' : `${String(now)}%` } as CSSProperties;
  return (
    <div className="ribbon" role="group" aria-label={`${session.name}: ${days(session.startDay, session.endDay)}`} style={style} data-today={now === null ? undefined : ''}>
      <div className="ribbon__row ribbon__axis" aria-hidden="true">
        <span />
        <span className="ribbon__track ribbon__track--axis">
          {ticks.map((t) => (
            <span key={t.day} className="ribbon__tick" style={{ left: `${String(t.pos)}%` }}>
              <span className="ribbon__tick-long">{t.text}</span>
              <span className="ribbon__tick-short">{t.text.slice(0, 1)}</span>
              {t.year ? <span className="ribbon__tick-year">{t.year}</span> : null}
            </span>
          ))}
          {now === null ? null : <span className="ribbon__today">Today</span>}
        </span>
      </div>

      <div className="ribbon__row ribbon__bands">
        <span className="ribbon__label">
          <span className="ribbon__name">Periods</span>
        </span>
        <span className="ribbon__track ribbon__track--bands" style={{ '--rows': String(bands.rows) } as CSSProperties}>
          {now === null ? null : <span className="ribbon__now" aria-hidden="true" />}
          <ul className="ribbon__band-list" aria-label="Periods">
            {periods.length === 0 ? <li className="ribbon__empty">No semesters yet.</li> : null}
            {[...periods]
              .sort((a, b) => a.startDay.localeCompare(b.startDay))
              .map((p) => {
                const sp = s.span(p.startDay, p.endDay);
                return (
                  <li
                    key={p.id}
                    className={`band band--${p.special ? 'special' : 'semester'}`}
                    data-running={p.status === 'ACTIVE' ? '' : undefined}
                    style={{ '--l': `${String(sp.left)}%`, '--w': `${String(sp.width)}%`, '--row': String(bands.row.get(p.id) ?? 0) } as CSSProperties}
                  >
                    <span className="band__name">{p.name}</span>
                    <span className="band__when">
                      {days(p.startDay, p.endDay)}
                      {p.status === 'ACTIVE' ? ' · running' : ''}
                    </span>
                  </li>
                );
              })}
          </ul>
        </span>
      </div>

      {lanes.map((g) => (
        <section key={g.period?.id ?? 'session'} className="ribbon__group" aria-label={g.period ? g.period.name : 'Across the session'}>
          <h3 className="ribbon__group-title">
            {g.period ? g.period.name : 'Across the session'}
            <span className="ribbon__group-sub">{g.period ? days(g.period.startDay, g.period.endDay) : 'Not tied to a period'}</span>
          </h3>
          {g.windows.length === 0 ? <p className="ribbon__none">No windows yet.</p> : null}
          <ul className="ribbon__lanes">
            {g.windows.map((w) => {
              const sp = windowSpan(s, w);
              const isSelected = selected === w.id;
              const own = isSelected ? (overrides ?? []) : [];
              return (
                <li key={w.id} className="ribbon__row ribbon__lane" data-selected={isSelected ? '' : undefined}>
                  <span className="ribbon__label">
                    <span className="ribbon__name">{w.typeName}</span>
                    <span className="ribbon__sub">
                      {windowTimes(w.opensAt, w.closesAt)} · {STATE_WORDS[w.state]}
                    </span>
                  </span>
                  <span className="ribbon__track" style={{ '--rows': String(1 + (own.length ? 1 : 0)) } as CSSProperties}>
                    {now === null ? null : <span className="ribbon__now" aria-hidden="true" />}
                    {still ? (
                      <span
                        className={`wbar wbar--${w.state.toLowerCase()}`}
                        style={{ '--l': `${String(sp.left)}%`, '--w': `${String(sp.width)}%` } as CSSProperties}
                      >
                        <span className="cal-sr">{`${w.typeName}: ${STATE_WORDS[w.state]}, ${windowTimes(w.opensAt, w.closesAt)}${w.overrides > 0 ? `, ${count(w.overrides, 'override')}` : ''}`}</span>
                        <span className="wbar__state" aria-hidden="true">
                          {STATE_WORDS[w.state]}
                        </span>
                        {w.overrides > 0 ? (
                          <span className="wbar__overrides" aria-hidden="true">
                            {count(w.overrides, 'override')}
                          </span>
                        ) : null}
                      </span>
                    ) : (
                    <Link
                      className={`wbar wbar--${w.state.toLowerCase()}`}
                      href={hrefFor(w.id)}
                      aria-label={`${w.typeName}: ${STATE_WORDS[w.state]}, ${windowTimes(w.opensAt, w.closesAt)}${w.overrides > 0 ? `, ${count(w.overrides, 'override')}` : ''}`}
                      aria-current={isSelected ? 'true' : undefined}
                      data-clip-start={sp.clippedStart ? '' : undefined}
                      data-clip-end={sp.clippedEnd ? '' : undefined}
                      style={{ '--l': `${String(sp.left)}%`, '--w': `${String(sp.width)}%` } as CSSProperties}
                    >
                      <span className="wbar__state">
                        {w.state === 'OPEN' ? <span className="wbar__dot" aria-hidden="true" /> : null}
                        {STATE_WORDS[w.state]}
                      </span>
                      {w.overrides > 0 ? <span className="wbar__overrides">{count(w.overrides, 'override')}</span> : null}
                    </Link>
                    )}
                    {own.map((o, i) => {
                      const os = windowSpan(s, o);
                      return (
                        <span
                          key={o.id}
                          className="obar"
                          title={`${o.scope}: ${windowTimes(o.opensAt, o.closesAt)}`}
                          style={{ '--l': `${String(os.left)}%`, '--w': `${String(os.width)}%`, '--i': String(i) } as CSSProperties}
                          aria-hidden="true"
                        />
                      );
                    })}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
