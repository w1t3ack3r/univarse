'use client';

import { Pencil } from '@univarse/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { boundsWords, conditionWords, levelName, periodKey, periodName, periodsOf, REQUIREMENTS, samePeriod, type Entry, type Period, type Version } from '../words';
import { PeriodEditor } from './PeriodEditor';

const unitsOf = (entries: readonly Entry[]) => entries.reduce((s, e) => s + e.course.units, 0);

/**
 * Spec 0048 Q25: the levels as a column of cards, each with its periods side by side (stacked on a phone). A draft is
 * edited one period at a time: its Edit button turns that period into the editor, and the rest stay as they are.
 */
export function Contents({ v, span }: { v: Version; span: number | null }) {
  const [editing, setEditing] = useState<string | null>(null);
  // The period last edited: once the editor closes (and the saved page is drawn), focus returns to its Edit button.
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (editing !== null || last.current === null) return;
    document.querySelector<HTMLButtonElement>(`[data-edit="${last.current}"]`)?.focus();
  }, [editing, v.version]);
  const codeOf = new Map<string, string>();
  for (const r of v.rules) for (const c of r.courses) codeOf.set(c.id, c.code);
  for (const e of v.entries) codeOf.set(e.course.id, e.course.code);
  const code = (id: string) => codeOf.get(id) ?? 'a course';
  const needs = (courseId: string) => v.rules.filter((r) => r.courseId === courseId);
  // Set when the editor's save met a 412: the editor is redrawn from the refreshed version (its key) and says why.
  const [stale, setStale] = useState(false);
  const onStale = useCallback(() => setStale(true), []);
  const close = () => {
    setEditing(null);
    setStale(false);
  };

  return (
    <div className="levels">
      {v.levels
        .filter((l) => span === null || l.position <= span || [...v.entries, ...v.groups, ...v.requirements].some((x) => x.level === l.position))
        .map((l) => {
        const here = v.entries.filter((e) => e.level === l.position);
        const fixed = here.filter((e) => e.kind !== 'ELECTIVE');
        const requirements = v.requirements.filter((r) => r.level === l.position);
        return (
          <section key={l.position} className="uv-card level" aria-labelledby={`level-${String(l.position)}`}>
            <header className="level__head">
              <h2 id={`level-${String(l.position)}`} className="level__name">
                {l.label}
              </h2>
              <p className="level__sum">
                {here.length === 0
                  ? 'No courses yet'
                  : `${String(here.length)} ${here.length === 1 ? 'course' : 'courses'} · ${String(unitsOf(fixed))} units before electives`}
              </p>
            </header>
            <div className="level__periods">
              {periodsOf(l.position, v).map((p) => {
                const key = `${String(l.position)}|${periodKey(p)}`;
                if (editing === key) {
                  return <PeriodEditor key={`${key}-v${String(v.version)}`} v={v} level={l.position} period={p} onClose={close} stale={stale} onStale={onStale} />;
                }
                return (
                  <PeriodView
                    key={key}
                    v={v}
                    level={l.position}
                    period={p}
                    code={code}
                    needs={needs}
                    editKey={key}
                    onEdit={
                      v.can.edit && editing === null
                        ? () => {
                            last.current = key;
                            setEditing(key);
                          }
                        : null
                    }
                  />
                );
              })}
            </div>
            {requirements.length > 0 ? (
              <ul className="level__reqs" aria-label={`Requirements of ${l.label}`}>
                {requirements.map((r, i) => (
                  <li key={`${r.kind}-${String(i)}`} className="req">
                    <span className="req__kind">{REQUIREMENTS[r.kind]}</span>
                    <span className="req__facts">
                      {periodName(r.period, v.periodTypes)}
                      {r.duration ? ` · ${String(r.duration.amount)} ${r.duration.per === 'WEEKS' ? 'weeks' : 'months'}` : ''}
                      {r.courseId ? ` · as ${code(r.courseId)}` : ''}
                    </span>
                    {r.conditions ? <span className="req__conditions">{r.conditions}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function PeriodView({
  v,
  level,
  period,
  code,
  needs,
  editKey,
  onEdit,
}: {
  v: Version;
  level: number;
  period: Period;
  code: (id: string) => string;
  needs: (courseId: string) => Version['rules'];
  editKey: string;
  onEdit: (() => void) | null;
}) {
  const name = periodName(period, v.periodTypes);
  const here = v.entries.filter((e) => e.level === level && samePeriod(e.period, period));
  const fixed = here.filter((e) => e.kind !== 'ELECTIVE');
  const groups = v.groups.filter((g) => g.level === level && samePeriod(g.period, period));
  const row = (e: Entry) => {
    const rules = needs(e.course.id);
    return (
      <li key={e.course.id} className="entry" data-retired={e.course.status === 'RETIRED' || undefined}>
        <span className="code-chip entry__code">{e.course.code}</span>
        <span className="entry__main">
          <span className="entry__title">{e.course.title}</span>
          {rules.map((r) => (
            <span key={r.kind} className="entry__needs">
              {r.kind === 'PREREQUISITE' ? 'Needs ' : 'Taken with '}
              {conditionWords(r.condition, code, v.levels)}
            </span>
          ))}
          {e.kind === 'REQUIRED' || e.course.status === 'RETIRED' ? (
            <span className="entry__tags">
              {e.kind === 'REQUIRED' ? <span className="entry__tag">Required</span> : null}
              {e.course.status === 'RETIRED' ? <span className="entry__tag entry__tag--warn">Retired</span> : null}
            </span>
          ) : null}
        </span>
        <span className="entry__units">
          {e.course.units}
          <span className="uv-visually-hidden"> units</span>
        </span>
      </li>
    );
  };
  return (
    <section className="period" aria-label={`${levelName(level, v.levels)}, ${name}`}>
      <div className="period__head">
        <h3 className="period__name">{name}</h3>
        {onEdit ? (
          <button type="button" className="period__edit" data-edit={editKey} onClick={onEdit} aria-label={`Edit ${levelName(level, v.levels)}, ${name}`}>
            <Pencil size={16} aria-hidden="true" />
            Edit
          </button>
        ) : null}
      </div>
      {here.length === 0 ? (
        <p className="period__empty">No courses yet.</p>
      ) : (
        <>
          {fixed.length > 0 ? <ul className="entries">{fixed.map(row)}</ul> : null}
          {groups.map((g) => {
            const members = here.filter((e) => e.kind === 'ELECTIVE' && e.group === g.key);
            return (
              <div key={g.key} className="electives">
                <p className="electives__head">
                  <span className="electives__name">Electives</span>
                  <span className="electives__bounds">{boundsWords(g)}</span>
                </p>
                <ul className="entries">{members.map(row)}</ul>
              </div>
            );
          })}
          <p className="period__total">
            {String(fixed.reduce((s, e) => s + e.course.units, 0))} units
            {groups.length > 0 ? ' plus electives' : ''}
          </p>
        </>
      )}
    </section>
  );
}
