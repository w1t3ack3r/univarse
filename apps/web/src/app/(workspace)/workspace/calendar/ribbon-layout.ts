// Spec 0049 PR C (the year ribbon): where each thing sits on a session's ribbon. Pure, so it's tested without a browser.
// Positions are percentages of the session's days, by Lagos day; a window is placed from the day it opens to the day it
// closes, both included.
import { lagosDay } from './words';

const DAY_MS = 86_400_000;
const dayIndex = (d: string): number => Math.round(Date.parse(`${d}T00:00:00Z`) / DAY_MS);
const MONTH = new Intl.DateTimeFormat('en-NG', { month: 'short', timeZone: 'UTC' });

export interface Span {
  readonly left: number;
  readonly width: number;
  /** It starts before, or runs past, the session's days (drawn without its rounded end). */
  readonly clippedStart: boolean;
  readonly clippedEnd: boolean;
}

/** The session's scale: a day's position, a span's box, the month ticks and today. */
export function scale(session: { startDay: string; endDay: string }) {
  const start = dayIndex(session.startDay);
  const total = dayIndex(session.endDay) - start + 1;
  const at = (d: string): number => ((dayIndex(d) - start) / total) * 100;
  const span = (from: string, to: string): Span => {
    const l = at(from);
    const r = at(to) + 100 / total;
    const left = Math.min(100, Math.max(0, l));
    const right = Math.min(100, Math.max(0, r));
    // A hair's tolerance: a span ending on the session's last day sums to 100 in floating point, give or take.
    return { left, width: Math.max(right - left, 0.6), clippedStart: l < -1e-9, clippedEnd: r > 100 + 1e-9 };
  };
  return { at, span, total };
}

/** The first of each month inside the session (the axis), labelled with the month; January carries its year too. */
export function monthTicks(session: { startDay: string; endDay: string }): { pos: number; text: string; year: string | null; day: string }[] {
  const { at } = scale(session);
  const out: { pos: number; text: string; year: string | null; day: string }[] = [];
  const d = new Date(`${session.startDay}T00:00:00Z`);
  d.setUTCDate(1);
  for (;;) {
    const iso = d.toISOString().slice(0, 10);
    if (iso > session.endDay) break;
    const pos = at(iso);
    if (pos >= 0) out.push({ pos, text: MONTH.format(d), year: d.getUTCMonth() === 0 ? String(d.getUTCFullYear()) : null, day: iso });
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
}

/** Today's position, or null when today is outside the session. */
export function todayAt(session: { startDay: string; endDay: string }, today: string): number | null {
  return today < session.startDay || today > session.endDay ? null : scale(session).at(today);
}

export interface RibbonPeriod {
  readonly id: string;
  readonly name: string;
  readonly special: boolean;
  readonly number: number | null;
  readonly startDay: string;
  readonly endDay: string;
}
export interface RibbonWindow {
  readonly id: string;
  readonly periodId: string | null;
  readonly opensAt: string;
  readonly closesAt: string;
}
export interface Group<W> {
  /** The period the windows belong to, or null: windows for the whole session. */
  readonly period: RibbonPeriod | null;
  readonly windows: readonly W[];
}

/**
 * The ribbon's lanes: a group per period in the session's order (semesters by number, special periods by their days),
 * then the windows for the whole session; each group's windows in the order they open. A period with no window keeps
 * its group (it shows "No windows yet"); the session's own group only when it has windows.
 */
export function groups<W extends RibbonWindow>(periods: readonly RibbonPeriod[], windows: readonly W[]): Group<W>[] {
  const order = [...periods].sort((a, b) => a.startDay.localeCompare(b.startDay) || Number(a.special) - Number(b.special) || (a.number ?? 0) - (b.number ?? 0) || a.name.localeCompare(b.name));
  const byOpening = (a: W, b: W) => a.opensAt.localeCompare(b.opensAt) || a.closesAt.localeCompare(b.closesAt) || a.id.localeCompare(b.id);
  const known = new Set(order.map((p) => p.id));
  const out: Group<W>[] = order.map((p) => ({ period: p, windows: windows.filter((w) => w.periodId === p.id).sort(byOpening) }));
  const loose = windows.filter((w) => w.periodId === null || !known.has(w.periodId)).sort(byOpening);
  if (loose.length) out.push({ period: null, windows: loose });
  return out;
}

/** A window's span on the ribbon, by the Lagos days it opens and closes. */
export const windowSpan = (s: ReturnType<typeof scale>, w: { opensAt: string; closesAt: string }): Span => s.span(lagosDay(w.opensAt), lagosDay(w.closesAt));

/**
 * The period bands: semesters on the first row, special periods on the rows below, a special period taking the first
 * row free of overlap (SIWES beside the second semester's end sits on its own row).
 */
export function bandRows(periods: readonly RibbonPeriod[]): { row: ReadonlyMap<string, number>; rows: number } {
  const row = new Map<string, number>();
  const ends: string[] = [];
  const semesters = periods.filter((p) => !p.special);
  if (semesters.length) ends.push(semesters.reduce((m, p) => (p.endDay > m ? p.endDay : m), ''));
  for (const p of semesters) row.set(p.id, 0);
  for (const p of [...periods].filter((x) => x.special).sort((a, b) => a.startDay.localeCompare(b.startDay))) {
    const first = semesters.length ? 1 : 0;
    let r = ends.findIndex((end, i) => i >= first && end < p.startDay);
    if (r === -1) r = Math.max(ends.length, first);
    ends[r] = p.endDay;
    row.set(p.id, r);
  }
  return { row, rows: Math.max(1, ends.length) };
}
