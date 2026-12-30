'use client';

import { Button, Notice, Pencil, Plus } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { Frame, text, useAction } from '../task';
import type { CalendarTypes as Types } from '../calendar/words';

type PeriodType = Types['periodTypes'][number];
type WindowType = Types['windowTypes'][number];
type Task = { list: 'period'; entry: PeriodType | null } | { list: 'window'; entry: WindowType | null } | null;

/** A new type's key from its name: lower-case snake_case, fixed once made. */
const keyOf = (name: string) => {
  const k = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
  return /^[a-z]/.test(k) ? k : `x_${k}`.slice(0, 40);
};

/**
 * Spec 0049 Q8, A3: the calendar's types, beside the academic lists. Special periods (SIWES, Teaching Practice, summer)
 * and kinds of window (course registration, score entry…); the semester is every institution's and never archived. A
 * window type may need a special period, chosen when it's added and fixed after. Types are archived, never deleted.
 */
export function CalendarTypes({ types }: { types: Types }) {
  const router = useRouter();
  const [task, setTask] = useState<Task>(null);
  const [done, setDone] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
  const manage = types.canManage;
  const specials = types.periodTypes.filter((t) => t.special);
  const periodName = new Map(types.periodTypes.map((t) => [t.key, t.name]));
  const open = (t: Task) => {
    setError(null);
    setDone(null);
    setTask(t);
  };
  const finish = (m: string) => {
    setTask(null);
    setDone(m);
    router.refresh();
  };
  const ifMatch = (v: number | undefined) => ({ 'If-Match': `"v${String(v ?? 0)}"` });

  const form = (t: NonNullable<Task>) => {
    const e = t.entry;
    const archive = (
      <label className="pactions__check">
        <input type="checkbox" name="archived" defaultChecked={e?.status === 'ARCHIVED'} /> Archived: no longer offered for new sessions
      </label>
    );
    if (t.list === 'period')
      return (
        <Frame
          title={e ? `Change ${e.name}` : 'Add a special period'}
          lede={e ? 'Its key stays as it is. A period in a session that hasn’t ended keeps it from being archived.' : undefined}
          error={error}
          submit={e ? 'Save' : 'Add it'}
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const name = text(f, 'name');
            const key = e?.key ?? keyOf(name);
            const body = { name, status: f.get('archived') === 'on' ? ('ARCHIVED' as const) : ('ACTIVE' as const) };
            void run(() => unwrap(client.PUT('/api/v1/calendar/period-types/{key}', { params: { path: { key }, header: ifMatch(e?.version) }, body }))).then((r) => {
              if (r) finish(e ? `${r.name} was saved.` : `${r.name} was added.`);
            });
          }}
        >
          <TextField label="Name" name="name" defaultValue={e?.name ?? ''} required maxLength={60} hint="As the institution says it: SIWES, Teaching Practice." />
          {e ? archive : null}
        </Frame>
      );
    const w = t.entry;
    return (
      <Frame
        title={w ? `Change ${w.name}` : 'Add a kind of window'}
        lede={w ? 'Its key and the period it needs stay as they are.' : undefined}
        error={error}
        submit={w ? 'Save' : 'Add it'}
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={(f) => {
          const name = text(f, 'name');
          const key = w?.key ?? keyOf(name);
          const needs = text(f, 'needsPeriod');
          const body = { name, status: f.get('archived') === 'on' ? ('ARCHIVED' as const) : ('ACTIVE' as const), ...(w ? {} : { needsPeriod: needs || null }) };
          void run(() => unwrap(client.PUT('/api/v1/calendar/window-types/{key}', { params: { path: { key }, header: ifMatch(w?.version) }, body }))).then((r) => {
            if (r) finish(w ? `${r.name} was saved.` : `${r.name} was added.`);
          });
        }}
      >
        <TextField label="Name" name="name" defaultValue={w?.name ?? ''} required maxLength={60} hint="What may happen while it’s open: Hostel application." />
        {w ? null : (
          <SelectField label="Needs a special period" name="needsPeriod" defaultValue="" hint="SIWES application needs a SIWES period. Fixed once added.">
            <option value="">No: any period, or the whole session</option>
            {specials
              .filter((x) => x.status === 'ACTIVE')
              .map((x) => (
                <option key={x.key} value={x.key}>
                  {x.name}
                </option>
              ))}
          </SelectField>
        )}
        {w ? archive : null}
      </Frame>
    );
  };

  const card = (list: 'period' | 'window', title: string, why: string, rows: readonly { key: string; name: string; meta: string; archived: boolean; open?: () => void }[]) => (
    <section className="uv-card pcard" aria-labelledby={`cal-${list}`}>
      <div className="settings__head">
        <h2 id={`cal-${list}`} className="pcard__title">
          {title}
        </h2>
        {manage ? (
          <Button type="button" variant="quiet" onClick={() => open(list === 'period' ? { list, entry: null } : { list, entry: null })}>
            <Plus size={18} />
            Add
          </Button>
        ) : null}
      </div>
      <p className="settings__why">{why}</p>
      {task?.list === list ? form(task) : null}
      <ul className="plain-rows">
        {rows.map((r) => (
          <li key={r.key} className="plain-row plain-row--split" data-archived={r.archived || undefined}>
            <span className="plain-row__text">
              <span className="plain-row__main">
                {r.name}
                {r.archived ? <span className="acc__voided">Archived</span> : null}
              </span>
              {r.meta ? <span className="plain-row__meta">{r.meta}</span> : null}
            </span>
            {manage && r.open ? (
              <Button type="button" variant="plain" onClick={r.open} aria-label={`Change ${r.name}`}>
                <Pencil size={18} />
                Change
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );

  return (
    <div className="settings settings--calendar" id="calendar-types">
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      {card(
        'period',
        'Calendar periods',
        'Every session has semesters; special periods (SIWES, Teaching Practice, summer) are the institution’s own. Curricula name them too.',
        types.periodTypes.map((t) => ({ key: t.key, name: t.name, meta: t.special ? 'Special period' : 'Every institution’s: it can’t be archived', archived: t.status === 'ARCHIVED', ...(t.special ? { open: () => open({ list: 'period', entry: t }) } : {}) })),
      )}
      {card(
        'window',
        'Kinds of window',
        'What a session’s windows can be for. Each session sets when its own open and close.',
        types.windowTypes.map((t) => ({ key: t.key, name: t.name, meta: t.needsPeriod ? `Needs a ${periodName.get(t.needsPeriod) ?? t.needsPeriod} period` : '', archived: t.status === 'ARCHIVED', open: () => open({ list: 'window', entry: t }) })),
      )}
    </div>
  );
}
