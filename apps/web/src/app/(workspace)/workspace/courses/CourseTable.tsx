import Link from 'next/link';
import { creditUnits, SEMESTERS, type CourseRow } from './words';

/**
 * The course list: code and title, units, level and usual semester, owner and tags. A retired course is marked. On a
 * phone each row restacks as a block (the programme list's table), never sideways.
 */
export function CourseTable({ rows, filtered, empty }: { rows: readonly CourseRow[]; filtered: boolean; empty?: string }) {
  if (rows.length === 0) {
    return (
      <div className="plist__empty">
        <p className="plist__empty-title">{filtered ? 'No courses match' : 'No courses yet'}</p>
        <p>{filtered ? 'Try another code or fewer filters.' : (empty ?? 'Add one, or import them from a spreadsheet.')}</p>
      </div>
    );
  }
  return (
    <table className="plist__table clist__table">
      <thead>
        <tr>
          <th scope="col">Course</th>
          <th scope="col">Units</th>
          <th scope="col">Level</th>
          <th scope="col">Owned by</th>
          <th scope="col">Tags</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((c) => (
          <tr key={c.id} data-retired={c.status === 'RETIRED' ? '' : undefined}>
            <td className="plist__who">
              <Link className="plist__name" href={`/workspace/courses/${c.id}`}>
                <span className="code-chip">{c.code}</span> {c.title}
              </Link>
              {c.status === 'RETIRED' ? <span className="pstatus pstatus--closed">Retired</span> : null}
            </td>
            <td className="clist__units">{creditUnits(c.creditUnits)}</td>
            <td className="clist__level">
              {c.level ? c.level.name : <span className="plist__none">No level</span>}
              {c.usualSemester ? <span className="plist__award">{SEMESTERS[c.usualSemester] ?? `Semester ${String(c.usualSemester)}`}</span> : null}
            </td>
            <td className="plist__owner">{c.owner.name}</td>
            <td className="clist__tags">
              {c.tags.length === 0 ? (
                <span className="plist__none">None</span>
              ) : (
                <span className="plist__chips">
                  {c.tags.map((t) => (
                    <span key={t.id} className="tag-chip">
                      {t.name}
                    </span>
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
