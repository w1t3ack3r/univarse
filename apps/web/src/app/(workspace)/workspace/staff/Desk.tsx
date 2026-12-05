import { ArrowRight, Check } from '@univarse/ui';
import Link from 'next/link';
import { serverGet } from '@/lib/server-api';
import { count, day, ENDING_DAYS, instant, place, rollName } from './words';

const PREVIEW = 3;

interface Counts {
  emailChanges: number | null;
  termsEnding: number | null;
  notInvited: number | null;
}

/**
 * The desk (the surface's direction): what waits on this person, each a white card holding its first rows and a link
 * to its whole worklist. A card shows only to those who may act on it and only while something waits; when nothing
 * does, one calm line says so. Never a big number with a label: the rows are the content.
 */
export async function Desk({ counts, manager, appointer }: { counts: Counts; manager: boolean; appointer: boolean }) {
  const want = {
    email: (counts.emailChanges ?? 0) > 0,
    ending: (counts.termsEnding ?? 0) > 0,
    invite: (counts.notInvited ?? 0) > 0,
  };
  if (!manager && !appointer) return null;
  const [changes, ending, invite] = await Promise.all([
    want.email ? serverGet((api) => api.GET('/api/v1/staff/email-changes')) : null,
    want.ending ? serverGet((api) => api.GET('/api/v1/appointments', { params: { query: { endingWithin: String(ENDING_DAYS), limit: String(PREVIEW) } } })) : null,
    want.invite ? serverGet((api) => api.GET('/api/v1/staff', { params: { query: { invitable: 'true', limit: String(PREVIEW) } } })) : null,
  ]);
  const waiting = (changes?.data?.data ?? []).filter((c) => !c.mine).slice(0, PREVIEW);
  const terms = (ending?.data?.data ?? []).slice().sort((a, b) => (a.endsOn ?? '').localeCompare(b.endsOn ?? ''));
  const pending = invite?.data?.data ?? [];

  if (!want.email && !want.ending && !want.invite) {
    return (
      <p className="desk__clear">
        <span className="desk__clear-mark" aria-hidden="true">
          <Check size={18} />
        </span>
        Nothing is waiting on you. Email changes, terms ending soon and staff to invite appear here.
      </p>
    );
  }

  return (
    <section className="desk" aria-label="Waiting on you">
      {want.email ? (
        <article className="desk__card" aria-labelledby="desk-email">
          <h2 id="desk-email" className="desk__title">
            Email changes to approve
            <span className="desk__count">{counts.emailChanges}</span>
          </h2>
          <p className="desk__why">Each was asked for by a colleague and waits for a second person.</p>
          <ul className="desk__rows">
            {waiting.map((c) => (
              <li key={c.id} className="desk__row">
                <Link className="desk__name" href={`/workspace/staff/${c.staff.id}`}>
                  {c.staff.name}
                </Link>
                <span className="desk__meta">
                  {c.staff.staffNumber} · asked {instant(c.requestedAt)}
                </span>
              </li>
            ))}
          </ul>
          <Link className="desk__more" href="/workspace/staff/email-changes">
            Review {count(counts.emailChanges ?? 0, 'change', 'changes')}
            <ArrowRight size={18} />
          </Link>
        </article>
      ) : null}

      {want.ending ? (
        <article className="desk__card" aria-labelledby="desk-ending">
          <h2 id="desk-ending" className="desk__title">
            Terms ending in {ENDING_DAYS} days
            <span className="desk__count">{counts.termsEnding}</span>
          </h2>
          <p className="desk__why">Extend them, or appoint the next holder before the office falls vacant.</p>
          <ul className="desk__rows">
            {terms.map((a) => (
              <li key={a.id} className="desk__row">
                <Link className="desk__name" href={`/workspace/staff/${a.staff.id}`}>
                  {a.staff.name}
                </Link>
                <span className="desk__meta">
                  {a.acting ? 'Acting ' : ''}
                  {a.office.name}, {place(a.unit)} · ends {a.endsOn ? day(a.endsOn) : ''}
                </span>
              </li>
            ))}
          </ul>
          <Link className="desk__more" href={`/workspace/staff/offices?ending=${String(ENDING_DAYS)}`}>
            See all {count(counts.termsEnding ?? 0, 'term', 'terms')}
            <ArrowRight size={18} />
          </Link>
        </article>
      ) : null}

      {want.invite ? (
        <article className="desk__card" aria-labelledby="desk-invite">
          <h2 id="desk-invite" className="desk__title">
            Not invited yet
            <span className="desk__count">{counts.notInvited}</span>
          </h2>
          <p className="desk__why">They have an email but no invitation to set their password.</p>
          <ul className="desk__rows">
            {pending.map((s) => (
              <li key={s.id} className="desk__row">
                <Link className="desk__name" href={`/workspace/staff/${s.id}`}>
                  {rollName(s)}
                </Link>
                <span className="desk__meta">
                  {s.staffNumber}
                  {s.primaryUnit ? ` · ${s.primaryUnit.name}` : ''}
                </span>
              </li>
            ))}
          </ul>
          <Link className="desk__more" href="/workspace/staff?invitable=true">
            Choose whom to invite
            <ArrowRight size={18} />
          </Link>
        </article>
      ) : null}
    </section>
  );
}
