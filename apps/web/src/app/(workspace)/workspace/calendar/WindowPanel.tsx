'use client';

import { Button, Notice } from '@univarse/ui';
import { TextField } from '@univarse/ui/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { Frame, ReasonField, text, useAction } from '../task';
import { Finder, type Found } from './Finder';
import { count, lagosDay, moment, STATE_WORDS, windowTimes, type Applied, type WindowView } from './words';

type Task = 'times' | 'close' | 'delete' | 'override' | { remove: WindowView['overrideList'][number] } | null;

const scopeName = (s: WindowView['overrideList'][number]['scope']) => (s.kind === 'UNIT' ? `${s.unit.name}${s.unit.code ? ` (${s.unit.code})` : ''}` : s.programme.name);
const CHANGE_WORDS: Record<NonNullable<WindowView['changes']>[number]['kind'], string> = {
  CREATED: 'Set',
  CHANGED: 'Times changed',
  CLOSED: 'Closed early',
  DELETED: 'Deleted',
  OVERRIDE_SET: 'Override set',
  OVERRIDE_REMOVED: 'Override removed',
};
const WHY_WORDS: Record<Applied['passedOver'][number]['why'], string> = {
  PROGRAMME_DECIDED: 'the programme’s own override decided first',
  NEARER_UNIT: 'a unit nearer the programme decided first',
  NOT_ABOVE_PROGRAMME: 'that unit isn’t above this programme',
  ANOTHER_PROGRAMME: 'it’s another programme’s',
};

/**
 * Q7: a time from a form: a day alone (opening at 00:00, closing at 23:59:59 Lagos time), or a day and a time, read as
 * Lagos time. The browser's own time zone never enters it.
 */
function timeOf(f: FormData, which: 'opens' | 'closes'): Record<string, string> {
  const day = text(f, `${which}On`);
  const at = text(f, `${which}Time`);
  if (!day) return {};
  return at ? { [`${which}At`]: `${day}T${at}:00+01:00` } : { [`${which}On`]: day };
}

/** The Lagos time of an instant, `HH:MM`, or '' when it's the day's edge (00:00 opening, 23:59 closing). */
const lagosTime = (at: string, edge: string) => {
  const t = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Lagos' }).format(new Date(at));
  return t === edge ? '' : t;
};

/**
 * Spec 0049 Q9–Q13: one window, beside the ribbon. Its times in Lagos time and its state from the server's clock; for
 * the Registry, changing its times, closing it early, deleting it while upcoming, and its overrides (step-up and a
 * reason once it has opened, Q10, Q11: the server decides, and a 428 asks for step-up and retries). Anyone may ask which
 * times apply to a programme; only the Registry sees reasons and the history (Q21).
 */
