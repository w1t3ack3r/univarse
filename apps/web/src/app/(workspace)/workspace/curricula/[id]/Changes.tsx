import { ArrowRight } from '@univarse/ui';
import { boundsWords, conditionWords, levelName, periodName, placementWords, type Changes, type Version } from '../words';

/**
 * Spec 0048 Q7: what changed from the version this one was made from — courses added, removed or moved, electives'
 * bounds, prerequisites, requirements. Reviewers read it to see what they're deciding on.
 */
export function ChangesSection({ changes: c, v }: { changes: Changes; v: Version }) {
  const from = c.from;
  const codes = new Map<string, string>();
  for (const r of c.rulesChanged) codes.set(r.course.id, r.course.code);
  for (const e of [...c.added, ...c.removed, ...v.entries]) codes.set(e.course.id, e.course.code);
  for (const r of v.rules) for (const x of r.courses) codes.set(x.id, x.code);
  const code = (id: string) => codes.get(id) ?? 'a course';
  const groupWhere = (g: { level: number; period: Version['groups'][number]['period'] }) => `${levelName(g.level, v.levels)}, ${periodName(g.period, v.periodTypes)}`;
  const count = c.added.length + c.removed.length + c.moved.length + c.groupsAdded.length + c.groupsRemoved.length + c.groupsChanged.length + c.rulesChanged.length + (c.requirementsChanged ? 1 : 0);

  return (
    <section className="uv-card pcard vchanges" aria-labelledby="changes-title">
      <h2 id="changes-title" className="pcard__title">
        What changed{from ? ` since version ${from.label}` : ''}
      </h2>
      {from === null ? (
        <p className="plist__none">The version it was made from has been deleted, so there's nothing to compare with.</p>
      ) : c.none ? (
        <p className="vchanges__none">Nothing yet: it holds exactly what version {from.label} does.</p>
      ) : (
        <>
          <p className="vchanges__sum">{count === 1 ? 'One change.' : `${String(count)} changes, grouped by what they are.`}</p>
          {c.added.length > 0 ? (
            <ChangeList title="Added" tone="added">
              {c.added.map((e) => (
                <li key={e.course.id} className="vchange">
                  <span className="code-chip">{e.course.code}</span>
                  <span className="vchange__main">
                    {e.course.title}
                    <span className="vchange__where">{placementWords(e, v)}</span>
                  </span>
                </li>
              ))}
            </ChangeList>
          ) : null}
          {c.removed.length > 0 ? (
            <ChangeList title="Removed" tone="removed">
              {c.removed.map((e) => (
                <li key={e.course.id} className="vchange">
                  <span className="code-chip">{e.course.code}</span>
                  <span className="vchange__main">
                    {e.course.title}
                    <span className="vchange__where">Was {placementWords(e, v)}</span>
                  </span>
                </li>
              ))}
            </ChangeList>
          ) : null}
          {c.moved.length > 0 ? (
            <ChangeList title="Moved or changed" tone="moved">
              {c.moved.map((m) => (
                <li key={m.course.id} className="vchange">
                  <span className="code-chip">{m.course.code}</span>
                  <span className="vchange__main">
                    {m.course.title}
                    <span className="vchange__where vchange__where--move">
                      {placementWords(m.before, v)}
                      <ArrowRight size={14} aria-label="to" />
                      {placementWords(m.after, v)}
                    </span>
                  </span>
                </li>
              ))}
            </ChangeList>
          ) : null}
          {c.groupsAdded.length + c.groupsRemoved.length + c.groupsChanged.length > 0 ? (
            <ChangeList title="Electives" tone="moved">
              {c.groupsAdded.map((g) => (
                <li key={`a${g.key}`} className="vchange">
                  <span className="vchange__main">
                    New choice in {groupWhere(g)}
                    <span className="vchange__where">{boundsWords(g)}</span>
                  </span>
                </li>
              ))}
              {c.groupsRemoved.map((g) => (
                <li key={`r${g.key}`} className="vchange">
                  <span className="vchange__main">
                    No more choice in {groupWhere(g)}
                    <span className="vchange__where">Was: {boundsWords(g).toLowerCase()}</span>
                  </span>
                </li>
              ))}
              {c.groupsChanged.map((g) => (
                <li key={`c${g.after.key}`} className="vchange">
                  <span className="vchange__main">
                    {groupWhere(g.after)}
                    <span className="vchange__where vchange__where--move">
                      {boundsWords(g.before)}
                      <ArrowRight size={14} aria-label="to" />
                      {boundsWords(g.after).toLowerCase()}
                    </span>
                  </span>
                </li>
              ))}
            </ChangeList>
          ) : null}
          {c.rulesChanged.length > 0 ? (
            <ChangeList title="Prerequisites" tone="moved">
              {c.rulesChanged.map((r) => (
                <li key={`${r.course.id}${r.kind}`} className="vchange">
                  <span className="code-chip">{r.course.code}</span>
                  <span className="vchange__main">
                    {r.kind === 'PREREQUISITE' ? 'Needs' : 'Taken with'}
                    <span className="vchange__where vchange__where--move">
                      {r.before ? conditionWords(r.before, code, v.levels) : 'nothing'}
                      <ArrowRight size={14} aria-label="to" />
                      {r.after ? conditionWords(r.after, code, v.levels) : 'nothing'}
                    </span>
                  </span>
                </li>
              ))}
            </ChangeList>
          ) : null}
          {c.requirementsChanged ? <p className="vchanges__req">The requirements (SIWES, teaching practice, projects, practicals) changed too.</p> : null}
        </>
      )}
    </section>
  );
}

function ChangeList({ title, tone, children }: { title: string; tone: 'added' | 'removed' | 'moved'; children: React.ReactNode }) {
  return (
    <div className={`vchanges__group vchanges__group--${tone}`}>
      <h3 className="vchanges__title">{title}</h3>
      <ul className="vchanges__list">{children}</ul>
    </div>
  );
}
