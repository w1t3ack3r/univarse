'use client';

import { messageFor } from '@univarse/contracts';
import { Button, Close, Notice, Plus, Search } from '@univarse/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { useAction, words } from '../../task';
import {
  bodyOf,
  conditionWords,
  KINDS,
  levelName,
  needsCondition,
  periodKey,
  periodName,
  samePeriod,
  simpleNeeds,
  type Kind,
  type Period,
  type Version,
} from '../words';

type Facts = { id: string; code: string; title: string; units: number };
type Row = { course: Facts; kind: Kind; group: string | null };
type GroupDraft = { key: string; name: string; minCourses: string; maxCourses: string; minUnits: string; maxUnits: string; optionIds: string[] };
type Found = { id: string; code: string; title: string; creditUnits: number };

const num = (s: string): number | null => (s.trim() === '' ? null : Number(s));
const field = (n: number | null) => (n === null ? '' : String(n));

/**
 * Spec 0048 Q25: one period of a draft, edited. The courses (what each is, prerequisites among the version's own courses),
 * courses added from the catalogue by code or title, and the bounds of its electives. Saving writes the whole version
 * back (A1: contents are written whole) with the version it was read at; the API checks everything again.
 */
export function PeriodEditor({ v, level, period, onClose, stale, onStale }: { v: Version; level: number; period: Period; onClose: () => void; stale: boolean; onStale: () => void }) {
  const router = useRouter();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const { pending: sending, error, run, setError } = useAction();
  // The form closes when the refreshed page is drawn, not before: until then the page would show the old version, and an
  // action sent from it would carry that version's If-Match.
  const [refreshing, startTransition] = useTransition();
  const pending = sending || refreshing;
  // A 412: someone changed the version first. Contents redraws this editor from the refreshed version (its key is the
  // version), so what's shown is the latest, and says why; the edits made here are not kept over someone else's.
  useEffect(() => {
    if (error?.code === 'precondition.failed') {
      startTransition(() => {
        onStale();
        router.refresh();
      });
    }
  }, [error, router, onStale]);
  const name = `${levelName(level, v.levels)}, ${periodName(period, v.periodTypes)}`;
  const inHere = (x: { level: number; period: Period }) => x.level === level && samePeriod(x.period, period);

  const [rows, setRows] = useState<Row[]>(() =>
    v.entries.filter(inHere).map((e) => ({ course: { id: e.course.id, code: e.course.code, title: e.course.title, units: e.course.units }, kind: e.kind, group: e.group })),
  );
  const [groups, setGroups] = useState<GroupDraft[]>(() =>
    v.groups.filter(inHere).map((g) => ({
      key: g.key,
      name: g.name,
      minCourses: field(g.minCourses),
      maxCourses: field(g.maxCourses),
      minUnits: field(g.minUnits),
      maxUnits: field(g.maxUnits),
      optionIds: [...g.optionIds],
    })),
  );
  // Prerequisites the editor can change: passed, every one of the chosen courses. A rule that says more is kept as it is.
  const [needs, setNeeds] = useState<Record<string, string[]>>(() => {
    const out: Record<string, string[]> = {};
    for (const r of v.rules) if (r.kind === 'PREREQUISITE') {
      const simple = simpleNeeds(r.condition);
      if (simple) out[r.courseId] = simple;
    }
    return out;
  });
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => heading.current?.focus(), []);

  const others = v.entries.filter((e) => !inHere(e)).map((e) => ({ id: e.course.id, code: e.course.code, level: e.level }));
  const inVersion = new Set([...others.map((o) => o.id), ...rows.map((r) => r.course.id)]);
  const complex = (courseId: string) => v.rules.find((r) => r.courseId === courseId && r.kind === 'PREREQUISITE' && simpleNeeds(r.condition) === null);
  const codeOf = new Map<string, string>([...v.rules.flatMap((r) => r.courses.map((c) => [c.id, c.code] as const)), ...v.entries.map((e) => [e.course.id, e.course.code] as const), ...rows.map((r) => [r.course.id, r.course.code] as const)]);
  const defaultGroupKey = `L${String(level)}-${periodKey(period)}`;

  const ensureGroup = (current: GroupDraft[]): GroupDraft[] =>
    current.length > 0 ? current : [{ key: defaultGroupKey, name: `${name} electives`.slice(0, 80), minCourses: '', maxCourses: '', minUnits: '', maxUnits: '', optionIds: [] }];
  const setKind = (courseId: string, kind: Kind) => {
    const g = kind === 'ELECTIVE' ? ensureGroup(groups) : groups;
    if (g !== groups) setGroups(g);
    setRows((rs) => rs.map((r) => (r.course.id === courseId ? { ...r, kind, group: kind === 'ELECTIVE' ? (r.group ?? g[0]?.key ?? defaultGroupKey) : null } : r)));
  };
  const remove = (courseId: string) => {
    setRows((rs) => rs.filter((r) => r.course.id !== courseId));
    setNeeds((n) => Object.fromEntries(Object.entries(n).filter(([k]) => k !== courseId)));
  };
  const add = (c: Found) => setRows((rs) => [...rs, { course: { id: c.id, code: c.code, title: c.title, units: c.creditUnits }, kind: 'COMPULSORY', group: null }]);

  const save = () => {
    setProblem(null);
    const electives = rows.filter((r) => r.kind === 'ELECTIVE');
    const used = groups.filter((g) => electives.some((r) => r.group === g.key));
    for (const g of used) {
      const b = [g.minCourses, g.maxCourses, g.minUnits, g.maxUnits].map(num);
      if (b.every((x) => x === null)) { setProblem('Give the electives at least one bound: how many courses or units a student chooses.'); return; }
      if (b.some((x) => x !== null && (!Number.isInteger(x) || x < 0))) { setProblem('A bound is a whole number, 0 or more.'); return; }
      const [minC = null, maxC = null, minU = null, maxU = null] = b;
      if ((minC !== null && maxC !== null && minC > maxC) || (minU !== null && maxU !== null && minU > maxU)) { setProblem('A smallest number can’t be more than the largest.'); return; }
    }
    const body = bodyOf(v);
    body.entries = [
      ...body.entries.filter((e) => !inHere(e)),
      ...rows.map((r) => ({ courseId: r.course.id, level, period, kind: r.kind, group: r.kind === 'ELECTIVE' ? r.group : null, optionIds: v.entries.find((e) => e.course.id === r.course.id)?.optionIds ?? [] })),
    ];
    body.groups = [
      ...body.groups.filter((g) => !inHere(g)),
      ...used.map((g) => ({ key: g.key, name: g.name, level, period, minCourses: num(g.minCourses), maxCourses: num(g.maxCourses), minUnits: num(g.minUnits), maxUnits: num(g.maxUnits), optionIds: g.optionIds })),
    ];
    const kept = new Set(body.entries.map((e) => e.courseId));
    body.rules = body.rules.filter((r) => kept.has(r.courseId)).filter((r) => !(r.kind === 'PREREQUISITE' && rows.some((x) => x.course.id === r.courseId) && !complex(r.courseId)));
    for (const r of rows) {
      if (complex(r.course.id)) continue;
      const condition = needsCondition((needs[r.course.id] ?? []).filter((x) => x !== r.course.id));
      if (condition) body.rules.push({ courseId: r.course.id, kind: 'PREREQUISITE', condition });
    }
    void run(async () => {
      await unwrap(client.PUT('/api/v1/curricula/{id}/contents', { params: { path: { id: v.id }, header: { 'If-Match': `"v${String(v.version)}"` } }, body }));
      startTransition(() => {
        onClose();
        router.refresh();
      });
    });
  };

  return (
    <section className="period period--editing" aria-labelledby={`${id}-title`}>
      <div className="period__head">
        <h3 id={`${id}-title`} className="period__name" ref={heading} tabIndex={-1}>
          Editing {periodName(period, v.periodTypes)}
        </h3>
      </div>
      {error ? <Notice requestId={error.requestId}>{words(error)}</Notice> : null}
      {stale && !error ? <Notice>{messageFor('precondition.failed')}</Notice> : null}
      {problem ? (
        <Notice>{problem}</Notice>
      ) : null}

      {rows.length === 0 ? <p className="period__empty">No courses yet. Find one below to add it.</p> : null}
      <ul className="erows" aria-label={`Courses in ${name}`}>
        {rows.map((r) => {
          const rule = complex(r.course.id);
          const chosen = needs[r.course.id] ?? [];
          const candidates = [...others, ...rows.map((x) => ({ id: x.course.id, code: x.course.code, level }))].filter((o) => o.id !== r.course.id && o.level <= level);
          return (
            <li key={r.course.id} className="erow">
              <div className="erow__line">
                <span className="code-chip">{r.course.code}</span>
                <span className="erow__title">
                  {r.course.title}
                  <span className="erow__units">{r.course.units} units</span>
                </span>
                <button type="button" className="erow__remove" onClick={() => remove(r.course.id)} aria-label={`Remove ${r.course.code}`}>
                  <Close size={18} aria-hidden="true" />
                </button>
              </div>
              <div className="erow__controls">
                <label className="erow__field">
                  <span className="erow__label">It’s</span>
                  <select className="erow__select" value={r.kind} onChange={(ev) => setKind(r.course.id, ev.currentTarget.value as Kind)}>
                    {(Object.keys(KINDS) as Kind[]).map((k) => (
                      <option key={k} value={k}>
                        {KINDS[k]}
                      </option>
                    ))}
                  </select>
                </label>
                {r.kind === 'ELECTIVE' && groups.length > 1 ? (
                  <label className="erow__field">
                    <span className="erow__label">Group</span>
                    <select className="erow__select" value={r.group ?? ''} onChange={(ev) => {
                        const group = ev.currentTarget.value; // read now: the updater may run after the event is gone
                        setRows((rs) => rs.map((x) => (x.course.id === r.course.id ? { ...x, group } : x)));
                      }}>
                      {groups.map((g) => (
                        <option key={g.key} value={g.key}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {rule ? (
                  <p className="erow__kept">Needs {conditionWords(rule.condition, (x) => codeOf.get(x) ?? 'a course', v.levels)} (kept as it is)</p>
                ) : (
                  <details className="erow__needs">
                    <summary>{chosen.length === 0 ? 'No prerequisites' : `Needs ${chosen.map((x) => codeOf.get(x) ?? 'a course').join(' and ')}`}</summary>
                    {candidates.length === 0 ? (
                      <p className="erow__hint">No course comes before it in this curriculum.</p>
                    ) : (
                      <fieldset className="erow__choices">
                        <legend className="erow__hint">Passed before it, every one of:</legend>
                        {candidates.map((o) => (
                          <label key={o.id} className="erow__choice">
                            <input
                              type="checkbox"
                              checked={chosen.includes(o.id)}
                              onChange={(ev) => {
                                const on = ev.currentTarget.checked;
                                setNeeds((n) => ({ ...n, [r.course.id]: on ? [...(n[r.course.id] ?? []), o.id] : (n[r.course.id] ?? []).filter((x) => x !== o.id) }));
                              }}
                            />
                            {o.code}
                          </label>
                        ))}
                      </fieldset>
                    )}
                  </details>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {groups
        .filter((g) => rows.some((r) => r.kind === 'ELECTIVE' && r.group === g.key))
        .map((g) => (
          <fieldset key={g.key} className="ebounds">
            <legend className="ebounds__title">{groups.length > 1 ? g.name : 'Electives here'}: how many a student chooses</legend>
            <p className="erow__hint">Give at least one. Leave the others empty.</p>
            <div className="ebounds__grid">
              {(
                [
                  ['minCourses', 'At least', 'courses'],
                  ['maxCourses', 'At most', 'courses'],
                  ['minUnits', 'At least', 'units'],
                  ['maxUnits', 'At most', 'units'],
                ] as const
              ).map(([k, a, b]) => (
                <label key={k} className="ebounds__field">
                  <span className="erow__label">
                    {a} <span className="ebounds__unit">({b})</span>
                  </span>
                  <input
                    className="erow__number"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={b === 'units' ? 600 : 60}
                    value={g[k]}
                    onChange={(ev) => {
                      const value = ev.currentTarget.value;
                      setGroups((gs) => gs.map((x) => (x.key === g.key ? { ...x, [k]: value } : x)));
                    }}
                  />
                </label>
              ))}
            </div>
          </fieldset>
        ))}

      <CourseFinder exclude={inVersion} onAdd={add} />

      <div className="task__actions">
        <Button type="button" pending={pending} onClick={save}>
          Save {periodName(period, v.periodTypes).toLowerCase()}
        </Button>
        <Button
          type="button"
          variant="quiet"
          onClick={() => {
            setError(null);
            onClose();
          }}
        >
          Cancel
        </Button>
      </div>
    </section>
  );
}

/** Courses from the catalogue, found by code or title; the ones already in the version aren't offered. */
function CourseFinder({ exclude, onAdd }: { exclude: ReadonlySet<string>; onAdd: (c: Found) => void }) {
  const id = useId();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setFound(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      void client.GET('/api/v1/courses', { params: { query: { q: term, limit: '8' } } }).then((res) => {
        if (!live) return;
        setFailed(!res.data);
        setFound(res.data ? res.data.data.map((c) => ({ id: c.id, code: c.code, title: c.title, creditUnits: c.creditUnits })) : null);
      });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  const offered = (found ?? []).filter((c) => !exclude.has(c.id));
  return (
    <div className="finder">
      <label className="finder__label" htmlFor={`${id}-q`}>
        Add a course
      </label>
      <div className="finder__box">
        <Search size={18} aria-hidden="true" className="finder__icon" />
        <input id={`${id}-q`} className="finder__input" type="search" value={q} onChange={(ev) => setQ(ev.currentTarget.value)} placeholder="Code or title" aria-describedby={`${id}-status`} autoComplete="off" />
      </div>
      <p id={`${id}-status`} className="erow__hint" role="status">
        {failed ? 'The catalogue couldn’t be searched. Try again.' : found === null ? 'Type at least two letters or digits.' : offered.length === 0 ? 'No course in the catalogue matches that, or it’s already in this curriculum.' : `${String(offered.length)} found`}
      </p>
      {offered.length > 0 ? (
        <ul className="finder__results">
          {offered.map((c) => (
            <li key={c.id} className="finder__result">
              <span className="code-chip">{c.code}</span>
              <span className="finder__title">
                {c.title}
                <span className="erow__units">{c.creditUnits} units</span>
              </span>
              <button
                type="button"
                className="finder__add"
                onClick={() => {
                  onAdd(c);
                  setQ('');
                }}
                aria-label={`Add ${c.code}`}
              >
                <Plus size={18} aria-hidden="true" />
                Add
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

