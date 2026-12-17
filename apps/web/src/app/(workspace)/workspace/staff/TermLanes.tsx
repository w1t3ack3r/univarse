import Link from 'next/link';
import type { CSSProperties, ReactNode } from 'react';
import { laneRows } from './lane-rows';
import { addDays, day, daysBetween, ENDING_DAYS } from './words';

export interface Bar {
  id: string;
  from: string;
  /** The last day, or null: open-ended. */
  to: string | null;
  /** A substantive term, an acting holder of a vacancy, or an acting cover laid under the leave it covers. */
  kind: 'term' | 'acting' | 'cover' | 'ended';
  who: string;
  href?: string | undefined;
  /** Shown after the dates, like "ended early" or "cancelled". */
  note?: string | undefined;
}
export interface Lane {
  key: string;
  title: string;
  sub?: string | undefined;
  bars: readonly Bar[];
  /** No substantive holder today. */
  vacant?: boolean;
  /** A manager's controls for the lane's running terms (the panel under the lanes holds the forms). */
  actions?: ReactNode;
}

/** The window the lanes show: four months back, eight ahead. */
export const WINDOW = { back: 120, ahead: 240 } as const;

const MONTH = new Intl.DateTimeFormat('en-NG', { month: 'short', timeZone: 'UTC' });

/**
 * The surface's borrowed timeline (the owner's refinement): one lane per office and place, its terms as deep-green bars,
 * acting covers in lime-wash under the leave they cover, a vacancy dashed, a "today" line and the next 60 days shaded.
 * Every bar carries its dates in words, so on a phone (and to a screen reader) the lane reads as a list of terms.
 */
export function TermLanes({ lanes, today, label }: { lanes: readonly Lane[]; today: string; label: string }) {
  const start = addDays(today, -WINDOW.back);
  const span = WINDOW.back + WINDOW.ahead;
  const at = (d: string) => Math.min(100, Math.max(0, (daysBetween(start, d) / span) * 100));
  const ticks: { pos: number; text: string }[] = [];
  const first = new Date(`${start}T00:00:00Z`);
  first.setUTCDate(1);
  for (let m = 1; m <= 13; m++) {
    const t = new Date(first);
    t.setUTCMonth(first.getUTCMonth() + m);
    const iso = t.toISOString().slice(0, 10);
    const pos = at(iso);
    if (pos <= 0 || pos >= 100) continue;
    ticks.push({ pos, text: t.getUTCMonth() === 0 ? String(t.getUTCFullYear()) : MONTH.format(t) });
  }
  const now = at(today);
  const soon = at(addDays(today, ENDING_DAYS));
  return (
    <div className="lanes" role="group" aria-label={label} style={{ '--now': `${String(now)}%`, '--soon': `${String(soon)}%` } as CSSProperties}>
      <div className="lanes__axis" aria-hidden="true">
        <span className="lanes__axis-label" />
        <span className="lanes__axis-track">
          {ticks.map((t) => (
            <span key={t.pos} className="lanes__tick" style={{ left: `${String(t.pos)}%` }}>
              {t.text}
            </span>
          ))}
          <span className="lanes__today">Today</span>
        </span>
      </div>
      <ul className="lanes__list">
        {lanes.map((lane) => {
          // Overlapping terms (several holders at once, a cover under its term) each get a row of their own.
          const { row, rows } = laneRows(lane.bars);
          return (
            <li key={lane.key} className="lane" data-vacant={lane.vacant ? '' : undefined}>
              <div className="lane__label">
                <span className="lane__title">{lane.title}</span>
                {lane.sub ? <span className="lane__sub">{lane.sub}</span> : null}
                {lane.vacant ? <span className="lane__vacant">Vacant today</span> : null}
                {lane.actions ? <span className="lane__actions">{lane.actions}</span> : null}
              </div>
              <div className="lane__track" style={{ '--rows': String(rows) } as CSSProperties}>
                <span className="lane__soon" aria-hidden="true" />
                <span className="lane__now" aria-hidden="true" />
                <ol className="lane__bars">
                {lane.bars.length === 0 ? <li className="lane__empty">No one holds it in this period.</li> : null}
                {lane.bars.map((b) => {
                  const left = at(b.from);
                  const end = b.to === null ? 100 : at(addDays(b.to, 1));
                  const ending = b.to !== null && b.to >= today && daysBetween(today, b.to) <= ENDING_DAYS && b.kind !== 'ended';
                  return (
                    <li
                      key={b.id}
                      className={`bar bar--${b.kind}`}
                      data-ending={ending ? '' : undefined}
                      data-open-start={b.from < start ? '' : undefined}
                      data-open-end={b.to === null || b.to > addDays(start, span) ? '' : undefined}
                      style={{ '--l': `${String(left)}%`, '--w': `${String(Math.max(end - left, 0.8))}%`, '--row': String(row.get(b.id) ?? 0) } as CSSProperties}
                    >
                      <span className="bar__text">
                        {b.href ? (
                          <Link className="bar__who" href={b.href}>
                            {b.who}
                          </Link>
                        ) : (
                          <span className="bar__who">{b.who}</span>
                        )}
                        <span className="bar__when">
                          {b.kind === 'acting' || b.kind === 'cover' ? 'Acting · ' : ''}
                          {b.to ? `${day(b.from)} to ${day(b.to)}` : `From ${day(b.from)}`}
                          {ending ? ' · ends soon' : ''}
                          {b.note ? ` · ${b.note}` : ''}
                        </span>
                      </span>
                    </li>
                  );
                })}
                </ol>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
