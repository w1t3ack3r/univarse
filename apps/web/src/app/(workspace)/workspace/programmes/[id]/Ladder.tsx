import { duration, type Programme } from '../words';

/**
 * The ladder (the owner's choice, from "the programme ladder"): one rung per level, the first at the foot, and each
 * entry route arriving at its rung with what's left from there. It's an ordered list read top to bottom by a screen
 * reader (the final level first), with each rung's routes in words; the rail and the arrows are drawn by CSS only.
 * ND → HND links aren't rungs: they're another programme, drawn apart (Progression).
 */
export function Ladder({ p }: { p: Programme }) {
  const rungs = p.levels.map((label, i) => ({ label, n: i + 1, routes: p.entryRoutes.filter((r) => r.entryLevel === i + 1) })).reverse();
  return (
    <div className="ladder">
      <ol className="ladder__rungs" reversed aria-label={`Levels of the programme, ${p.levels.length.toString()} in all`}>
        <li className="ladder__top" aria-hidden="true">
          <span className="ladder__label">Graduation</span>
          {p.graduationUnits ? <span className="ladder__note">{p.graduationUnits} units to graduate</span> : null}
        </li>
        {rungs.map((r) => (
          <li key={r.n} className="ladder__rung" data-entry={r.routes.length > 0 || undefined}>
            <span className="ladder__label">{r.label}</span>
            {r.routes.length > 0 ? (
              <ul className="ladder__routes" aria-label={`Entry at ${r.label}`}>
                {r.routes.map((x) => (
                  <li key={x.entryMode.id} className="ladder__route">
                    <span className="ladder__mode">{x.entryMode.name}</span>
                    <span className="ladder__left">{duration(x.durationSemesters)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
      {p.entryRoutes.length === 0 ? <p className="ladder__empty">No entry routes yet. A programme needs at least one before it can be active.</p> : null}
    </div>
  );
}
