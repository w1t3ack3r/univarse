import { ChevronRight } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { isUuid, param } from '../../programmes/words';
import { institutionSessions } from '../../calendar/institution-sessions';
import { ProposeEquivalence, type Pick } from './ProposeEquivalence';
import '../../worklist.css';
import '../../programmes/catalogue.css';
import '../../courses/courses.css';

export const metadata: Metadata = { title: 'Propose an equivalence' };

/**
 * Spec 0047 PR D2: a proposal of an equivalence, for someone else to decide (Q20). From a course's page it starts with
 * that course on one side. The API checks the proposer covers one of its courses' owners (Q23).
 */
export default async function NewEquivalencePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireSession();
  const proposer = me.permissions.includes('catalogue.equivalence.propose') || (me.unitPermissions ?? []).includes('catalogue.equivalence.propose');
  if (!proposer) notFound();
  const courseId = param(await searchParams, 'courseId');
  let start: Pick | null = null;
  if (isUuid(courseId)) {
    const c = await serverGet((api) => api.GET('/api/v1/courses/{id}', { params: { path: { id: courseId } } }));
    if (c.status === 200 && c.data) start = { id: c.data.id, code: c.data.code, title: c.data.title, creditUnits: c.data.creditUnits, status: c.data.status };
  }
  return (
    <div className="page page--wide catalogue">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href="/workspace/courses">Courses</Link>
        <ChevronRight size={16} />
        <Link href="/workspace/equivalences">Equivalences</Link>
        <ChevronRight size={16} />
        <span aria-current="page">Propose one</span>
      </nav>
      <div className="catalogue__intro">
        <h1 className="page__title">Propose an equivalence</h1>
        <p className="page__lede">Courses that stand for the same learning. Someone else records the academic body’s decision.</p>
      </div>
      <ProposeEquivalence start={start} own={await institutionSessions()} />
    </div>
  );
}
