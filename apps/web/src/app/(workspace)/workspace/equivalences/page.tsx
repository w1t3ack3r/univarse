import { ArrowLeft, ArrowRight, buttonClass, ChevronRight, Notice, Plus } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { param } from '../programmes/words';
import { SHOW_KEYS, SHOWS, type Show } from '../courses/words';
import { EquivalenceItem } from './parts';
import '../worklist.css';
import '../programmes/catalogue.css';
import '../courses/courses.css';

export const metadata: Metadata = { title: 'Equivalences' };

const PAGE = '50';

/**
 * Spec 0047 PR D2: the equivalences, one list at a time. Approved and ended ones are everyone's who reads courses (Q24);
 * what waits, and what was turned down, only where the person may propose or approve. An approver starts at what waits
 * for their decision, a proposer at what waits, everyone else at what's approved. The API scopes every list.
 */
export default async function EquivalencesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireSession();
  const sp = await searchParams;
  const approver = me.permissions.includes('catalogue.equivalence.approve');
  const proposer = me.permissions.includes('catalogue.equivalence.propose') || (me.unitPermissions ?? []).includes('catalogue.equivalence.propose');
  const tabs = SHOW_KEYS.filter((k) => (k === 'TO_DECIDE' ? approver : k === 'WAITING' || k === 'TURNED_DOWN' ? approver || proposer : true));
  const asked = param(sp, 'show');
  const show: Show = tabs.find((k) => k === asked) ?? (approver ? 'TO_DECIDE' : proposer ? 'WAITING' : 'APPROVED');
  const cursor = param(sp, 'cursor');

  const list = await serverGet((api) => api.GET('/api/v1/equivalences', { params: { query: { show, limit: PAGE, ...(cursor ? { cursor } : {}) } } }));
  if (list.status === 403 || list.status === 404) notFound();
  const rows = list.status === 200 && list.data ? list.data.data : [];
  const next = list.status === 200 && list.data ? list.data.page.nextCursor : null;
  const at = (c: string | null) => `/workspace/equivalences?show=${show}${c ? `&cursor=${encodeURIComponent(c)}` : ''}`;

  return (
    <div className="page page--wide catalogue">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href="/workspace/courses">Courses</Link>
        <ChevronRight size={16} />
        <span aria-current="page">Equivalences</span>
      </nav>
      <div className="catalogue__head">
        <div>
          <h1 className="page__title">Equivalences</h1>
          <p className="page__lede">Courses that count for one another. One person proposes; another records the academic body’s decision.</p>
        </div>
        {proposer ? (
          <nav className="catalogue__tools" aria-label="Equivalence pages">
            <Link className={buttonClass('action')} href="/workspace/equivalences/new">
              <Plus size={20} />
              Propose an equivalence
            </Link>
          </nav>
        ) : null}
      </div>

      <nav className="eqtabs" aria-label="Which equivalences">
        {tabs.map((k) => (
          <Link key={k} className="eqtabs__tab" href={`/workspace/equivalences?show=${k}`} aria-current={k === show ? 'page' : undefined}>
            {SHOWS[k].tab}
          </Link>
        ))}
      </nav>

      <section className="plist" aria-labelledby="eqlist-title">
        <h2 id="eqlist-title" className="section-title">
          {SHOWS[show].title}
        </h2>
        {list.status !== 200 ? (
          <Notice requestId={list.requestId}>The equivalences couldn’t be loaded. Reload the page to try again.</Notice>
        ) : rows.length === 0 ? (
          <div className="uv-card plist__card">
            <div className="plist__empty">
              <p className="plist__empty-title">{SHOWS[show].empty}</p>
              {proposer && show !== 'TURNED_DOWN' ? <p>Propose one from a course’s page, or with the button above.</p> : null}
            </div>
          </div>
        ) : (
          <div className="uv-card plist__card">
            <ul className="eqitems">
              {rows.map((e) => (
                <EquivalenceItem key={e.id} e={e} />
              ))}
            </ul>
          </div>
        )}
        {cursor || next ? (
          <nav className="pager" aria-label="Pages of equivalences">
            {cursor ? (
              <Link className={buttonClass('quiet')} href={at(null)}>
                <ArrowLeft size={18} />
                Back to the first page
              </Link>
            ) : null}
            {next ? (
              <Link className={`${buttonClass('quiet')} pager__next`} href={at(next)}>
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
