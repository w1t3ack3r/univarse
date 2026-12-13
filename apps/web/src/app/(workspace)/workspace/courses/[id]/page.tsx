import { buttonClass, ChevronRight, Notice, Swap } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { day, instant, isUuid } from '../../programmes/words';
import { EquivalenceItem } from '../../equivalences/parts';
import { CHANGE_WORDS, COMPONENTS, COURSE_STATUSES, creditUnits, PER, SEMESTERS } from '../words';
import { CourseActions } from './CourseActions';
import '../../worklist.css';
import '../../programmes/catalogue.css';
import '../courses.css';

export const metadata: Metadata = { title: 'Course' };

/**
 * Spec 0047 PR D2: one course. Everyone who reads courses reads it, its history and its approved equivalences (Q24); who
 * changed it and why, and the proposals, only those who may act on them. A manager's tasks sit under the header; the
 * proposal of an equivalence starts here with this course on one side.
 */
export default async function CoursePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const course = await serverGet((api) => api.GET('/api/v1/courses/{id}', { params: { path: { id } } }));
  if (course.status === 404 || course.status === 403) notFound();
  if (course.status !== 200 || !course.data) {
    return (
      <div className="page catalogue">
        <Notice requestId={course.requestId}>The course couldn’t be loaded. Reload the page to try again.</Notice>
      </div>
    );
  }
  const c = course.data;
  const manage = c.can.manage;
  const [history, equivalences, settings, units] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/courses/{id}/history', { params: { path: { id } } })),
    serverGet((api) => api.GET('/api/v1/equivalences', { params: { query: { courseId: id, limit: '100' } } })),
    manage ? serverGet((api) => api.GET('/api/v1/catalogue/settings')) : null,
    manage ? serverGet((api) => api.GET('/api/v1/org/units')) : null,
  ]);
  const rows = history.status === 200 && history.data ? history.data.data : [];
  const eqs = equivalences.status === 200 && equivalences.data ? equivalences.data.data : [];
  const owners = (units?.data?.data ?? [])
    .filter((u) => u.parentId !== null && u.state === 'ACTIVE')
    .map((u) => ({ id: u.id, name: u.name, code: u.code }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const levels = (settings?.data?.courseLevels ?? []).filter((l) => l.status === 'ACTIVE');
  const tags = (settings?.data?.courseTags ?? []).filter((t) => t.status === 'ACTIVE');

  return (
    <div className="page page--wide catalogue">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href="/workspace/courses">Courses</Link>
        <ChevronRight size={16} />
        <span aria-current="page">{c.code}</span>
      </nav>

      <header className="uv-card phead">
        <div className="phead__title">
          <h1 className="phead__name">
            <span className="code-chip chead__code">{c.code}</span> {c.title}
          </h1>
        </div>
        <div className="phead__chips">
          <span className={`pstatus pstatus--${c.status === 'ACTIVE' ? 'active' : 'closed'}`}>{COURSE_STATUSES[c.status]}</span>
          <span className="phead__fact">{creditUnits(c.creditUnits)}</span>
          {c.level ? <span className="phead__fact">{c.level.name}</span> : null}
          {c.usualSemester ? <span className="phead__fact">{SEMESTERS[c.usualSemester] ?? `Semester ${String(c.usualSemester)}`}</span> : null}
        </div>
        <p className="phead__owner">
          Owned by <strong>{c.owner.name}</strong>
        </p>
        {c.description ? <p className="phead__about">{c.description}</p> : null}
        {manage ? <CourseActions c={c} units={owners} levels={levels} tags={tags} /> : null}
      </header>

      <div className="pgrid">
        <section className="uv-card pcard" aria-labelledby="eq-title">
          <div className="pcard__head">
            <h2 id="eq-title" className="pcard__title">
              Equivalences
            </h2>
            {c.can.proposeEquivalence ? (
              <Link className={buttonClass('quiet')} href={`/workspace/equivalences/new?courseId=${c.id}`}>
                <Swap size={20} />
                Propose one
              </Link>
            ) : null}
          </div>
          {eqs.length === 0 ? (
            <p className="plist__none">None names this course{c.can.proposeEquivalence ? '.' : ' that you may see.'}</p>
          ) : (
            <ul className="eqitems">
              {eqs.map((e) => (
                <EquivalenceItem key={e.id} e={e} />
              ))}
            </ul>
          )}
        </section>

        <div className="pside">
          <section className="uv-card pcard" aria-labelledby="facts-title">
            <h2 id="facts-title" className="pcard__title">
              The course
            </h2>
            <dl className="pfacts">
              <div>
                <dt>Code</dt>
                <dd>{c.codeLocked ? `${c.code}, fixed: a record depends on it` : c.code}</dd>
              </div>
              <div>
                <dt>Tags</dt>
                <dd>{c.tags.length === 0 ? 'None' : c.tags.map((t) => t.name).join(', ')}</dd>
              </div>
              <div>
                <dt>Contact hours</dt>
                <dd>
                  {c.contactHours.length === 0
                    ? 'Not stated'
                    : c.contactHours.map((h) => (
                        <span key={h.component} className="cfacts__hours">
                          {COMPONENTS[h.component]}: {h.hours} {PER[h.per]}
                        </span>
                      ))}
                </dd>
              </div>
              <div>
                <dt>In the catalogue since</dt>
                <dd>{day(c.createdOn)}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>

      <section className="uv-card pcard" aria-labelledby="history-title">
        <h2 id="history-title" className="pcard__title">
          History
        </h2>
        <details className="phistory">
          <summary>{rows.length === 1 ? 'One change' : `${String(rows.length)} changes`}, newest first</summary>
          <ul className="plain-rows">
            {rows.map((h) => (
              <li key={h.id} className="plain-row">
                <span className="plain-row__main">{h.kinds.map((k) => CHANGE_WORDS[k]).join(', ')}</span>
                <span className="plain-row__meta">
                  From {day(h.effectiveFrom)}, recorded {instant(h.recordedAt)}
                  {h.actor ? ` by ${h.actor.displayName}` : ''}
                </span>
                {h.reason ? <span className="plain-row__meta">Reason: {h.reason}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      </section>
    </div>
  );
}
