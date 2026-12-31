// Spec 0050 Q22, C11: the setup checklist's words, and the page each item is done on.
import type { ResponseBody } from '@univarse/api-client';
import { buildNav, NAV } from '@/lib/nav';
import { SETTING_LINKS } from '../setting-links';

export type SetupView = ResponseBody<'/api/v1/setup', 'get'>;
export type SetupLine = SetupView['data'][number];
type Item = SetupLine['item'];

interface Words {
  readonly title: string;
  readonly href: string;
  /** What's there: only once it's done. */
  readonly done: (have: number) => string;
  /** What to do, from how far they've got. */
  readonly todo: (have: number, need: number) => string;
}

const count = (n: number, one: string, many: string) => `${new Intl.NumberFormat('en-NG').format(n)} ${n === 1 ? one : many}`;

const WORDS: Readonly<Record<Item, Words>> = {
  structure: { title: 'Structure', href: '/workspace/structure', done: (n) => `${count(n, 'unit', 'units')} in use.`, todo: () => 'Add your faculties and departments, or import them from a spreadsheet.' },
  staff: { title: 'Staff', href: '/workspace/staff', done: (n) => `${count(n, 'person', 'people')} on the staff list.`, todo: () => 'Add your staff, or import them from a spreadsheet.' },
  heads: {
    title: 'Heads of department',
    href: '/workspace/staff',
    done: (n) => (n === 1 ? 'Your department has a head.' : `All ${count(n, 'department', 'departments')} have a head.`),
    todo: (have, need) => (need === 0 ? 'Add your departments first, then appoint their heads.' : `${String(have)} of ${count(need, 'department has', 'departments have')} a head in office. Appoint heads from each person’s staff page.`),
  },
  programmes: { title: 'Programmes', href: '/workspace/programmes', done: (n) => `${count(n, 'programme', 'programmes')} in use.`, todo: () => 'Add the programmes you offer, then make them active.' },
  curricula: {
    title: 'Curricula',
    href: '/workspace/programmes',
    done: (n) => (n === 1 ? 'Your programme has a published curriculum.' : `All ${count(n, 'programme', 'programmes')} have a published curriculum.`),
    todo: (have, need) => (need === 0 ? 'Add your programmes first, then publish a curriculum for each.' : `${String(have)} of ${count(need, 'programme has', 'programmes have')} a published curriculum.`),
  },
  session: { title: 'Academic session', href: '/workspace/calendar', done: () => 'A session is active.', todo: () => 'Create this year’s session and make it active.' },
  windows: { title: 'Calendar dates', href: '/workspace/calendar', done: (n) => `${count(n, 'window', 'windows')} in the active session.`, todo: () => 'Add the dates that matter, such as course registration, to your active session.' },
  colour: { title: 'Your colour', href: '/workspace/settings/branding', done: () => 'Set.', todo: () => 'Choose the colour people see on your sign-in page and menu.' },
  logo: { title: 'Your logo', href: '/workspace/settings/branding', done: () => 'Added.', todo: () => 'Add your logo as a PNG or WebP.' },
  letterhead: { title: 'Letterhead', href: '/workspace/settings/branding', done: (n) => `${count(n, 'version', 'versions')} published.`, todo: () => 'Check the preview, then publish it for your documents.' },
  reply_to: { title: 'Where replies go', href: '/workspace/settings/messaging', done: () => 'Confirmed.', todo: () => 'Give an address for replies to your emails, and confirm it with the code we send.' },
};

export interface SetupRow {
  readonly item: Item;
  readonly state: SetupLine['state'];
  readonly title: string;
  readonly says: string;
  /** Null when this person can't open the page: someone else in the institution does this part. */
  readonly href: string | null;
}

/** Who's looking, as the menu takes it. */
export interface Viewer {
  readonly permissions: readonly string[];
  readonly unitPermissions?: readonly string[] | undefined;
  readonly programmePermissions?: readonly string[] | undefined;
}

export function setupRows(view: SetupView, me: Viewer, products: readonly string[]): SetupRow[] {
  const open = new Set(buildNav([...NAV, ...SETTING_LINKS], me.permissions, products, me.unitPermissions ?? [], me.programmePermissions ?? []).map((i) => i.href));
  return view.data.map((l) => {
    const w = WORDS[l.item];
    const says = l.state === 'UNKNOWN' ? 'This couldn’t be checked just now. Reload the page to try again.' : l.state === 'DONE' ? w.done(l.have ?? 0) : w.todo(l.have ?? 0, l.need ?? 0);
    return { item: l.item, state: l.state, title: w.title, says, href: open.has(w.href) ? w.href : null };
  });
}

/** "7 of 11 done". */
export const progress = (rows: readonly Pick<SetupRow, 'state'>[]) => ({ done: rows.filter((r) => r.state === 'DONE').length, of: rows.length });
