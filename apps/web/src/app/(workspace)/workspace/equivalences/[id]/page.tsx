import { ChevronRight, Notice } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { isUuid } from '../../programmes/words';
import { pairWords } from '../../courses/words';
import { EquivalenceStatus, Sides, Terms, Trail } from '../parts';
import { institutionSessions } from '../../calendar/institution-sessions';
import { EquivalenceActions } from './EquivalenceActions';
import '../../worklist.css';
import '../../programmes/catalogue.css';
import '../../courses/courses.css';

export const metadata: Metadata = { title: 'Equivalence' };

/**
 * Spec 0047 PR D2: one equivalence, as the owner chose (Option 1's two-person presentation): the two sides and their
 * units, its terms, then the trail of who proposed and who decided. What the person may do follows from the API's `can`.
 * A proposal out of the person's scope is 404, as its route is.
 */
export default async function EquivalencePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const res = await serverGet((api) => api.GET('/api/v1/equivalences/{id}', { params: { path: { id } } }));
  if (res.status === 404 || res.status === 403) notFound();
  if (res.status !== 200 || !res.data) {
    return (
      <div className="page catalogue">
        <Notice requestId={res.requestId}>The equivalence couldn’t be loaded. Reload the page to try again.</Notice>
      </div>
    );
  }
  const e = res.data;
  return (
    <div className="page page--wide catalogue">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href="/workspace/courses">Courses</Link>
        <ChevronRight size={16} />
        <Link href="/workspace/equivalences">Equivalences</Link>
        <ChevronRight size={16} />
        <span aria-current="page">This equivalence</span>
      </nav>

      <header className="uv-card phead">
        <div className="phead__title">
          <h1 className="phead__name">{pairWords(e)}</h1>
        </div>
        <div className="phead__chips">
          <EquivalenceStatus e={e} />
        </div>
        <Sides e={e} />
        <EquivalenceActions e={e} own={await institutionSessions()} />
      </header>

      <div className="pgrid">
        <section className="uv-card pcard" aria-labelledby="trail-title">
          <h2 id="trail-title" className="pcard__title">
            Proposed and decided
          </h2>
          <Trail e={e} />
        </section>
        <div className="pside">
          <section className="uv-card pcard" aria-labelledby="terms-title">
            <h2 id="terms-title" className="pcard__title">
              Its terms
            </h2>
            <Terms e={e} />
          </section>
        </div>
      </div>
    </div>
  );
}
