'use client';

import { Button, Close, Notice, Search } from '@univarse/ui';
import { SelectField, TextAreaField, TextField } from '@univarse/ui/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type KeyboardEvent } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { text, today, useAction, words } from '../../task';
import { creditUnits, sessionOn, sessionsAround } from '../../courses/words';
import { currentSession, NO_SESSIONS, sessionsOffered, type InstitutionSessions } from '../../calendar/sessions';

export interface Pick {
  id: string;
  code: string;
  title: string;
  creditUnits: number;
  status: 'ACTIVE' | 'RETIRED';
}
interface ProgrammePick {
  id: string;
  name: string;
  code: string | null;
}

/** Courses whose code or title has `q`, active and retired both: a renumbered course's old code is usually retired. */
async function findCourses(q: string): Promise<Pick[]> {
  const [active, retired] = await Promise.all([
    unwrap(client.GET('/api/v1/courses', { params: { query: { q, limit: '8' } } })),
    unwrap(client.GET('/api/v1/courses', { params: { query: { q, status: 'RETIRED', limit: '4' } } })),
  ]);
  return [...active.data, ...retired.data].map((c) => ({ id: c.id, code: c.code, title: c.title, creditUnits: c.creditUnits, status: c.status }));
}

/** One side's courses: what's chosen, and a search to add more. */
function SidePicker({ id, label, hint, chosen, onChange, taken }: { id: string; label: string; hint: string; chosen: readonly Pick[]; onChange: (p: Pick[]) => void; taken: ReadonlySet<string> }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Pick[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const find = async () => {
    const term = q.trim();
    if (term === '') return;
    setProblem(null);
    try {
      setFound(await findCourses(term));
    } catch {
      setProblem('The courses couldn’t be searched. Try again.');
    }
  };
  const enter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void find();
    }
  };
  const total = chosen.reduce((n, c) => n + c.creditUnits, 0);
  return (
    <fieldset className="eqpick" aria-describedby={`${id}-hint`}>
      <legend className="cfields__legend">{label}</legend>
      <p id={`${id}-hint`} className="cfields__hint">
        {hint}
      </p>
      {chosen.length > 0 ? (
        <ul className="eqpick__chosen">
          {chosen.map((c) => (
            <li key={c.id} className="eqpick__item">
              <span>
                <span className="code-chip">{c.code}</span> {c.title} <span className="plist__none">· {creditUnits(c.creditUnits)}{c.status === 'RETIRED' ? ' · retired' : ''}</span>
              </span>
              <button type="button" className="eqpick__remove" aria-label={`Take ${c.code} off`} onClick={() => onChange(chosen.filter((x) => x.id !== c.id))}>
                <Close size={18} />
              </button>
            </li>
          ))}
          <li className="eqpick__total">{creditUnits(total)} in all</li>
        </ul>
      ) : null}
      <div className="eqpick__find">
        <TextField label="Find a course" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={enter} maxLength={100} autoComplete="off" hint="Its code or title." />
        <Button type="button" variant="quiet" onClick={() => void find()}>
          <Search size={18} />
          Find
        </Button>
      </div>
      {problem ? <p className="eqpick__problem">{problem}</p> : null}
      {found !== null ? (
        found.length === 0 ? (
          <p className="plist__none">No course has that code or title.</p>
        ) : (
          <ul className="eqpick__found" aria-label={`Courses found for ${label.toLowerCase()}`}>
            {found
              .filter((c) => !chosen.some((x) => x.id === c.id))
              .map((c) => (
                <li key={c.id} className="eqpick__item">
                  <span>
                    <span className="code-chip">{c.code}</span> {c.title}
                    {c.status === 'RETIRED' ? <span className="plist__none"> · retired</span> : null}
                  </span>
                  <Button type="button" variant="quiet" disabled={taken.has(c.id)} onClick={() => onChange([...chosen, c])}>
                    {taken.has(c.id) ? 'On the other side' : `Add ${c.code}`}
                  </Button>
                </li>
              ))}
          </ul>
        )
      ) : null}
    </fieldset>
  );
}

/**
 * Q19, Q20: a proposal, for someone else to decide. Each side is one course or several, never several on both. It counts
 * both ways unless "one way" is ticked; it applies from a session, to every programme or only some. One key per attempt.
 */
