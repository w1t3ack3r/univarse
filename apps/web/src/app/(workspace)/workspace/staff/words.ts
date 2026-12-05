// Spec 0044 PR C: the words and types the Staff pages share. What a person sees depends on their permission (Q20):
// the API leaves a manager's fields out for a viewer, so a field that's absent is never shown as empty.
import type { ResponseBody } from '@/lib/client-api';

export type StaffRow = ResponseBody<'/api/v1/staff', 'get'>['data'][number];
export type StaffView = ResponseBody<'/api/v1/staff/{id}', 'get'>;
export type StaffHistory = ResponseBody<'/api/v1/staff/{id}/history', 'get'>;
export type Grant = ResponseBody<'/api/v1/staff/{id}/roles', 'get'>['data'][number];
export type Appointment = ResponseBody<'/api/v1/appointments', 'get'>['data'][number];
export type Vacancy = ResponseBody<'/api/v1/offices/vacancies', 'get'>['data'][number];
export type Office = ResponseBody<'/api/v1/offices', 'get'>['data'][number];
export type Catalogues = ResponseBody<'/api/v1/staff/catalogues', 'get'>;
export type EmailChange = ResponseBody<'/api/v1/staff/email-changes', 'get'>['data'][number];
export type Body = ResponseBody<'/api/v1/governance-bodies', 'get'>['data'][number];
export type BodyView = ResponseBody<'/api/v1/governance-bodies/{id}', 'get'>;
export type Unit = ResponseBody<'/api/v1/org/units', 'get'>['data'][number];
export type ServiceState = StaffRow['serviceState'];
export type InviteResult = ResponseBody<'/api/v1/staff/invite', 'post'>;

/** The terms-ending window the desk counts (the API's DESK_ENDING_DAYS). */
export const ENDING_DAYS = 60;

/** Q20: a viewer sees in service, away or separated, never why (a suspension shows as away). */
export const SERVICE_WORDS: Record<ServiceState, string> = { IN_SERVICE: 'In service', AWAY: 'Away', SEPARATED: 'Separated' };

export const POSITION_WORDS = { CHAIR: 'Chair', SECRETARY: 'Secretary', MEMBER: 'Member' } as const;
export const BODY_KIND_WORDS = { ACADEMIC: 'Academic', ADMINISTRATIVE: 'Administrative', ASSEMBLY: 'Assembly' } as const;
/** Why an account is held (Q5): the person's own suspension or separation, or an administrator's hold. */
export const HOLD_WORDS: Record<string, string> = { EMPLOYMENT_SUSPENDED: 'suspended', EMPLOYMENT_SEPARATED: 'separated', ADMINISTRATIVE: 'by an administrator' };
export const ACCOUNT_WORDS = { PENDING_ACTIVATION: 'Not activated yet', ACTIVE: 'Activated', LOCKED: 'Locked', DISABLED: 'Disabled' } as const;

/** "Dr Ada Obi" with the other names: the name as the institution writes it. */
export const fullName = (s: { title: string | null; firstName: string; otherNames: string | null; surname: string }) =>
  [s.title, s.firstName, s.otherNames, s.surname].filter(Boolean).join(' ');
/** "OBI, Ada": how a roll sorts and reads a name. */
export const rollName = (s: { title: string | null; firstName: string; otherNames: string | null; surname: string }) =>
  `${s.surname}, ${[s.title, s.firstName, s.otherNames].filter(Boolean).join(' ')}`;

export const people = (n: number) => `${n.toLocaleString('en-NG')} ${n === 1 ? 'person' : 'people'}`;
export const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-NG')} ${n === 1 ? one : many}`;

const dayFormat = new Intl.DateTimeFormat('en-NG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const instantFormat = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });
/** A calendar day (YYYY-MM-DD) as words: "12 Jan 2027". */
export const day = (d: string) => dayFormat.format(new Date(`${d}T00:00:00Z`));
export const instant = (iso: string) => instantFormat.format(new Date(iso));
/** Today in Lagos, as YYYY-MM-DD. */
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
export const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** "until 31 Jul 2027", "open-ended". */
export const term = (startsOn: string, endsOn: string | null) => (endsOn ? `${day(startsOn)} to ${day(endsOn)}` : `From ${day(startsOn)}, open-ended`);

/** Where an office is held: "Head of Department, Computer Science", or the institution's. */
export const place = (unit: { name: string } | null) => unit?.name ?? 'The institution';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** One value of a search parameter, or undefined. */
export const param = (sp: Record<string, string | string[] | undefined>, k: string): string | undefined => {
  const v = sp[k];
  return typeof v === 'string' && v !== '' ? v : undefined;
};
