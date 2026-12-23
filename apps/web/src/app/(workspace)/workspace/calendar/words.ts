// Spec 0049 PR C: the calendar's words. Every day and time is shown in Lagos time (UTC+1 all year, docs/04 §13), whatever
// the device's clock says; a window's state comes from the server, never from this device's clock (T44).
import type { ResponseBody } from '@/lib/client-api';

export type Overview = ResponseBody<'/api/v1/calendar', 'get'>;
export type SessionView = ResponseBody<'/api/v1/calendar/sessions/{id}', 'get'>;
export type SessionRow = ResponseBody<'/api/v1/calendar/sessions', 'get'>['data'][number];
export type PeriodView = SessionView['periods'][number];
export type WindowBrief = SessionView['windows'][number];
export type WindowView = ResponseBody<'/api/v1/calendar/windows/{id}', 'get'>;
export type Applied = ResponseBody<'/api/v1/calendar/windows/{id}/applies', 'get'>;
export type ProgrammeWindows = ResponseBody<'/api/v1/calendar/applies', 'get'>;
export type CalendarTypes = ResponseBody<'/api/v1/calendar/types', 'get'>;
export type SessionStatus = SessionRow['status'];
export type WindowState = WindowBrief['state'];

const LAGOS = 'Africa/Lagos';
const DAY = new Intl.DateTimeFormat('en-NG', { day: 'numeric', month: 'short', timeZone: LAGOS });
const DAY_YEAR = new Intl.DateTimeFormat('en-NG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: LAGOS });
const TIME = new Intl.DateTimeFormat('en-NG', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: LAGOS });
const ISO_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: LAGOS });

/** An instant's Lagos day, `YYYY-MM-DD`. */
export const lagosDay = (at: string | Date): string => ISO_DAY.format(typeof at === 'string' ? new Date(at) : at);
/** A calendar day (`YYYY-MM-DD`) as words: "15 Sept" or, with the year, "15 Sept 2026". */
export const dayWords = (d: string, withYear = false): string => (withYear ? DAY_YEAR : DAY).format(new Date(`${d}T12:00:00+01:00`));
/** A day's span: "14 Sept – 29 Jan 2027". */
export const days = (from: string, to: string): string => `${dayWords(from, from.slice(0, 4) !== to.slice(0, 4))} – ${dayWords(to, true)}`;

/**
 * Q7: an opening at 00:00 Lagos time and a closing at 23:59:59 read as their day alone; any other time is said with it.
 * "15 Sept – 16 Oct", or "15 Sept, 09:00 – 16 Oct, 17:30".
 */
export function windowTimes(opensAt: string, closesAt: string): string {
  const o = new Date(opensAt);
  const c = new Date(closesAt);
  const sameYear = lagosDay(o).slice(0, 4) === lagosDay(c).slice(0, 4);
  const opens = `${(sameYear ? DAY : DAY_YEAR).format(o)}${TIME.format(o) === '00:00' ? '' : `, ${TIME.format(o)}`}`;
  const closing = TIME.format(c);
  const closes = `${DAY_YEAR.format(c)}${closing === '23:59' ? '' : `, ${closing}`}`;
  return `${opens} – ${closes}`;
}

/** An instant as a day and a time: "15 Oct 2026, 23:59". */
export const moment = (at: string): string => `${DAY_YEAR.format(new Date(at))}, ${TIME.format(new Date(at))}`;

export const STATE_WORDS: Record<WindowState, string> = { UPCOMING: 'Upcoming', OPEN: 'Open', CLOSED: 'Closed' };
export const SESSION_WORDS: Record<SessionStatus, string> = { DRAFT: 'Draft', SCHEDULED: 'Scheduled', ACTIVE: 'Active', COMPLETED: 'Completed', ARCHIVED: 'Archived' };
export const PERIOD_WORDS: Record<PeriodView['status'], string> = { SCHEDULED: 'Not started', ACTIVE: 'Running', COMPLETED: 'Ended' };

/** A count with its noun: "2 overrides", "1 window". */
export const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-NG')} ${n === 1 ? one : many}`;

/** The session today falls in (September to August), as a name and its usual days: a new session's starting values. */
export function sessionAround(today: string): { name: string; startDay: string; endDay: string } {
  const [y = 2026, m = 1] = today.split('-').map(Number);
  const first = m >= 9 ? y : y - 1;
  return { name: `${String(first)}/${String(first + 1)}`, startDay: `${String(first)}-09-01`, endDay: `${String(first + 1)}-08-31` };
}

/** The session after a name: "2026/2027" → "2027/2028". */
export const nextName = (name: string): string => {
  const first = Number(name.slice(0, 4)) + 1;
  return `${String(first)}/${String(first + 1)}`;
};
