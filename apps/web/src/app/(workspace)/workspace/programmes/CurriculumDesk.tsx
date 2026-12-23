import Link from 'next/link';
import type { Desk } from '../curricula/words';

type List = NonNullable<Desk['toDecide']>;

/** One card: what waits, its first rows (the programme, the version, the stage), and why it's yours. */
function Card({ id, title, why, list }: { id: string; title: string; why: string; list: List }) {
  return (
    <article className="desk__card" aria-labelledby={id}>
      <h2 id={id} className="desk__title">
        {title}
        <span className="desk__count">{list.count}</span>
      </h2>
      <p className="desk__why">{why}</p>
      <ul className="desk__rows">
        {list.items.map((v) => (
          <li key={v.id} className="desk__row">
            <Link className="desk__name" href={`/workspace/curricula/${v.id}`}>
              {v.programme.award} {v.programme.name}, version {v.label}
            </Link>
            <span className="desk__meta">
              {v.cohort}
              {v.waitingAt ? ` · at ${v.waitingAt}` : ''}
            </span>
          </li>
        ))}
      </ul>
      {list.count > list.items.length ? <p className="desk__why">And {String(list.count - list.items.length)} more, the oldest shown first.</p> : null}
    </article>
  );
}

/**
 * Spec 0048 Q26: the curriculum desk, beside the catalogue's (Academics is its own product, so its own desk). Stages the
 * person holds, approved versions to publish (the Registry), and stages nobody holds (to those who make appointments).
 * A card shows only to those who may act on it (the API answers null otherwise) and only while something waits.
 */
export function CurriculumDesk({ desk }: { desk: Desk }) {
  const { toDecide, toPublish, vacant } = desk;
  const any = [toDecide, toPublish, vacant].some((l) => l !== null && l.count > 0);
  if (!any) return null;
  return (
    <section className="desk" aria-label="Curricula waiting on you">
      {toDecide && toDecide.count > 0 ? <Card id="cdesk-decide" title="Curricula to decide" why="Waiting at a stage you hold." list={toDecide} /> : null}
      {toPublish && toPublish.count > 0 ? <Card id="cdesk-publish" title="Curricula to publish" why="Approved through every stage; published when you choose." list={toPublish} /> : null}
      {vacant && vacant.count > 0 ? <Card id="cdesk-vacant" title="Waiting with nobody to decide" why="The office at their stage has no holder. An appointment, or an acting one, lets them move." list={vacant} /> : null}
    </section>
  );
}
