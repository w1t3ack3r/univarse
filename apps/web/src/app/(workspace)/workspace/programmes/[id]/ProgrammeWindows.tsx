import Link from 'next/link';
import { STATE_WORDS, windowTimes, type ProgrammeWindows as Windows } from '../../calendar/words';

/**
 * Spec 0049 Q13, A9: this programme's windows in the active session, each with the times that apply to it and what
 * decided them (its own override, a unit's above it, or the window). The same answer a student of it will get.
 */
export function ProgrammeWindows({ data }: { data: Windows }) {
  if (!data.session) return <p className="acc__none">No session is active yet.</p>;
  const sessionHref = `/workspace/calendar/sessions/${data.session.id}`;
  const decided = (a: Windows['data'][number]) => (a.decidedBy.kind === 'PROGRAMME' ? 'Its own override' : a.decidedBy.kind === 'UNIT' ? `${a.decidedBy.unit.name}’s override` : null);
  return (
    <>
      <p className="settings__why">
        In <Link href={sessionHref}>{data.session.name}</Link>, in Lagos time.
      </p>
      {data.data.length === 0 ? <p className="acc__none">No windows in this session yet.</p> : null}
      <ul className="plain-rows">
        {data.data.map((a) => (
          <li key={a.window.id} className="plain-row plain-row--split">
            <span className="plain-row__text">
              <span className="plain-row__main">
                <Link href={`${sessionHref}?window=${a.window.id}`}>{a.window.typeName}</Link>
              </span>
              <span className="plain-row__meta">
                {windowTimes(a.opensAt, a.closesAt)}
                {decided(a) ? ` · ${decided(a) ?? ''}` : ''}
              </span>
            </span>
            <span className={`cal-chip cal-chip--${a.state.toLowerCase()}`}>{STATE_WORDS[a.state]}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
