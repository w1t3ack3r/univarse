import { ArrowRight, Check, Clock, Close, History, Swap } from '@univarse/ui';
import Link from 'next/link';
import { day, instant } from '../programmes/words';
import { creditUnits, EQUIVALENCE_STATUSES, pairWords, type Equivalence, type EquivalenceCourse } from '../courses/words';

const TONE = { PROPOSED: 'fair', APPROVED: 'good', REJECTED: 'none', WITHDRAWN: 'none' } as const;

const ICON = { PROPOSED: Clock, APPROVED: Check, REJECTED: Close, WITHDRAWN: Close } as const;

/** An equivalence's state in a chip, in words and an icon, the colour third: waiting, approved (or ended), turned down, withdrawn. */
export function EquivalenceStatus({ e }: { e: Pick<Equivalence, 'status' | 'endsFrom'> }) {
  if (e.status === 'APPROVED' && e.endsFrom !== null)
    return (
      <span className="standing standing--none">
        <History size={14} />
        Ends from {e.endsFrom}
      </span>
    );
  const Icon = ICON[e.status];
  return (
    <span className={`standing standing--${TONE[e.status]}`}>
      <Icon size={14} />
      {EQUIVALENCE_STATUSES[e.status]}
    </span>
  );
}

function Side({ title, courses, total }: { title: string; courses: readonly EquivalenceCourse[]; total: number }) {
  return (
    <div className="eqside">
      <p className="eqside__title">{title}</p>
      <ul className="eqside__courses">
        {courses.map((c) => (
          <li key={c.id} className="eqside__course">
            <Link href={`/workspace/courses/${c.id}`} className="eqside__link">
              <span className="code-chip">{c.code}</span> {c.title}
            </Link>
            <span className="eqside__meta">
              {creditUnits(c.creditUnits)} · {c.owner.name}
              {c.status === 'RETIRED' ? ' · retired' : ''}
            </span>
          </li>
        ))}
      </ul>
      <p className="eqside__total">{creditUnits(total)} in all</p>
    </div>
  );
}

/**
 * Q19: the two sides, and which way they count. Each side's units today are added up for the person who decides, and a
 * difference is said in words, never hidden (Q19: shown to the approver).
 */
export function Sides({ e }: { e: Equivalence }) {
  const gap = Math.abs(e.passedUnits - e.countsAsUnits);
  return (
    <div className="eqsides">
      <div className="eqsides__pair">
        <Side title={e.oneWay ? 'Passing' : 'One side'} courses={e.passed} total={e.passedUnits} />
        <div className="eqsides__way" aria-hidden="true">
          {e.oneWay ? <ArrowRight size={22} /> : <Swap size={22} />}
        </div>
        <Side title={e.oneWay ? 'Counts for' : 'The other side'} courses={e.countsAs} total={e.countsAsUnits} />
      </div>
      <p className="eqsides__words">
        {e.oneWay ? 'One way only: passing the second side doesn’t count for the first. ' : ''}
        {gap > 0 ? `The sides differ by ${creditUnits(gap)}.` : 'Both sides carry the same units.'}
      </p>
    </div>
  );
}

/** When it applies, and to which programmes. */
export function Terms({ e }: { e: Equivalence }) {
  return (
    <dl className="pfacts eqterms">
      <div>
        <dt>Applies from</dt>
        <dd>{e.appliesFrom}</dd>
      </div>
      {e.endsFrom ? (
        <div>
          <dt>No longer applies from</dt>
          <dd>{e.endsFrom}</dd>
        </div>
      ) : null}
      <div>
        <dt>For</dt>
        <dd>{e.programmes.length === 0 ? 'Every programme' : e.programmes.map((p) => (p.code ? `${p.name} (${p.code})` : p.name)).join(', ')}</dd>
      </div>
      {e.approval ? (
        <div>
          <dt>Decided by</dt>
          <dd>
            {e.approval.body}, {day(e.approval.decidedOn)}
            {e.approval.reference ? ` (${e.approval.reference})` : ''}
          </dd>
        </div>
      ) : null}
      {e.end ? (
        <div>
          <dt>End decided by</dt>
          <dd>
            {e.end.body}, {day(e.end.decidedOn)}
            {e.end.reference ? ` (${e.end.reference})` : ''}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

/**
 * Q20, the owner's Option 1: two people, shown as two steps of one trail. Who proposed it and why, then who decided and
 * what, or that it waits for someone else. Shown only where the API gives the trail (`detailed`, Q24).
 */
export function Trail({ e }: { e: Equivalence }) {
  if (!e.detailed) return <p className="plist__none">Who proposed and decided it shows to those who may propose or approve equivalences for its courses.</p>;
  return (
    <ol className="eqtrail">
      {e.proposals.map((p) => {
        const what = p.kind === 'END' ? `To end it from ${p.endsFrom ?? ''}` : 'To approve it';
        return (
          <li key={p.id} className="eqtrail__item">
            <div className="eqtrail__step" data-step="proposed">
              <p className="eqtrail__who">
                <span className="eqtrail__role">Proposed</span> {p.proposedBy?.displayName ?? 'Someone no longer listed'}
              </p>
              <p className="eqtrail__meta">
                {what} · {instant(p.proposedAt)}
              </p>
              <p className="eqtrail__reason">{p.reason}</p>
            </div>
            <div className="eqtrail__step" data-step={p.status.toLowerCase()}>
              {p.status === 'PROPOSED' ? (
                <p className="eqtrail__who">
                  <span className="eqtrail__role">Waiting</span> for someone else’s decision
                </p>
              ) : (
                <>
                  <p className="eqtrail__who">
                    <span className="eqtrail__role">{p.status === 'APPROVED' ? 'Approved' : p.status === 'REJECTED' ? 'Turned down' : 'Withdrawn'}</span>{' '}
                    {p.decidedBy?.displayName ?? 'Someone no longer listed'}
                  </p>
                  {p.decidedAt ? <p className="eqtrail__meta">{instant(p.decidedAt)}</p> : null}
                  {p.rejectionReason ? <p className="eqtrail__reason">{p.rejectionReason}</p> : null}
                </>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** One equivalence in a list: its pair in words (the link), its state, and when it applies. */
export function EquivalenceItem({ e }: { e: Equivalence }) {
  const open = e.proposals.find((p) => p.status === 'PROPOSED');
  return (
    <li className="eqitem">
      <Link className="eqitem__name" href={`/workspace/equivalences/${e.id}`}>
        {pairWords(e)}
      </Link>
      <span className="eqitem__chips">
        <EquivalenceStatus e={e} />
        {open?.kind === 'END' ? (
          <span className="standing standing--fair">
            <Clock size={14} />
            End proposed from {open.endsFrom ?? ''}
          </span>
        ) : null}
      </span>
      <span className="eqitem__meta">
        From {e.appliesFrom}
        {e.endsFrom ? ` to ${e.endsFrom}` : ''} · {e.programmes.length === 0 ? 'every programme' : `${String(e.programmes.length)} ${e.programmes.length === 1 ? 'programme' : 'programmes'}`}
        {open?.proposedBy ? ` · proposed by ${open.proposedBy.displayName}` : ''}
      </span>
    </li>
  );
}
