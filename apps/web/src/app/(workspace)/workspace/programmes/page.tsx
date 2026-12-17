import { ArrowLeft, ArrowRight, buttonClass, Close, Notice, Plus, Sliders, Upload } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { CurriculumDesk } from './CurriculumDesk';
import { Desk } from './Desk';
import { ListFilters, type ListValues } from './ListFilters';
import { ProgrammeTable } from './ProgrammeTable';
import { ENDING_DAYS, isUuid, param, STATUSES, STUDY_MODES } from './words';
import '../worklist.css';
import './catalogue.css';

export const metadata: Metadata = { title: 'Programmes' };

const PAGE = '50';
const ATTENTION = { ACCREDITATION_ENDING: `Accreditation ending within ${String(ENDING_DAYS)} days, or ended`, ACCREDITATION_NONE: 'Active, with no accreditation recorded' } as const;
type Attention = keyof typeof ATTENTION;
const oneOf = <T extends string>(v: string | undefined, keys: readonly T[]): T | undefined => (v !== undefined && (keys as readonly string[]).includes(v) ? (v as T) : undefined);

/**
 * Spec 0047 PR D1, the surface's direction ("the desk first"): what waits on the person, each card a short worklist
 * linking to the filtered list, then the institution's programmes, searchable and filtered, a page at a time. The API
 * decides what's shown: reading isn't limited by scope (Q24), accreditation is, and the desk is for those who record it.
 * Creating, importing and the academic lists are for those who may (the buttons only follow; the API enforces).
 */
export default async function ProgrammesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireSession();
  const sp = await searchParams;
  const held = (p: string) => me.permissions.includes(p) || (me.unitPermissions ?? []).includes(p) || (me.programmePermissions ?? []).includes(p);
  const manager = held('catalogue.programme.manage');
  const lists = me.permissions.includes('catalogue.settings.manage');

  const values: ListValues = {
    q: (param(sp, 'q') ?? '').trim().slice(0, 100),
    unitId: isUuid(param(sp, 'unitId')) ? (param(sp, 'unitId') ?? '') : '',
    qualificationId: isUuid(param(sp, 'qualificationId')) ? (param(sp, 'qualificationId') ?? '') : '',
    studyMode: oneOf(param(sp, 'studyMode'), Object.keys(STUDY_MODES)) ?? '',
    status: oneOf(param(sp, 'status'), Object.keys(STATUSES)) ?? '',
    attention: oneOf<Attention>(param(sp, 'attention'), ['ACCREDITATION_ENDING', 'ACCREDITATION_NONE']) ?? '',
  };
  const cursor = param(sp, 'cursor');
  const query = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '')) as Record<string, string>;

  const [list, desk, settings, units, curricula] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/programmes', { params: { query: { ...query, limit: PAGE, ...(cursor ? { cursor } : {}) } } })),
    serverGet((api) => api.GET('/api/v1/catalogue/desk')),
    serverGet((api) => api.GET('/api/v1/catalogue/settings')),
    serverGet((api) => api.GET('/api/v1/org/units')),
    // Spec 0048 Q26: the curriculum desk, Academics' own; answered only while Academics is on.
    serverGet((api) => api.GET('/api/v1/curriculum/desk')),
  ]);
  if (list.status === 403 || list.status === 404) notFound();

  const filtered = Object.keys(query).length > 0;
  const rows = list.status === 200 && list.data ? list.data.data : [];
  const next = list.status === 200 && list.data ? list.data.page.nextCursor : null;
  const owners = units.status === 200 && units.data ? units.data.data.filter((u) => u.parentId !== null && u.state !== 'ARCHIVED').sort((a, b) => a.name.localeCompare(b.name)) : [];
  const qualifications = settings.status === 200 && settings.data ? settings.data.qualifications.filter((q) => q.offered) : [];
  const pageAt = (c: string | null) => {
    const p = new URLSearchParams(query);
    if (c) p.set('cursor', c);
    const qs = p.toString();
    return qs ? `/workspace/programmes?${qs}` : '/workspace/programmes';
  };
  const without = new URLSearchParams(Object.fromEntries(Object.entries(query).filter(([k]) => k !== 'attention'))).toString();

  return (
    <div className="page page--wide catalogue">
      <div className="catalogue__head">
        <div>
          <h1 className="page__title">Programmes</h1>
          <p className="page__lede">
            {manager ? 'What’s waiting on you, then every programme the institution runs.' : 'The institution’s programmes: their awards, owners, durations and standing.'}
          </p>
        </div>
        <nav className="catalogue__tools" aria-label="Programme pages">
          {lists ? (
            <Link className={buttonClass('quiet')} href="/workspace/academic-settings">
              <Sliders size={20} />
              Academic settings
            </Link>
          ) : null}
          {manager ? (
            <>
              <Link className={buttonClass('quiet')} href="/workspace/imports/new?importer=catalogue.programmes">
                <Upload size={20} />
                Import programmes
              </Link>
              <Link className={buttonClass('action')} href="/workspace/programmes/new">
                <Plus size={20} />
                Add a programme
              </Link>
            </>
          ) : null}
        </nav>
      </div>

      {desk.status === 200 && desk.data && !filtered && !cursor ? <Desk counts={desk.data} /> : null}
      {curricula.status === 200 && curricula.data && !filtered && !cursor ? <CurriculumDesk desk={curricula.data} /> : null}

      <section className="plist" aria-labelledby="plist-title">
        <h2 id="plist-title" className="section-title">
          {values.attention ? 'Needing attention' : 'Every programme'}
        </h2>
        <ListFilters values={values} units={owners} qualifications={qualifications} />
        {values.attention ? (
          <p className="plist__focus">
            <span>{ATTENTION[values.attention as Attention]}</span>
            <Link className="plist__focus-clear" href={without ? `/workspace/programmes?${without}` : '/workspace/programmes'} aria-label="Show every programme">
              <Close size={16} />
            </Link>
          </p>
        ) : null}
        {list.status !== 200 ? (
          <Notice requestId={list.requestId}>The programmes couldn’t be loaded. Reload the page to try again.</Notice>
        ) : (
          <div className="uv-card plist__card">
            <ProgrammeTable rows={rows} filtered={filtered} />
          </div>
        )}
        {cursor || next ? (
          <nav className="pager" aria-label="Pages of programmes">
            {cursor ? (
              <Link className={buttonClass('quiet')} href={pageAt(null)}>
                <ArrowLeft size={18} />
                Back to the first page
              </Link>
            ) : null}
            {next ? (
              <Link className={`${buttonClass('quiet')} pager__next`} href={pageAt(next)}>
                Next page
                <ArrowRight size={18} />
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </div>
  );
}
