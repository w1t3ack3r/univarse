import { ArrowRight, Check } from '@univarse/ui';
import Link from 'next/link';
import { serverGet } from '@/lib/server-api';
import { attentionOf, count, ENDING_DAYS, ending, fullName, regulatorShort, type ProgrammeRow } from './words';

const PREVIEW = 3;

interface Counts {
  accreditationEnding: number | null;
  accreditationNone: number | null;
}

/**
 * The desk (the surface's direction, "the desk first"): what waits on this person, each a compact white card holding
 * its first rows and a link to the filtered list. A card shows only to those who may act on it (the API answers null
 * otherwise) and only while something waits; when nothing does, one calm line says so. The rows are the content.
 */
export async function Desk({ counts }: { counts: Counts }) {
  if (counts.accreditationEnding === null && counts.accreditationNone === null) return null;
  const want = { ending: (counts.accreditationEnding ?? 0) > 0, none: (counts.accreditationNone ?? 0) > 0 };
  const rows = (attention: 'ACCREDITATION_ENDING' | 'ACCREDITATION_NONE') =>
    serverGet((api) => api.GET('/api/v1/programmes', { params: { query: { attention, limit: String(PREVIEW) } } }));
  const [ending$, none$] = await Promise.all([want.ending ? rows('ACCREDITATION_ENDING') : null, want.none ? rows('ACCREDITATION_NONE') : null]);
  const endingRows: readonly ProgrammeRow[] = ending$?.data?.data ?? [];
  const noneRows: readonly ProgrammeRow[] = none$?.data?.data ?? [];

  if (!want.ending && !want.none) {
    return (
      <p className="desk__clear">
        <span className="desk__clear-mark" aria-hidden="true">
          <Check size={18} />
        </span>
        Nothing is waiting on you. Accreditation ending soon, and active programmes with none recorded, appear here.
      </p>
    );
  }

  return (
    <section className="desk" aria-label="Waiting on you">
      {want.ending ? (
        <article className="desk__card" aria-labelledby="desk-ending">
          <h2 id="desk-ending" className="desk__title">
            Accreditation ending
            <span className="desk__count">{counts.accreditationEnding}</span>
          </h2>
          <p className="desk__why">Ending within {ENDING_DAYS} days, or already ended. Record the regulator’s next decision.</p>
          <ul className="desk__rows">
            {endingRows.map((p) => (
              <li key={p.id} className="desk__row">
                <Link className="desk__name" href={`/workspace/programmes/${p.id}`}>
                  {fullName(p)}
                </Link>
                <span className="desk__meta">
                  {attentionOf(p, 'ACCREDITATION_ENDING')
                    .map((s) => `${regulatorShort(s)} ${ending(s)}`)
                    .join(' · ')}
                </span>
              </li>
            ))}
          </ul>
          <Link className="desk__more" href="/workspace/programmes?attention=ACCREDITATION_ENDING">
            {counts.accreditationEnding === 1 ? 'See it in the list' : `See all ${count(counts.accreditationEnding ?? 0, 'programme', 'programmes')}`}
            <ArrowRight size={18} />
          </Link>
        </article>
      ) : null}

      {want.none ? (
        <article className="desk__card" aria-labelledby="desk-none">
          <h2 id="desk-none" className="desk__title">
            Active, none recorded
            <span className="desk__count">{counts.accreditationNone}</span>
          </h2>
          <p className="desk__why">Running with no decision recorded from a regulator that accredits the award.</p>
          <ul className="desk__rows">
            {noneRows.map((p) => (
              <li key={p.id} className="desk__row">
                <Link className="desk__name" href={`/workspace/programmes/${p.id}`}>
                  {fullName(p)}
                </Link>
                <span className="desk__meta">
                  {p.owner.name} · nothing from{' '}
                  {attentionOf(p, 'ACCREDITATION_NONE')
                    .map((s) => regulatorShort(s))
                    .join(' or ')}
                </span>
              </li>
            ))}
          </ul>
          <Link className="desk__more" href="/workspace/programmes?attention=ACCREDITATION_NONE">
            {counts.accreditationNone === 1 ? 'See it in the list' : `See all ${count(counts.accreditationNone ?? 0, 'programme', 'programmes')}`}
            <ArrowRight size={18} />
          </Link>
        </article>
      ) : null}
    </section>
  );
}
