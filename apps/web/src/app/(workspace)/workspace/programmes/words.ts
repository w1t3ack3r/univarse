// Spec 0047 PR D1: the catalogue's words, in the workspace's plain voice. The API's values never reach the screen raw.
import type { ResponseBody } from '@/lib/client-api';

export type ProgrammeRow = ResponseBody<'/api/v1/programmes', 'get'>['data'][number];
export type Programme = ResponseBody<'/api/v1/programmes/{id}', 'get'>;
export type Standing = NonNullable<ProgrammeRow['accreditation']>[number];
export type Settings = ResponseBody<'/api/v1/catalogue/settings', 'get'>;
export type Qualification = Settings['qualifications'][number];
export type AccreditationRecord = ResponseBody<'/api/v1/programmes/{id}/accreditation', 'get'>['data'][number];
export type HistoryRow = ResponseBody<'/api/v1/programmes/{id}/history', 'get'>['data'][number];

/** The desk's horizon for an ending accreditation (the API's ACCREDITATION_ENDING_DAYS). */
export const ENDING_DAYS = 180;

export const STUDY_MODES = { FULL_TIME: 'Full-time', PART_TIME: 'Part-time', SANDWICH: 'Sandwich', DISTANCE: 'Distance learning' } as const;
export type StudyMode = keyof typeof STUDY_MODES;
export const STATUSES = { PLANNED: 'Planned', ACTIVE: 'Active', PHASING_OUT: 'Phasing out', CLOSED: 'Closed' } as const;
export type Status = keyof typeof STATUSES;
/** What a status move is called on its button. */
export const MOVES: Record<Status, string> = { PLANNED: 'Plan it again', ACTIVE: 'Make it active', PHASING_OUT: 'Phase it out', CLOSED: 'Close it' };

export const DECISIONS = { APPROVED_TO_RUN: 'Approved to run', FULL: 'Full accreditation', INTERIM: 'Interim accreditation', DENIED: 'Denied', WITHDRAWN: 'Withdrawn' } as const;
export type Decision = keyof typeof DECISIONS;

/**
 * A standing as words and a tone (never colour alone): full on lime-wash; approved to run, interim and not yet in force
 * on deep-soft; expired, denied and withdrawn on the danger wash; none recorded dashed.
 */
export const STANDINGS: Record<Standing['standing'], { words: string; tone: 'good' | 'fair' | 'bad' | 'none' }> = {
  FULL: { words: 'Full', tone: 'good' },
  APPROVED_TO_RUN: { words: 'Approved to run', tone: 'fair' },
  INTERIM: { words: 'Interim', tone: 'fair' },
  NOT_YET_IN_FORCE: { words: 'Not yet in force', tone: 'fair' },
  EXPIRED: { words: 'Expired', tone: 'bad' },
  DENIED: { words: 'Denied', tone: 'bad' },
  WITHDRAWN: { words: 'Withdrawn', tone: 'bad' },
  NONE_RECORDED: { words: 'None recorded', tone: 'none' },
};
const CURRENT = new Set(['FULL', 'APPROVED_TO_RUN', 'INTERIM']);
export const isCurrent = (s: Standing['standing']) => CURRENT.has(s);

export const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-NG')} ${n === 1 ? one : many}`;
const dayFormat = new Intl.DateTimeFormat('en-NG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const instantFormat = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });
/** A calendar day (YYYY-MM-DD) as words: "12 Jan 2027". */
export const day = (d: string) => dayFormat.format(new Date(`${d}T00:00:00Z`));
export const instant = (iso: string) => instantFormat.format(new Date(iso));
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
export const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

/** Whole semesters as a duration: "4 years", "1½ years" for three, "1 semester". */
export function duration(semesters: number): string {
  if (semesters % 2 === 0) return count(semesters / 2, 'year', 'years');
  if (semesters === 1) return '1 semester';
  return `${String((semesters - 1) / 2)}½ years`;
}

/** An accreditation's end, as the desk says it: "ends 3 Mar 2027", or "ended" for one already past. */
export function ending(s: Standing): string {
  if (s.standing === 'EXPIRED') return s.validTo ? `ended ${day(s.validTo)}` : 'ended';
  return s.validTo ? `ends ${day(s.validTo)}` : '';
}

/** The standings a programme needs attention for, as the API decides them (PR D1). */
export function attentionOf(row: ProgrammeRow, kind: 'ACCREDITATION_ENDING' | 'ACCREDITATION_NONE'): Standing[] {
  const s = row.accreditation ?? [];
  if (kind === 'ACCREDITATION_NONE') return s.filter((x) => x.standing === 'NONE_RECORDED');
  const horizon = addDays(today(), ENDING_DAYS);
  return s.filter((x) => x.standing === 'EXPIRED' || (isCurrent(x.standing) && x.validTo !== null && x.validTo <= horizon));
}

/** A regulator as a chip says it: "NUC"; its full name is the chip's title. */
export const regulatorShort = (s: { regulator: string }) => s.regulator.toUpperCase();

/** A programme as it's named: "B.Sc. Computer Science". */
export const fullName = (p: { name: string; qualification: { abbreviation: string } }) => `${p.qualification.abbreviation} ${p.name}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** One value of a search parameter, or undefined. */
export const param = (sp: Record<string, string | string[] | undefined>, k: string): string | undefined => {
  const v = sp[k];
  return typeof v === 'string' && v !== '' ? v : undefined;
};
