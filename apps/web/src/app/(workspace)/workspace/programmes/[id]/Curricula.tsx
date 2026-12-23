import { Check, ChevronRight } from '@univarse/ui';
import Link from 'next/link';
import { appliesFrom, STATUSES, type VersionRow } from '../../curricula/words';
import { NewCurriculum } from './NewCurriculum';
import { NO_SESSIONS, type InstitutionSessions } from '../../calendar/sessions';

const IN_PROGRESS = new Set(['DRAFT', 'IN_REVIEW', 'RETURNED', 'APPROVED']);

/**
 * Spec 0048 Q25: a programme's curricula — the one new students get now, those in progress, and the rest by cohort,
 * the newest first. Shown only when the API answers (Academics on, and the person may read curricula).
 */
export function Curricula({ programmeId, rows, more, canStart, own = NO_SESSIONS }: { programmeId: string; rows: readonly VersionRow[]; more: boolean; canStart: boolean; own?: InstitutionSessions }) {
  const current = rows.find((r) => r.current) ?? null;
  const inProgress = rows.filter((r) => IN_PROGRESS.has(r.status));
  const earlier = rows.filter((r) => !r.current && !IN_PROGRESS.has(r.status));
  const row = (r: VersionRow) => (
    <li key={r.id} className="vrow">
      <Link className="vrow__link" href={`/workspace/curricula/${r.id}`}>
        <span className="vrow__label">Version {r.label}</span>
        <span className="vrow__cohort">{appliesFrom(r.cohort)}</span>
        <span className={`vstatus vstatus--${r.status.toLowerCase()}`}>{STATUSES[r.status]}</span>
        <ChevronRight size={18} aria-hidden="true" className="vrow__go" />
      </Link>
    </li>
  );
  return (
    <section className="uv-card pcard pcurricula" aria-labelledby="curricula-title">
      <h2 id="curricula-title" className="pcard__title">
        Curricula
      </h2>
      {rows.length === 0 ? (
        <p className="pcurricula__empty">No curriculum yet. {canStart ? 'Start one: it begins as a draft with the programme’s levels, ready to fill.' : ''}</p>
      ) : null}
      {current ? (
        <Link className="vcurrent" href={`/workspace/curricula/${current.id}`}>
          <span className="vcurrent__mark" aria-hidden="true">
            <Check size={20} />
          </span>
          <span className="vcurrent__main">
            <span className="vcurrent__title">New students get version {current.label}</span>
            <span className="vcurrent__cohort">{appliesFrom(current.cohort)}</span>
          </span>
          <ChevronRight size={20} aria-hidden="true" />
        </Link>
      ) : rows.length > 0 ? (
        <p className="pcurricula__none">None is published for new students yet.</p>
      ) : null}
      {inProgress.length > 0 ? (
        <>
          <h3 className="pcurricula__sub">In progress</h3>
          <ul className="vrows">{inProgress.map(row)}</ul>
        </>
      ) : null}
      {earlier.length > 0 ? (
        <details className="pcurricula__earlier">
          <summary>{earlier.length === 1 ? 'One other version' : `${String(earlier.length)} other versions`}, newest cohort first</summary>
          <ul className="vrows">{earlier.map(row)}</ul>
        </details>
      ) : null}
      {more ? <p className="plist__none">Only the latest 100 versions are listed.</p> : null}
      {canStart ? <NewCurriculum programmeId={programmeId} versions={rows} own={own} /> : null}
    </section>
  );
}