export function ProposeEquivalence({ start, own = NO_SESSIONS }: { start: Pick | null; own?: InstitutionSessions }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const key = useRef(crypto.randomUUID());
  const [passed, setPassed] = useState<Pick[]>(start ? [start] : []);
  const [countsAs, setCountsAs] = useState<Pick[]>([]);
  const [oneWay, setOneWay] = useState(false);
  const [programmes, setProgrammes] = useState<ProgrammePick[]>([]);
  const [pq, setPq] = useState('');
  const [pFound, setPFound] = useState<ProgrammePick[] | null>(null);
  const [pProblem, setPProblem] = useState<string | null>(null);
  const sessions = sessionsOffered(own, sessionsAround(today()));
  const both = passed.length > 1 && countsAs.length > 1;
  const ready = passed.length > 0 && countsAs.length > 0 && !both;
  const findProgrammes = async () => {
    if (pq.trim() === '') return;
    setPProblem(null);
    try {
      const r = await unwrap(client.GET('/api/v1/programmes', { params: { query: { q: pq.trim(), limit: '10' } } }));
      setPFound(r.data.map((p) => ({ id: p.id, name: `${p.qualification.abbreviation} ${p.name}`, code: p.code })));
    } catch {
      setPProblem('The programmes couldn’t be searched. Try again.');
    }
  };
  const go = (f: FormData) => {
    const body = {
      passed: passed.map((c) => c.id),
      countsAs: countsAs.map((c) => c.id),
      oneWay,
      appliesFrom: text(f, 'appliesFrom'),
      ...(programmes.length > 0 ? { programmeIds: programmes.map((p) => p.id) } : {}),
      reason: text(f, 'reason'),
    };
    void run(() => unwrap(client.POST('/api/v1/equivalences', { headers: { 'idempotency-key': key.current }, body }))).then((r) => {
      if (r) router.push(`/workspace/equivalences/${r.id}`);
      else key.current = crypto.randomUUID();
    });
  };
  return (
    <form
      method="post"
      className="uv-card pcard eqpropose"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        go(new FormData(e.currentTarget));
      }}
    >
      {error ? <Notice requestId={error.requestId}>{words(error)}</Notice> : null}
      <div className="eqpropose__sides">
        <SidePicker
          id="passed"
          label={oneWay ? 'Passing' : 'One side'}
          hint={oneWay ? 'The course a student passed: an old code, or another programme’s.' : 'One or more courses.'}
          chosen={passed}
          onChange={setPassed}
          taken={new Set(countsAs.map((c) => c.id))}
        />
        <SidePicker
          id="counts"
          label={oneWay ? 'Counts for' : 'The other side'}
          hint="One or more courses. Several on both sides isn’t one equivalence: split it."
          chosen={countsAs}
          onChange={setCountsAs}
          taken={new Set(passed.map((c) => c.id))}
        />
      </div>
      {both ? (
        <Notice>Several courses on both sides can’t be one equivalence. Keep one course on one side, and propose the rest separately.</Notice>
      ) : null}

      <label className="pactions__check">
        <input type="checkbox" checked={oneWay} onChange={(e) => setOneWay(e.target.checked)} />
        One way only: passing the first side counts for the second, not the other way round
      </label>

      <div className="task__grid">
        <SelectField label="Applies from" name="appliesFrom" defaultValue={currentSession(own, sessionOn(today()))} required hint="The first session it applies in.">
          {sessions.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </SelectField>
      </div>

      <fieldset className="eqpick">
        <legend className="cfields__legend">For which programmes</legend>
        <p className="cfields__hint">Every programme, unless you limit it to some.</p>
        {programmes.length > 0 ? (
          <ul className="eqpick__chosen">
            {programmes.map((p) => (
              <li key={p.id} className="eqpick__item">
                <span>
                  {p.name}
                  {p.code ? <span className="code-chip">{p.code}</span> : null}
                </span>
                <button type="button" className="eqpick__remove" aria-label={`Take ${p.name} off`} onClick={() => setProgrammes(programmes.filter((x) => x.id !== p.id))}>
                  <Close size={18} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="eqpick__find">
          <TextField
            label="Find a programme"
            value={pq}
            onChange={(e) => setPq(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void findProgrammes();
              }
            }}
            maxLength={100}
            autoComplete="off"
          />
          <Button type="button" variant="quiet" onClick={() => void findProgrammes()}>
            <Search size={18} />
            Find
          </Button>
        </div>
        {pProblem ? <p className="eqpick__problem">{pProblem}</p> : null}
        {pFound !== null && pFound.length === 0 ? <p className="plist__none">No programme has that name or code.</p> : null}
        {pFound !== null && pFound.length > 0 ? (
          <ul className="eqpick__found" aria-label="Programmes found">
            {pFound
              .filter((p) => !programmes.some((x) => x.id === p.id))
              .map((p) => (
                <li key={p.id} className="eqpick__item">
                  <span>{p.name}</span>
                  <Button type="button" variant="quiet" onClick={() => setProgrammes([...programmes, p])}>
                    Limit it to this
                  </Button>
                </li>
              ))}
          </ul>
        ) : null}
      </fieldset>

      <TextAreaField label="Reason" name="reason" rows={2} maxLength={500} required hint="Why they stand for the same learning: the person who decides reads it." />

      <div className="task__actions">
        <Button type="submit" pending={pending} disabled={!ready}>
          Propose it
        </Button>
        <Link className="plist__clear" href="/workspace/equivalences">
          Cancel
        </Link>
      </div>
    </form>
  );
}
