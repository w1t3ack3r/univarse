import { ArrowLeft, ArrowRight, buttonClass, Notice, Plus, Swap, Upload } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { isUuid, param } from '../programmes/words';
import { CourseFilters, type CourseListValues } from './CourseFilters';
import { CourseTable } from './CourseTable';
import { DecideCard } from './DecideCard';
import '../worklist.css';
import '../programmes/catalogue.css';
import './courses.css';

export const metadata: Metadata = { title: 'Courses' };

const PAGE = '50';

/**
 * Spec 0047 PR D2: the institution's courses, by code, searchable and filtered, a page at a time. Reading isn't limited
 * by scope (Q24): a Head of Computer Science finds Mathematics' courses to use them. Above the list, the desk's card for
 * equivalences waiting on the person, when any do (the same count and list as the Programmes desk). Adding and importing
 * are for those who manage courses somewhere; the API decides each one on its owner.
 */
export default async function CoursesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireSession();
  const sp = await searchParams;
  const held = (p: string) => me.permissions.includes(p) || (me.unitPermissions ?? []).includes(p) || (me.programmePermissions ?? []).includes(p);
  const manager = held('catalogue.course.manage');

  const values: CourseListValues = {
    q: (param(sp, 'q') ?? '').trim().slice(0, 100),
    unitId: isUuid(param(sp, 'unitId')) ? (param(sp, 'unitId') ?? '') : '',
    levelId: isUuid(param(sp, 'levelId')) ? (param(sp, 'levelId') ?? '') : '',
    tagId: isUuid(param(sp, 'tagId')) ? (param(sp, 'tagId') ?? '') : '',
    semester: ['1', '2', '3'].includes(param(sp, 'semester') ?? '') ? (param(sp, 'semester') ?? '') : '',
    status: param(sp, 'status') === 'RETIRED' ? 'RETIRED' : '',
  };
  const cursor = param(sp, 'cursor');
  const query = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '')) as Record<string, string>;

  const [list, desk, settings, units] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/courses', { params: { query: { ...query, limit: PAGE, ...(cursor ? { cursor } : {}) } } })),
    serverGet((api) => api.GET('/api/v1/catalogue/desk')),
    serverGet((api) => api.GET('/api/v1/catalogue/settings')),
    serverGet((api) => api.GET('/api/v1/org/units')),
  ]);
  if (list.status === 403 || list.status === 404) notFound();

  const filtered = Object.keys(query).length > 0;
  const rows = list.status === 200 && list.data ? list.data.data : [];
  const next = list.status === 200 && list.data ? list.data.page.nextCursor : null;
  const owners = units.status === 200 && units.data ? units.data.data.filter((u) => u.parentId !== null && u.state !== 'ARCHIVED').sort((a, b) => a.name.localeCompare(b.name)) : [];
  const levels = settings.status === 200 && settings.data ? settings.data.courseLevels.filter((l) => l.status === 'ACTIVE') : [];
  const tags = settings.status === 200 && settings.data ? settings.data.courseTags.filter((t) => t.status === 'ACTIVE') : [];
  const waiting = desk.status === 200 && desk.data ? desk.data.equivalencesToDecide : null;
  const pageAt = (c: string | null) => {
    const p = new URLSearchParams(query);
    if (c) p.set('cursor', c);
    const qs = p.toString();
    return qs ? `/workspace/courses?${qs}` : '/workspace/courses';
  };

  return (
    <div className="page page--wide catalogue">
      <div className="catalogue__head">
        <div>
          <h1 className="page__title">Courses</h1>
          <p className="page__lede">Every course the institution teaches, whoever owns it, and the equivalences between them.</p>
        </div>
        <nav className="catalogue__tools" aria-label="Course pages">
          <Link className={buttonClass('quiet')} href="/workspace/equivalences">
            <Swap size={20} />
            Equivalences
          </Link>
          {manager ? (
            <>
              <Link className={buttonClass('quiet')} href="/workspace/imports/new?importer=catalogue.courses">
                <Upload size={20} />
                Import courses
              </Link>
              <Link className={buttonClass('action')} href="/workspace/courses/new">
                <Plus size={20} />
                Add a course
              </Link>
            </>
          ) : null}
        </nav>
      </div>

      {waiting !== null && waiting > 0 && !filtered && !cursor ? (
        <section className="desk" aria-label="Waiting on you">
          <DecideCard waiting={waiting} />
        </section>
      ) : null}

      <section className="plist" aria-labelledby="clist-title">
        <h2 id="clist-title" className="section-title">
          {values.status === 'RETIRED' ? 'Retired courses' : 'Every course'}
        </h2>
        <CourseFilters values={values} units={owners} levels={levels} tags={tags} />
        {list.status !== 200 ? (
          <Notice requestId={list.requestId}>The courses couldn’t be loaded. Reload the page to try again.</Notice>
        ) : (
          <div className="uv-card plist__card">
            <CourseTable rows={rows} filtered={filtered} />
          </div>
        )}
        {cursor || next ? (
          <nav className="pager" aria-label="Pages of courses">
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
