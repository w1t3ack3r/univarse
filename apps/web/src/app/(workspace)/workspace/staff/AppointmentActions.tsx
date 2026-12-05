'use client';

import { Button, Notice } from '@univarse/ui';
import { TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, Frame, ReasonField, text, useAction } from './forms';
import { place, term, today, type Appointment } from './words';

type Task = { a: Appointment; kind: 'menu' | 'end' | 'extend' | 'cancel' } | null;
const Board = createContext<((a: Appointment) => void) | null>(null);

/** The lane's control: opens the board's panel on this term. */
export function ChangeTerm({ appointment, label }: { appointment: Appointment; label: string }) {
  const open = useContext(Board);
  if (!open) return null;
  return (
    <Button type="button" variant="plain" onClick={() => open(appointment)}>
      {label}
    </Button>
  );
}

/**
 * Q12: a term's changes, made in a panel under the lanes (the Structure page's pattern: never on the drawing itself).
 * End it early, on a day or now (access goes at once); extend it; or cancel one made by mistake (its grants are revoked
 * from now). Each with a reason and a fresh step-up; nobody changes their own.
 */
export function AppointmentBoard({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [task, setTask] = useState<Task>(null);
  const [done, setDone] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
  const go = (a: Appointment, kind: NonNullable<Task>['kind']) => {
    setError(null);
    setTask({ a, kind });
  };
  const finish = (m: string) => {
    setTask(null);
    setDone(m);
    router.refresh();
  };
  const a = task?.a;
  const what = a ? `${a.acting ? 'Acting ' : ''}${a.office.name}, ${place(a.unit)}` : '';

  return (
    <Board.Provider
      value={(x) => {
        setDone(null);
        go(x, 'menu');
      }}
    >
      {children}
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      {a && task.kind === 'menu' ? (
        <div className="task task--menu">
          <h3 className="task__title">{what}</h3>
          <p className="task__lede">
            {a.staff.name} · {term(a.startsOn, a.endsOn)}
          </p>
          <div className="task__actions">
            <Button type="button" variant="quiet" onClick={() => go(a, 'end')}>
              End it early
            </Button>
            <Button type="button" variant="quiet" onClick={() => go(a, 'extend')}>
              Extend it
            </Button>
            <Button type="button" variant="quiet" onClick={() => go(a, 'cancel')}>
              Cancel it
            </Button>
            <Button type="button" variant="plain" onClick={() => setTask(null)}>
              Close
            </Button>
          </div>
        </div>
      ) : null}
      {a && task.kind === 'end' ? (
        <EndForm
          title={`End ${what}`}
          error={error}
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(now, lastDay, reason) =>
            void run(() => unwrap(client.POST('/api/v1/appointments/{id}/end', { params: { path: { id: a.id } }, body: now ? { now: true, reason } : { lastDay, reason } }))).then((r) => {
              if (r) finish(now ? `${a.staff.name}’s appointment has ended. Its access went with it.` : `${a.staff.name}’s appointment now ends on its new last day.`);
            })
          }
        />
      ) : null}
      {a && task.kind === 'extend' ? (
        <Frame
          title={`Extend ${what}`}
          lede="Give the new last day, or leave it empty for no end."
          error={error}
          submit="Extend it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const endsOn = text(f, 'endsOn');
            void run(() => unwrap(client.POST('/api/v1/appointments/{id}/extend', { params: { path: { id: a.id } }, body: { endsOn: endsOn === '' ? null : endsOn, reason: text(f, 'reason') } }))).then((r) => {
              if (r) finish(`${a.staff.name}’s appointment was extended.`);
            });
          }}
        >
          <TextField label="New last day" name="endsOn" type="date" min={a.endsOn ?? today()} />
          <ReasonField />
        </Frame>
      ) : null}
      {a && task.kind === 'cancel' ? (
        <Frame
          title={`Cancel ${what}`}
          lede="Only for an appointment made by mistake. Its roles are revoked from now; the record keeps it, with your reason."
          error={error}
          submit="Cancel the appointment"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) =>
            void run(() => unwrap(client.POST('/api/v1/appointments/{id}/cancel', { params: { path: { id: a.id } }, body: { reason: text(f, 'reason') } }))).then((r) => {
              if (r) finish(`${a.staff.name}’s appointment was cancelled.`);
            })
          }
        >
          <ReasonField />
        </Frame>
      ) : null}
    </Board.Provider>
  );
}

function EndForm({
  title,
  error,
  pending,
  onCancel,
  onSubmit,
}: {
  title: string;
  error: ReturnType<typeof useAction>['error'];
  pending: boolean;
  onCancel: () => void;
  onSubmit: (now: boolean, lastDay: string, reason: string) => void;
}) {
  const [now, setNow] = useState(true);
  return (
    <Frame title={title} error={error} submit={now ? 'End it now' : 'End it on that day'} pending={pending} onCancel={onCancel} onSubmit={(f) => onSubmit(now, text(f, 'lastDay'), text(f, 'reason'))}>
      <fieldset className="task__choice">
        <legend className="uv-field__label">When</legend>
        <label className="roll__check">
          <input type="radio" name="when" checked={now} onChange={() => setNow(true)} />
          Now: its access stops at once
        </label>
        <label className="roll__check">
          <input type="radio" name="when" checked={!now} onChange={() => setNow(false)} />
          After a last day
        </label>
      </fieldset>
      {now ? null : <DayField label="Last day" name="lastDay" future />}
      <ReasonField />
    </Frame>
  );
}