export function WindowPanel({ window: w, sessionHref }: { window: WindowView; sessionHref: string }) {
  const router = useRouter();
  const [task, setTask] = useState<Task>(null);
  const [done, setDone] = useState<string | null>(null);
  const [scopeKind, setScopeKind] = useState<'unit' | 'programme'>('unit');
  const [scope, setScope] = useState<Found | null>(null);
  const { pending, error, run, setError } = useAction();
  const manage = w.canManage;
  const opened = w.state !== 'UPCOMING';
  const ended = w.session.status === 'COMPLETED' || w.session.status === 'ARCHIVED';
  const ifMatch = { 'If-Match': `"v${String(w.version)}"` };
  const open = (t: Task) => {
    setError(null);
    setDone(null);
    setScope(null);
    setTask(t);
  };
  const finish = (m: string, leave = false) => {
    setTask(null);
    setDone(m);
    if (leave) router.push(sessionHref, { scroll: false });
    router.refresh();
  };

  const form = (t: NonNullable<Task>) => {
    if (t === 'times')
      return (
        <Frame
          title="Change its times"
          lede={opened ? 'It has opened, so the change needs a reason and is kept with the old and new times.' : 'It hasn’t opened yet: this is still planning.'}
          error={error}
          submit="Save the times"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const body = { ...timeOf(f, 'opens'), ...timeOf(f, 'closes'), ...(text(f, 'reason') ? { reason: text(f, 'reason') } : {}) };
            void run(() => unwrap(client.PATCH('/api/v1/calendar/windows/{id}', { params: { path: { id: w.id }, header: ifMatch }, body }))).then((r) => {
              if (r) finish('The times were saved.');
            });
          }}
        >
          <div className="task__grid">
            <TextField label="Opens on" name="opensOn" type="date" defaultValue={lagosDay(w.opensAt)} required />
            <TextField label="At (optional)" name="opensTime" type="time" defaultValue={lagosTime(w.opensAt, '00:00')} hint="Left empty: the start of the day." />
            <TextField label="Closes on" name="closesOn" type="date" defaultValue={lagosDay(w.closesAt)} required />
            <TextField label="At (optional)" name="closesTime" type="time" defaultValue={lagosTime(w.closesAt, '23:59')} hint="Left empty: 23:59 that day, Lagos time." />
          </div>
          {opened ? <ReasonField /> : null}
        </Frame>
      );
    if (t === 'close')
      return (
        <Frame
          title="Close it now"
          lede="It closes from this moment for everyone it applies to; its overrides keep their own times. The old and new times are kept."
          error={error}
          submit="Close it now"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            void run(() => unwrap(client.POST('/api/v1/calendar/windows/{id}/close', { params: { path: { id: w.id }, header: ifMatch }, body: { reason: text(f, 'reason') } }))).then((r) => {
              if (r) finish(`${w.typeName} is closed.`);
            });
          }}
        >
          <ReasonField />
        </Frame>
      );
    if (t === 'delete')
      return (
        <Frame
          title="Delete this window"
          lede="It hasn’t opened, so it can still be deleted. Its history is kept."
          error={error}
          submit="Delete it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={() => {
            void run(() => unwrap(client.DELETE('/api/v1/calendar/windows/{id}', { params: { path: { id: w.id }, header: ifMatch } })).then(() => true)).then((r) => {
              if (r) finish(`${w.typeName} was deleted.`, true);
            });
          }}
        >
          <p className="cal__note">
            {w.typeName}: {windowTimes(w.opensAt, w.closesAt)}
          </p>
        </Frame>
      );
    if (t === 'override')
      return (
        <Frame
          title="Add an override"
          lede="Other times for one unit (and the programmes under it) or one programme. It changes this window only."
          error={error}
          submit="Set the override"
          pending={pending}
          disabled={scope === null}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            if (!scope) return;
            const body = { ...(scopeKind === 'unit' ? { unitId: scope.id } : { programmeId: scope.id }), ...timeOf(f, 'opens'), ...timeOf(f, 'closes'), reason: text(f, 'reason') };
            void run(() => unwrap(client.POST('/api/v1/calendar/windows/{id}/overrides', { params: { path: { id: w.id }, header: ifMatch }, body }))).then((r) => {
              if (r) finish(`The override for ${scope.name} was set.`);
            });
          }}
        >
          <fieldset className="cal-choice">
            <legend>For</legend>
            <label>
              <input type="radio" name="scopeKind" value="unit" checked={scopeKind === 'unit'} onChange={() => {
                  setScopeKind('unit');
                  setScope(null);
                }} /> A unit
            </label>
            <label>
              <input type="radio" name="scopeKind" value="programme" checked={scopeKind === 'programme'} onChange={() => {
                  setScopeKind('programme');
                  setScope(null);
                }} /> A programme
            </label>
          </fieldset>
          <Finder kind={scopeKind} label={scopeKind === 'unit' ? 'Find the unit' : 'Find the programme'} chosen={scope} onChoose={setScope} />
          {scope ? <p className="cal__note">Chosen: {scope.name}</p> : null}
          <div className="task__grid">
            <TextField label="Opens on" name="opensOn" type="date" defaultValue={lagosDay(w.opensAt)} required />
            <TextField label="At (optional)" name="opensTime" type="time" />
            <TextField label="Closes on" name="closesOn" type="date" defaultValue={lagosDay(w.closesAt)} required />
            <TextField label="At (optional)" name="closesTime" type="time" hint="Left empty: 23:59 that day, Lagos time." />
          </div>
          <ReasonField hint="Why it differs: a faculty’s late start, a programme’s field trip." />
        </Frame>
      );
    const o = t.remove;
    const oOpened = opened || o.state !== 'UPCOMING';
    return (
      <Frame
        title={`Remove the override for ${scopeName(o.scope)}`}
        lede={oOpened ? 'It, or its window, has opened: removing it needs a reason, kept with its times.' : 'Its times go back to the window’s.'}
        error={error}
        submit="Remove it"
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={(f) => {
          const body = text(f, 'reason') ? { reason: text(f, 'reason') } : {};
          void run(() => unwrap(client.POST('/api/v1/calendar/overrides/{id}/remove', { params: { path: { id: o.id }, header: ifMatch }, body }))).then((r) => {
            if (r) finish(`The override for ${scopeName(o.scope)} was removed.`);
          });
        }}
      >
        {oOpened ? <ReasonField /> : <ReasonField required={false} />}
      </Frame>
    );
  };

  return (
    <div className="cal-panel" aria-labelledby="cal-window-title">
      <div className="cal__head-text">
        <h2 className="cal-panel__title" id="cal-window-title">
          {w.typeName}
        </h2>
        <div className="cal__chips">
          <span className={`cal-chip cal-chip--${w.state.toLowerCase()}`}>{STATE_WORDS[w.state]}</span>
          {w.period ? <span className="cal-chip">{w.period.name}</span> : <span className="cal-chip">Across the session</span>}
        </div>
      </div>
      <dl className="cal-facts">
        <dt>Opens</dt>
        <dd>{moment(w.opensAt)}</dd>
        <dt>Closes</dt>
        <dd>{moment(w.closesAt)}</dd>
        <dt>Overrides</dt>
        <dd>{w.overrideList.length ? count(w.overrideList.length, 'override') : 'None'}</dd>
      </dl>
      {done ? <Notice tone="success">{done}</Notice> : null}
      {manage && !ended && task === null ? (
        <div className="cal__actions">
          <Button type="button" variant="quiet" onClick={() => open('times')}>
            Change its times
          </Button>
          {w.state === 'OPEN' ? (
            <Button type="button" variant="quiet" onClick={() => open('close')}>
              Close it now
            </Button>
          ) : null}
          {w.state === 'UPCOMING' ? (
            <Button type="button" variant="plain" onClick={() => open('delete')}>
              Delete
            </Button>
          ) : null}
        </div>
      ) : null}
      {task ? form(task) : null}

      <section className="cal-panel__section" aria-labelledby="cal-overrides">
        <h3 id="cal-overrides">Overrides</h3>
        {w.overrideList.length === 0 ? <p className="cal__note">None: everyone has the window’s times.</p> : null}
        <ul className="cal-rows">
          {w.overrideList.map((o) => (
            <li key={o.id}>
              <span className="cal-row__main">
                <span className="cal-row__name">{scopeName(o.scope)}</span>
                <span className="cal-row__sub">
                  {o.scope.kind === 'UNIT' ? 'Unit' : 'Programme'} · {windowTimes(o.opensAt, o.closesAt)}
                </span>
              </span>
              <span className={`cal-chip cal-chip--${o.state.toLowerCase()}`}>{STATE_WORDS[o.state]}</span>
              {o.reason ? <span className="cal-row__sub cal-row__wide">Why: {o.reason}</span> : null}
              {manage && !ended && task === null ? (
                <span className="cal-row__actions cal-row__wide">
                  <Button type="button" variant="plain" onClick={() => open({ remove: o })}>
                    Remove
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        {manage && !ended && task === null ? (
          <div>
            <Button type="button" variant="quiet" onClick={() => open('override')}>
              Add an override
            </Button>
          </div>
        ) : null}
      </section>

      <WhichApplies windowId={w.id} />

      {w.changes ? (
        <details className="cal-panel__section cal-history">
          <summary>History ({w.changes.length})</summary>
          <ul className="cal-rows">
            {w.changes.map((c, i) => (
              <li key={`${c.at}-${String(i)}`}>
                <span className="cal-row__main">
                  <span className="cal-row__name">
                    {CHANGE_WORDS[c.kind]}
                    {c.scope ? `: ${c.scope.kind === 'UNIT' ? c.scope.unit.name : c.scope.programme.name}` : ''}
                  </span>
                  <span className="cal-row__sub">
                    {c.newOpensAt && c.newClosesAt ? windowTimes(c.newOpensAt, c.newClosesAt) : ''}
                    {c.oldOpensAt && c.oldClosesAt ? ` (was ${windowTimes(c.oldOpensAt, c.oldClosesAt)})` : ''}
                  </span>
                  {c.reason ? <span className="cal-row__sub">Why: {c.reason}</span> : null}
                  <span className="cal-row__sub">
                    {c.by.displayName} · {moment(c.at)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <Link className="back" href={sessionHref} scroll={false}>
        Close this window’s details
      </Link>
    </div>
  );
}

/** Q12, Q13: the times that apply to a programme for this window, and what decided them. */
function WhichApplies({ windowId }: { windowId: string }) {
  const [programme, setProgramme] = useState<Found | null>(null);
  const [answer, setAnswer] = useState<Applied | null>(null);
  const { pending, error, run } = useAction();
  const choose = (p: Found) => {
    setProgramme(p);
    setAnswer(null);
    void run(() => unwrap(client.GET('/api/v1/calendar/windows/{id}/applies', { params: { path: { id: windowId }, query: { programmeId: p.id } } }))).then((r) => {
      if (r) setAnswer(r);
    });
  };
  const decided = (a: Applied) =>
    a.decidedBy.kind === 'PROGRAMME'
      ? 'The programme’s own override.'
      : a.decidedBy.kind === 'UNIT'
        ? `${a.decidedBy.unit.name}’s override${a.decidedBy.stepsAboveOwner === 0 ? ' (the unit that owns it)' : ` (${count(a.decidedBy.stepsAboveOwner, 'level')} above the unit that owns it)`}.`
        : 'The window itself: no override reaches this programme.';
  return (
    <section className="cal-panel__section" aria-labelledby="cal-applies">
      <h3 id="cal-applies">Which times apply</h3>
      <div className="cal-applies">
        <Finder kind="programme" label="For a programme" chosen={programme} onChoose={choose} />
        {pending ? <p className="cal__note">Working it out…</p> : null}
        {error ? <Notice requestId={error.requestId}>We couldn’t work that out just now. Try again.</Notice> : null}
        <div aria-live="polite">
          {answer && programme ? (
            <div className="cal-applies__answer">
              <span>For {answer.programme.name}:</span>
              <span className="cal-applies__times">{windowTimes(answer.opensAt, answer.closesAt)}</span>
              <span>
                <span className={`cal-chip cal-chip--${answer.state.toLowerCase()}`}>{STATE_WORDS[answer.state]}</span>
              </span>
              <span>Decided by: {decided(answer)}</span>
              {answer.passedOver.length ? (
                <ul className="cal-applies__why">
                  {answer.passedOver.map((p) => (
                    <li key={p.overrideId}>
                      {p.scope.kind === 'UNIT' ? p.scope.unit.name : p.scope.programme.name}’s override didn’t count: {WHY_WORDS[p.why]}.
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
