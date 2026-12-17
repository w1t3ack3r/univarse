import { ArrowLeft, Card, Notice } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { AppointmentBoard, ChangeTerm } from '../AppointmentActions';
import { TermLanes, WINDOW, type Bar, type Lane } from '../TermLanes';
import { addDays, count, ENDING_DAYS, instant, isUuid, param, place, today, type Appointment } from '../words';
import { Appoint, AppointHere } from './Appoint';
import { OfficeFilter } from './OfficeFilter';
import { underOf } from './under';
import '../../worklist.css';
import '../staff.css';

export const metadata: Metadata = { title: 'Offices' };

/** Pages of appointments read for the board, bounded; past them the page says so and asks for a unit. */
const MAX_PAGES = 10;

type View = 'all' | 'vacant' | 'ending';

/**
 * Spec 0044 PR C, Offices (Q27): each office's holders by unit, drawn as time (the owner's refinement), the vacancies,
 * the acting covers and the terms ending in the next 60 days. Q21: a viewer sees today's holders; covers, ended terms
 * and reasons are for those who make appointments. Appointing, ending, extending and cancelling are theirs too. A unit
 * filter (the owner's, for long lists on a phone) shows a unit's offices and those of the units under it.
 */
export default async function OfficesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireSession();
  const sp = await searchParams;
  const appointer = me.permissions.includes('staff.appointment.manage') || (me.unitPermissions ?? []).includes('staff.appointment.manage');
  const view: View = param(sp, 'ending') ? 'ending' : param(sp, 'vacant') ? 'vacant' : 'all';
  const officeId = isUuid(param(sp, 'officeId')) ? param(sp, 'officeId') : undefined;
  const unitId = isUuid(param(sp, 'unitId')) ? param(sp, 'unitId') : undefined;

  const [offices, vacancies, unitTypes, units] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/offices')),
    serverGet((api) => api.GET('/api/v1/offices/vacancies')),
    appointer ? serverGet((api) => api.GET('/api/v1/org/unit-types')) : null,
    serverGet((api) => api.GET('/api/v1/org/units')),
  ]);
  if (offices.status === 403 || offices.status === 404) notFound();

  const t = today();
  const from = addDays(t, -WINDOW.back);
  // The API narrows to what the board draws: the window (for appointers, who see ended terms), the chosen unit and
  // everything under it, and units that aren't archived. Nothing older or elsewhere is read.
  const all: Appointment[] = [];
  let cursor: string | undefined;
  let failed: string | undefined;
  let more = false;
  for (let n = 0; n < MAX_PAGES; n++) {
    const page = await serverGet((api) =>
      api.GET('/api/v1/appointments', {
        params: {
          query: {
            current: appointer ? 'false' : 'true',
            ...(appointer ? { since: from } : {}),
            openUnits: 'true',
            limit: '200',
            ...(officeId ? { officeId } : {}),
            ...(unitId ? { withinUnitId: unitId } : {}),
            ...(cursor ? { cursor } : {}),
          },
        },
      }),
    );
    if (page.status !== 200 || !page.data) {
      failed = page.requestId;
      break;
    }
    all.push(...page.data.data);
    cursor = page.data.page.nextCursor ?? undefined;
    if (!cursor) break;
    more = n === MAX_PAGES - 1;
  }

  const soon = addDays(t, ENDING_DAYS);
  const unitList = units.status === 200 && units.data ? units.data.data : [];
  // The chosen unit and every unit under it (the tree's parent links); no unit chosen: everything.
  const within = unitId ? underOf(unitId, unitList) : null;
  const inUnit = (u: { id: string } | null) => within === null || (u !== null && within.has(u.id));
  const shown = all.filter((a) => !a.cancelled && (a.endsOn === null || a.endsOn >= from) && (!a.endedAt || a.endedAt.slice(0, 10) >= from) && inUnit(a.unit));
  const running = (a: Appointment) => !a.endedAt && a.startsOn <= t && (a.endsOn === null || a.endsOn >= t);
  const endingSoon = (a: Appointment) => running(a) && a.endsOn !== null && a.endsOn <= soon;
  const vacant = (vacancies.status === 200 && vacancies.data ? vacancies.data.data : []).filter((v) => (!officeId || v.office.id === officeId) && inUnit(v.unit));
  const officeList = offices.status === 200 && offices.data ? offices.data.data : [];
  const order = new Map(officeList.map((o, i) => [o.id, i]));

  const lanes = new Map<string, Lane & { office: string; unit: string; bars: Bar[] }>();
  const lane = (office: { id: string; name: string }, unit: { id: string; name: string } | null) => {
    const key = `${office.id}:${unit?.id ?? ''}`;
    let l = lanes.get(key);
    if (!l) {
      l = { key, title: office.name, sub: place(unit), bars: [], office: office.id, unit: unit?.id ?? '' };
      lanes.set(key, l);
    }
    return l;
  };
  for (const a of shown) {
    lane(a.office, a.unit).bars.push({
      id: a.id,
      from: a.startsOn,
      to: a.endsOn,
      kind: a.endedAt ? 'ended' : a.acting ? (a.coversAppointmentId ? 'cover' : 'acting') : 'term',
      who: a.staff.name,
      href: `/workspace/staff/${a.staff.id}`,
      note: a.endedAt ? `ended ${instant(a.endedAt)}` : undefined,
    });
  }
  for (const v of vacant) lane(v.office, v.unit).vacant = true;
  const unitTypeKey = new Map((unitTypes?.status === 200 && unitTypes.data ? unitTypes.data.data : []).map((u) => [u.id, u.key]));
  const appointable = appointer ? unitList.filter((u) => u.parentId !== null && u.state === 'ACTIVE').map((u) => ({ id: u.id, name: u.name, code: u.code, typeKey: u.typeId ? (unitTypeKey.get(u.typeId) ?? null) : null })) : [];
  const runningOf = (key: string) => shown.filter((a) => `${a.office.id}:${a.unit?.id ?? ''}` === key && running(a));

  let list = [...lanes.values()];
  if (view === 'vacant') list = list.filter((l) => l.vacant);
  if (view === 'ending') list = list.filter((l) => runningOf(l.key).some(endingSoon));
  list.sort((a, b) => (order.get(a.office) ?? 999) - (order.get(b.office) ?? 999) || (a.sub ?? '').localeCompare(b.sub ?? ''));
  for (const l of list) {
    if (!appointer) continue;
    const live = runningOf(l.key);
    const office = officeList.find((o) => o.id === l.office);
    const substantive = live.find((a) => !a.acting);
    l.actions = (
      <>
        {live.map((a) => (
          <ChangeTerm key={a.id} appointment={a} label={a.acting ? 'Change the acting term' : 'Change the term'} />
        ))}
        {office && (l.vacant || substantive) ? <AppointHere office={office} unitId={l.unit || null} covers={l.vacant ? null : (substantive ?? null)} /> : null}
      </>
    );
  }

  const vacantCount = [...lanes.values()].filter((l) => l.vacant).length;
  const endingCount = shown.filter(endingSoon).length;
  const tab = (v: View, label: string, href: string) => (
    <Link className="pill" href={href} aria-current={view === v ? 'page' : undefined}>
      {label}
    </Link>
  );
  const officeQ = [officeId ? `officeId=${officeId}` : '', unitId ? `unitId=${unitId}` : ''].filter(Boolean).join('&');
  const withQ = (extra: string) => `/workspace/staff/offices?${[officeQ, extra].filter(Boolean).join('&')}`;

  return (
    <div className="page page--wide staff offices">
      <Link className="back" href="/workspace/staff">
        <ArrowLeft size={18} />
        Staff
      </Link>
      <div className="staff__head">
        <div>
          <h1 className="page__title">Offices</h1>
          <p className="page__lede">Who holds each office, unit by unit: the terms, the acting covers and the vacancies, with the next {ENDING_DAYS} days shaded.</p>
        </div>
      </div>

      <AppointmentBoard>
        <Appoint enabled={appointer} offices={officeList.filter((o) => o.status === 'ACTIVE')} units={appointable} running={shown.filter(running)}>

        <div className="offices__bar">
          <nav className="pills" aria-label="Show offices">
            {tab('all', 'Every office', withQ(''))}
            {tab('vacant', `Vacant (${String(vacantCount)})`, withQ('vacant=1'))}
            {tab('ending', `Ending in ${String(ENDING_DAYS)} days (${String(endingCount)})`, withQ(`ending=${String(ENDING_DAYS)}`))}
          </nav>
          <OfficeFilter
            offices={officeList}
            units={unitList.filter((u) => u.parentId !== null && u.state !== 'ARCHIVED')}
            officeId={officeId ?? null}
            unitId={unitId ?? null}
            view={view}
            ending={ENDING_DAYS}
          />
        </div>

        {failed ? <Notice requestId={failed}>Some appointments couldn’t be loaded. Reload the page to try again.</Notice> : null}
        {more ? (
          <Notice tone="info">
            There are more appointments than this page shows at once. {unitId ? 'Choose a unit under this one' : 'Choose a unit'} to see all of its offices.
          </Notice>
        ) : null}

        <Card className="offices__card">
          {list.length ? (
            <TermLanes lanes={list} today={t} label="Offices and their holders over time" />
          ) : (
            <p className="person__none">
              {view === 'vacant' ? 'No office is vacant.' : view === 'ending' ? `No term ends in the next ${String(ENDING_DAYS)} days.` : unitId ? 'No one holds an office in this unit or under it.' : 'No one holds an office yet.'}
            </p>
          )}
          <p className="lanes__key">
            <span className="key key--term">Term</span>
            <span className="key key--acting">Acting</span>
            <span className="key key--ended">Ended</span>
            <span className="key key--soon">Next {ENDING_DAYS} days</span>
            {appointer ? null : <span className="lanes__note">Acting covers and past terms are shown to those who make appointments.</span>}
          </p>
        </Card>
        {list.length ? <p className="offices__count">{count(list.length, 'office shown', 'offices shown')}, by unit.</p> : null}
        </Appoint>
      </AppointmentBoard>
    </div>
  );
}
