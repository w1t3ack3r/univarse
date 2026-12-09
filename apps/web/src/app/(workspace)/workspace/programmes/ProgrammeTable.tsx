import Link from 'next/link';
import { StandingChip } from './Standing';
import { duration, STATUSES, STUDY_MODES, type ProgrammeRow } from './words';

/**
 * The programme list: the name over its qualification, the code, the owner, the mode and duration, the status and the
 * accreditation (only where the person may see it, Q24). On a phone each row restacks as a block, never sideways.
 */
export function ProgrammeTable({ rows, filtered }: { rows: readonly ProgrammeRow[]; filtered: boolean }) {
  if (rows.length === 0) {
    return (
      <div className="plist__empty">
        <p className="plist__empty-title">{filtered ? 'No programmes match' : 'No programmes yet'}</p>
        <p>{filtered ? 'Try another name or fewer filters.' : 'Add one, or import them from a spreadsheet.'}</p>
      </div>
    );
  }
  return (
    <table className="plist__table">
      <thead>
        <tr>
          <th scope="col">Programme</th>
          <th scope="col">Code</th>
          <th scope="col">Owned by</th>
          <th scope="col">Mode</th>
          <th scope="col">Status</th>
          <th scope="col">Accreditation</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.id}>
            <td className="plist__who">
              <Link className="plist__name" href={`/workspace/programmes/${p.id}`}>
                {p.name}
              </Link>
              <span className="plist__award">
                {p.qualification.abbreviation} · {p.qualification.name}
              </span>
            </td>
            <td className="plist__code">{p.code ? <span className="code-chip">{p.code}</span> : <span className="plist__none">No code yet</span>}</td>
            <td className="plist__owner">{p.owner.name}</td>
            <td className="plist__mode">
              {STUDY_MODES[p.studyMode]}, {duration(p.normalSemesters)}
            </td>
            <td className="plist__status">
              <span className={`pstatus pstatus--${p.status.toLowerCase()}`}>{STATUSES[p.status]}</span>
            </td>
            <td className="plist__acc">
              {p.accreditation === null ? (
                <span className="plist__none">Not shown to you</span>
              ) : (
                <span className="plist__chips">
                  {p.accreditation.map((s) => (
                    <StandingChip key={s.regulator} s={s} />
                  ))}
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
