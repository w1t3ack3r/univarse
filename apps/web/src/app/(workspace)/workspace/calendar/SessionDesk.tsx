'use client';

import { Button, Notice, Plus } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { Frame, text, useAction } from '../task';
import { days, PERIOD_WORDS, type CalendarTypes, type PeriodView, type SessionView } from './words';

type Task =
  | 'days'
  | 'schedule'
  | 'activate'
  | 'archive'
  | 'delete'
  | 'period'
  | 'window'
  | { editPeriod: PeriodView }
  | { deletePeriod: PeriodView }
  | { startPeriod: PeriodView }
  | null;

const newKey = () => crypto.randomUUID();

/**
 * Spec 0049 Q3–Q9: what the Registry does to a session from its page, one task at a time (its submit the page's lime):
 * its days, its lifecycle (schedule, activate with step-up, archive, a draft deleted), its periods (added, changed,
 * deleted before they start, the next semester started with step-up) and new windows. The API decides every rule and
 * answers in words (calendar.* codes); a 428 asks for step-up and retries.
 */
export function SessionDesk({ session: s, types, part }: { session: SessionView; types: CalendarTypes; part: 'head' | 'periods' }) {
  const router = useRouter();
  const [task, setTask] = useState<Task>(null);
  const [done, setDone] = useState<string | null>(null);
  const [periodType, setPeriodType] = useState('semester');
  const [windowType, setWindowType] = useState('');
  const key = useRef(newKey());
  const { pending, error, run, setError } = useAction();
  const manage = s.canManage;
  const ended = s.status === 'COMPLETED' || s.status === 'ARCHIVED';
  const ifMatch = (v: number) => ({ 'If-Match': `"v${String(v)}"` });
  const open = (t: Task) => {
    setError(null);
    setDone(null);
    key.current = newKey();
    setTask(t);
  };
  const finish = (m: string, to?: string) => {
    setTask(null);
    setDone(m);
    if (to) router.push(to);
    router.refresh();
  };
  const activeTypes = types.periodTypes.filter((t) => t.status === 'ACTIVE');
  const activeWindowTypes = types.windowTypes.filter((t) => t.status === 'ACTIVE');
  const semesters = s.periods.filter((p) => !p.special);
  const nextNumber = Math.min(3, (semesters.reduce((m, p) => Math.max(m, p.number ?? 0), 0) || 0) + 1);
  const chosenWindowType = activeWindowTypes.find((t) => t.key === windowType);
  const periodChoices = s.periods.filter((p) => (chosenWindowType?.needsPeriod ? p.typeKey === chosenWindowType.needsPeriod : true));
  const activeSemester = s.periods.find((p) => !p.special && p.status === 'ACTIVE');
  const nextSemester = activeSemester ? [...semesters].filter((p) => (p.number ?? 0) > (activeSemester.number ?? 0)).sort((a, b) => (a.number ?? 0) - (b.number ?? 0))[0] : undefined;

  const form = (t: NonNullable<Task>) => {
    if (t === 'days')
      return (
        <Frame
          title={s.status === 'DRAFT' ? 'Change its name or days' : 'Change its days'}
          lede={s.status === 'DRAFT' ? undefined : 'Its name is fixed now it’s scheduled. Its periods and windows must still fall inside the new days.'}
          error={error}
          submit="Save"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const body = { ...(s.status === 'DRAFT' && text(f, 'name') !== s.name ? { name: text(f, 'name') } : {}), startDay: text(f, 'startDay'), endDay: text(f, 'endDay') };
            void run(() => unwrap(client.PATCH('/api/v1/calendar/sessions/{id}', { params: { path: { id: s.id }, header: ifMatch(s.version) }, body }))).then((r) => {
              if (r) finish('The session was saved.');
            });
          }}
        >
          <div className="task__grid">
            {s.status === 'DRAFT' ? <TextField label="Name" name="name" defaultValue={s.name} required hint="Two years in a row: 2026/2027." /> : null}
            <TextField label="Starts on" name="startDay" type="date" defaultValue={s.startDay} required />
            <TextField label="Ends on" name="endDay" type="date" defaultValue={s.endDay} required />
          </div>
        </Frame>
      );
    if (t === 'schedule' || t === 'archive' || t === 'activate' || t === 'delete') {
      const words = {
        schedule: { title: `Schedule ${s.name}`, lede: 'Everyone can see it once it’s scheduled, and its name is fixed.', submit: 'Schedule it', done: `${s.name} is scheduled.` },
        activate: { title: `Make ${s.name} the active session`, lede: 'It starts with its first semester. The session active now is completed, with its running semester. You’ll be asked to confirm it’s you.', submit: 'Make it active', done: `${s.name} is the active session.` },
        archive: { title: `Archive ${s.name}`, lede: 'It stays readable, and nothing in it changes again.', submit: 'Archive it', done: `${s.name} is archived.` },
        delete: { title: `Delete the draft ${s.name}`, lede: 'Only a draft can be deleted. Its periods and windows go with it.', submit: 'Delete it', done: `${s.name} was deleted.` },
      }[t];
      return (
        <Frame
          title={words.title}
          lede={words.lede}
          error={error}
          submit={words.submit}
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={() => {
            const path = { path: { id: s.id }, header: ifMatch(s.version) };
            const call: () => Promise<unknown> =
              t === 'delete'
                ? () => unwrap(client.DELETE('/api/v1/calendar/sessions/{id}', { params: path })).then(() => true)
                : t === 'schedule'
                  ? () => unwrap(client.POST('/api/v1/calendar/sessions/{id}/schedule', { params: path }))
                  : t === 'activate'
                    ? () => unwrap(client.POST('/api/v1/calendar/sessions/{id}/activate', { params: path }))
                    : () => unwrap(client.POST('/api/v1/calendar/sessions/{id}/archive', { params: path }));
            void run(call).then((r) => {
              if (r) finish(words.done, t === 'delete' ? '/workspace/calendar' : undefined);
            });
          }}
        >
          {null}
        </Frame>
      );
    }
    if (t === 'period')
      return (
        <Frame
          title="Add a period"
          lede={`A semester or a special period (SIWES, Teaching Practice…), inside ${days(s.startDay, s.endDay)}.`}
          error={error}
          submit="Add it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const typeKey = text(f, 'typeKey');
            const body = { typeKey, name: text(f, 'name'), startDay: text(f, 'startDay'), endDay: text(f, 'endDay'), ...(typeKey === 'semester' ? { number: Number(text(f, 'number')) } : {}) };
            void run(() => unwrap(client.POST('/api/v1/calendar/sessions/{id}/periods', { params: { path: { id: s.id } }, body }))).then((r) => {
              if (r) finish(`${r.name} was added.`);
            });
          }}
        >
          <div className="task__grid">
            <SelectField label="Kind" name="typeKey" value={periodType} onChange={(e) => setPeriodType(e.currentTarget.value)}>
              {activeTypes.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.key === 'semester' ? 'Semester' : x.name}
                </option>
              ))}
            </SelectField>
            {periodType === 'semester' ? (
              <SelectField label="Number" name="number" defaultValue={String(nextNumber)}>
                {[1, 2, 3].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <TextField
              label="Name"
              name="name"
              key={periodType}
              defaultValue={periodType === 'semester' ? (['First', 'Second', 'Third'][nextNumber - 1] ?? 'First') + ' Semester' : (activeTypes.find((x) => x.key === periodType)?.name ?? '')}
              required
              maxLength={60}
              hint="As the institution writes it: Harmattan Semester, SIWES 2026."
            />
            <TextField label="Starts on" name="startDay" type="date" min={s.startDay} max={s.endDay} required />
            <TextField label="Ends on" name="endDay" type="date" min={s.startDay} max={s.endDay} required />
          </div>
        </Frame>
      );
    if (t === 'window')
      return (
        <Frame
          title="Add a window"
          lede={`When something may happen: course registration, fee payment, score entry. It opens at 00:00 and closes at 23:59:59 Lagos time unless you give a time.${chosenWindowType?.needsPeriod ? ' This kind of window needs its own period.' : ' Leave the period empty for the whole session.'}`}
          error={error}
          submit="Add the window"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const at = (which: 'opens' | 'closes') => {
              const d = text(f, `${which}On`);
              const tm = text(f, `${which}Time`);
              return tm ? { [`${which}At`]: `${d}T${tm}:00+01:00` } : { [`${which}On`]: d };
            };
            const periodId = text(f, 'periodId');
            const body = { typeKey: text(f, 'typeKey'), periodId: periodId || null, ...at('opens'), ...at('closes') };
            void run(() => unwrap(client.POST('/api/v1/calendar/sessions/{id}/windows', { params: { path: { id: s.id } }, headers: { 'idempotency-key': key.current }, body }))).then((r) => {
              if (r) finish(`${r.typeName} was added.`, `/workspace/calendar/sessions/${s.id}?window=${r.id}`);
            });
          }}
        >
          <div className="task__grid">
            <SelectField label="Kind of window" name="typeKey" value={windowType} onChange={(e) => setWindowType(e.currentTarget.value)} required>
              <option value="">Choose one</option>
              {activeWindowTypes.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.name}
                </option>
              ))}
            </SelectField>
            <SelectField label="Period" name="periodId" key={windowType} defaultValue="">
              {chosenWindowType?.needsPeriod ? <option value="">Choose one</option> : <option value="">The whole session</option>}
              {periodChoices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </SelectField>
            <TextField label="Opens on" name="opensOn" type="date" min={s.startDay} max={s.endDay} required />
            <TextField label="At (optional)" name="opensTime" type="time" />
            <TextField label="Closes on" name="closesOn" type="date" min={s.startDay} max={s.endDay} required />
            <TextField label="At (optional)" name="closesTime" type="time" />
          </div>
        </Frame>
      );
    if ('editPeriod' in t) {
      const p = t.editPeriod;
      return (
        <Frame
          title={`Change ${p.name}`}
          error={error}
          submit="Save"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const body = { name: text(f, 'name'), startDay: text(f, 'startDay'), endDay: text(f, 'endDay') };
            void run(() => unwrap(client.PATCH('/api/v1/calendar/periods/{id}', { params: { path: { id: p.id }, header: ifMatch(p.version) }, body }))).then((r) => {
              if (r) finish(`${r.name} was saved.`);
            });
          }}
        >
          <div className="task__grid">
            <TextField label="Name" name="name" defaultValue={p.name} required maxLength={60} />
            <TextField label="Starts on" name="startDay" type="date" defaultValue={p.startDay} min={s.startDay} max={s.endDay} required />
            <TextField label="Ends on" name="endDay" type="date" defaultValue={p.endDay} min={s.startDay} max={s.endDay} required />
          </div>
        </Frame>
      );
    }
    const p = 'deletePeriod' in t ? t.deletePeriod : t.startPeriod;
    const starting = 'startPeriod' in t;
    return (
      <Frame
        title={starting ? `Start ${p.name}` : `Delete ${p.name}`}
        lede={starting ? `${activeSemester?.name ?? 'The running semester'} ends, and ${p.name} becomes the running semester. You’ll be asked to confirm it’s you.` : 'It hasn’t started, so it can be deleted. Move or delete its windows first.'}
        error={error}
        submit={starting ? 'Start it' : 'Delete it'}
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={() => {
          const params = { path: { id: p.id }, header: ifMatch(p.version) };
          const call: () => Promise<unknown> = starting ? () => unwrap(client.POST('/api/v1/calendar/periods/{id}/start', { params })) : () => unwrap(client.DELETE('/api/v1/calendar/periods/{id}', { params })).then(() => true);
          void run(call).then((r) => {
            if (r) finish(starting ? `${p.name} is running.` : `${p.name} was deleted.`);
          });
        }}
      >
        {null}
      </Frame>
    );
  };

  if (part === 'head') {
    if (!manage) return null;
    return (
      <div className="cal-desk">
        {done ? <Notice tone="success">{done}</Notice> : null}
        {task === null && !ended ? (
          <div className="cal__actions">
            {s.status === 'DRAFT' ? (
              <Button type="button" variant="quiet" onClick={() => open('schedule')}>
                Schedule it
              </Button>
            ) : null}
            {s.status === 'SCHEDULED' ? (
              <Button type="button" variant="quiet" onClick={() => open('activate')}>
                Make it active
              </Button>
            ) : null}
            <Button type="button" variant="quiet" onClick={() => open('days')}>
              {s.status === 'DRAFT' ? 'Change name or days' : 'Change its days'}
            </Button>
            <Button type="button" variant="quiet" onClick={() => open('period')}>
              Add a period
            </Button>
            <Button type="button" onClick={() => open('window')}>
              <Plus aria-hidden="true" /> Add a window
            </Button>
            {s.status === 'DRAFT' ? (
              <Button type="button" variant="plain" onClick={() => open('delete')}>
                Delete the draft
              </Button>
            ) : null}
          </div>
        ) : null}
        {task === null && s.status === 'COMPLETED' ? (
          <div className="cal__actions">
            <Button type="button" variant="quiet" onClick={() => open('archive')}>
              Archive it
            </Button>
          </div>
        ) : null}
        {task !== null && typeof task === 'string' ? <div className="cal-desk__task">{form(task)}</div> : null}
      </div>
    );
  }

  // The periods card's own actions: change or delete a period that hasn't started; start the next semester.
  return (
    <div className="cal-desk">
      {done && typeof task !== 'string' ? <Notice tone="success">{done}</Notice> : null}
      <ul className="cal-rows" aria-label="The session’s periods">
        {[...s.periods]
          .sort((a, b) => a.startDay.localeCompare(b.startDay))
          .map((p) => (
            <li key={p.id}>
              <span className="cal-row__main">
                <span className="cal-row__name">{p.name}</span>
                <span className="cal-row__sub">
                  {p.special ? p.typeName : `Semester ${String(p.number ?? '')}`} · {days(p.startDay, p.endDay)}
                </span>
              </span>
              <span className={`cal-chip ${p.status === 'ACTIVE' ? 'cal-chip--on' : p.status === 'COMPLETED' ? 'cal-chip--done' : ''}`}>{p.special ? 'Special period' : PERIOD_WORDS[p.status]}</span>
              {manage && !ended && task === null ? (
                <span className="cal-row__actions cal-row__wide">
                  {p.status === 'SCHEDULED' ? (
                    <>
                      <Button type="button" variant="plain" onClick={() => open({ editPeriod: p })}>
                        Change
                      </Button>
                      <Button type="button" variant="plain" onClick={() => open({ deletePeriod: p })}>
                        Delete
                      </Button>
                    </>
                  ) : null}
                  {nextSemester?.id === p.id && s.status === 'ACTIVE' ? (
                    <Button type="button" variant="plain" onClick={() => open({ startPeriod: p })}>
                      Start this semester
                    </Button>
                  ) : null}
                </span>
              ) : null}
            </li>
          ))}
      </ul>
      {task !== null && typeof task !== 'string' ? <div className="cal-desk__task">{form(task)}</div> : null}
    </div>
  );
}
