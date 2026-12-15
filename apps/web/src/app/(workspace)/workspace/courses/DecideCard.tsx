import { ArrowRight } from '@univarse/ui';
import Link from 'next/link';
import { serverGet } from '@/lib/server-api';
import { count } from '../programmes/words';
import { pairWords } from './words';

const PREVIEW = 3;

/**
 * The desk's equivalence card (PR D2): what waits for this person's decision, someone else's proposal of an equivalence
 * or of its end. The API counts it (`equivalencesToDecide`) and lists it (`show=TO_DECIDE`) the same way, so the count
 * and the link's list agree. Shown only while something waits; the caller passes the count.
 */
export async function DecideCard({ waiting }: { waiting: number }) {
  const rows = await serverGet((api) => api.GET('/api/v1/equivalences', { params: { query: { show: 'TO_DECIDE', limit: String(PREVIEW) } } }));
  const list = rows.status === 200 && rows.data ? rows.data.data : [];
  return (
    <article className="desk__card" aria-labelledby="desk-decide">
      <h2 id="desk-decide" className="desk__title">
        Equivalences to decide
        <span className="desk__count">{waiting}</span>
      </h2>
      <p className="desk__why">Proposed by someone else. Record the academic body’s decision, or turn it down.</p>
      <ul className="desk__rows">
        {list.map((e) => {
          const open = e.proposals.find((p) => p.status === 'PROPOSED');
          return (
            <li key={e.id} className="desk__row">
              <Link className="desk__name" href={`/workspace/equivalences/${e.id}`}>
                {pairWords(e)}
              </Link>
              <span className="desk__meta">
                {open?.kind === 'END' ? `End from ${open.endsFrom ?? ''}` : `From ${e.appliesFrom}`}
                {open?.proposedBy ? ` · proposed by ${open.proposedBy.displayName}` : ''}
              </span>
            </li>
          );
        })}
      </ul>
      <Link className="desk__more" href="/workspace/equivalences?show=TO_DECIDE">
        {waiting === 1 ? 'Open it in the list' : `See all ${count(waiting, 'equivalence', 'equivalences')}`}
        <ArrowRight size={18} />
      </Link>
    </article>
  );
}
