'use client';

import { Button, Notice, Pencil, Plus } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { client, unwrap, type ResponseBody } from '@/lib/client-api';
import { Frame, ReasonField, text, useAction } from '../forms';
import type { Catalogues, Office } from '../words';

type RoleOption = ResponseBody<'/api/v1/staff/roles', 'get'>['data'][number];
type UnitType = ResponseBody<'/api/v1/org/unit-types', 'get'>['data'][number];
type List = 'categories' | 'cadres' | 'ranks' | 'grades' | 'employment-types' | 'employment-statuses';
type StatusClass = 'IN_SERVICE' | 'AWAY' | 'SUSPENDED' | 'SEPARATED';
interface Entry {
  id: string;
  key: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
  version: number;
  otherTitles?: readonly string[];
  statusClass?: StatusClass;
  isFinal?: boolean;
}

const CLASS_WORDS: Record<StatusClass, string> = { IN_SERVICE: 'In service', AWAY: 'Away', SUSPENDED: 'Suspended (shows as away)', SEPARATED: 'Separated' };

/** A new entry's key from its name: lower-case snake_case, as the contract wants (fixed once made). */
const keyOf = (name: string) => {
  const k = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return /^[a-z]/.test(k) ? k : `x_${k}`.slice(0, 40);
};

type Task = { kind: 'entry'; list: List; entry: Entry | null; parentKey?: string | undefined } | { kind: 'office'; office: Office | null } | null;

/**
 * Staff settings: each catalogue a card of entries (renamed or archived in place, never deleted: records point at them),
 * cadres with their ranks, statuses with their class, and the offices. One task at a time; its submit is the lime.
 */
export function Settings({ catalogues, offices, unitTypes, roles }: { catalogues: Catalogues; offices: readonly Office[]; unitTypes: readonly UnitType[]; roles: readonly RoleOption[] | null }) {
  const router = useRouter();
  const [task, setTask] = useState<Task>(null);
  const [done, setDone] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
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
  const typeName = new Map(unitTypes.map((t) => [t.key, t.name]));
  const categoryKey = new Map(catalogues.categories.map((c) => [c.id, c.key]));

  const saveEntry = (list: List, entry: Entry | null, f: FormData, parentKey?: string) => {
    const name = text(f, 'name');
    const key = entry?.key ?? keyOf(name);
    const titles = text(f, 'otherTitles');
    const body = {
      name,
      status: f.get('archived') === 'on' ? ('ARCHIVED' as const) : ('ACTIVE' as const),
      ...(parentKey ? { parentKey } : {}),
      ...(list === 'ranks'
        ? {
            otherTitles: titles
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean)
              .slice(0, 10),
          }
        : {}),
      ...(list === 'employment-statuses' ? { statusClass: (text(f, 'statusClass') || entry?.statusClass) as StatusClass, isFinal: f.get('isFinal') === 'on' } : {}),
    };
    void run(() => unwrap(client.PUT('/api/v1/staff/catalogues/{list}/{key}', { params: { path: { list, key }, header: { 'If-Match': `"v${String(entry?.version ?? 0)}"` } }, body }))).then((r) => {
      if (r) finish(entry ? `${r.name} was saved.` : `${r.name} was added.`);
    });
  };

  const entryForm = (t: Extract<Task, { kind: 'entry' }>) => {
    const e = t.entry;
    return (
      <Frame
        title={e ? `Change ${e.name}` : 'Add an entry'}
        lede={e ? 'Renaming changes the word everywhere; archiving keeps it on the records that have it, but it can’t be chosen again.' : undefined}
        error={error}
        submit={e ? 'Save' : 'Add it'}
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={(f) => saveEntry(t.list, e, f, t.parentKey)}
      >
        <TextField label="Name" name="name" defaultValue={e?.name ?? ''} maxLength={80} required />
        {t.list === 'ranks' ? <TextField label="Other titles (optional)" name="otherTitles" defaultValue={(e?.otherTitles ?? []).join(', ')} hint="What files may call it, separated by commas: “Snr Lecturer, SL”." /> : null}
        {t.list === 'employment-statuses' ? (
          <>
            <SelectField label="What it means" name="statusClass" defaultValue={e?.statusClass ?? 'IN_SERVICE'} disabled={Boolean(e)} hint={e ? 'Fixed once a record has used it.' : 'Decides what happens to the account (Q5).'}>
              {(Object.keys(CLASS_WORDS) as StatusClass[]).map((c) => (
                <option key={c} value={c}>
                  {CLASS_WORDS[c]}
                </option>
              ))}
            </SelectField>
            <label className="roll__check">
              <input type="checkbox" name="isFinal" defaultChecked={e?.isFinal ?? false} />
              Final: changed only to correct a mistake (like “Deceased”)
            </label>
          </>
        ) : null}
        {e ? (
          <label className="roll__check">
            <input type="checkbox" name="archived" defaultChecked={e.status === 'ARCHIVED'} />
            Archived
          </label>
        ) : null}
      </Frame>
    );
  };

  const entries = (list: List, items: readonly Entry[], parentKey?: string) => (
    <ul className="plain-rows">
      {items.map((e) => (
        <li key={e.id} className="plain-row plain-row--split">
          <span className="plain-row__text">
            <span className="plain-row__main">
              {e.name}
              {e.status === 'ARCHIVED' ? <span className="status status--off">Archived</span> : null}
            </span>
            {e.otherTitles?.length ? <span className="plain-row__meta">Also: {e.otherTitles.join(', ')}</span> : null}
            {e.statusClass ? (
              <span className="plain-row__meta">
                {CLASS_WORDS[e.statusClass]}
                {e.isFinal ? ', final' : ''}
              </span>
            ) : null}
          </span>
          <Button type="button" variant="plain" onClick={() => open({ kind: 'entry', list, entry: e, parentKey })} aria-label={`Change ${e.name}`}>
            <Pencil size={18} />
            Change
          </Button>
        </li>
      ))}
      {items.length === 0 ? <li className="plain-row plain-row--none">None yet.</li> : null}
    </ul>
  );
  const add = (list: List, label: string, parentKey?: string) => (
    <Button type="button" variant="quiet" onClick={() => open({ kind: 'entry', list, entry: null, parentKey })}>
      <Plus size={18} />
      {label}
    </Button>
  );
  const here = (list: List, parentKey?: string) => task?.kind === 'entry' && task.list === list && task.parentKey === parentKey;

  const simple: { list: List; title: string; items: readonly Entry[]; addLabel: string }[] = [
    { list: 'categories', title: 'Categories', items: catalogues.categories, addLabel: 'Add a category' },
    { list: 'grades', title: 'Grades', items: catalogues.grades, addLabel: 'Add a grade' },
    { list: 'employment-types', title: 'Kinds of employment', items: catalogues.employmentTypes, addLabel: 'Add a kind' },
    { list: 'employment-statuses', title: 'Statuses', items: catalogues.employmentStatuses, addLabel: 'Add a status' },
  ];

  return (
    <div className="settings">
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      <nav className="pills" aria-label="Staff settings">
        <a className="pill" href="#categories">
          Categories
        </a>
        <a className="pill" href="#cadres">
          Cadres and ranks
        </a>
        <a className="pill" href="#grades">
          Grades
        </a>
        <a className="pill" href="#employment-statuses">
          Statuses
        </a>
        <a className="pill" href="#offices">
          Offices
        </a>
      </nav>

      <div className="settings__grid">
        {simple.slice(0, 1).map((s) => (
          <section key={s.list} className="uv-card settings__card" id={s.list}>
            <h2 className="section-title">{s.title}</h2>
            {entries(s.list, s.items)}
            {here(s.list) && task?.kind === 'entry' ? entryForm(task) : add(s.list, s.addLabel)}
          </section>
        ))}

        <section className="uv-card settings__card settings__card--wide" id="cadres">
          <h2 className="section-title">Cadres and ranks</h2>
          {catalogues.cadres.map((c) => {
            const parent = categoryKey.get(c.categoryId);
            return (
              <section key={c.id} className="settings__cadre" aria-label={c.name}>
                <div className="plain-row plain-row--split">
                  <span className="plain-row__text">
                    <span className="plain-row__main">
                      {c.name}
                      {c.status === 'ARCHIVED' ? <span className="status status--off">Archived</span> : null}
                    </span>
                    <span className="plain-row__meta">{catalogues.categories.find((x) => x.id === c.categoryId)?.name ?? ''} · its ranks, lowest first</span>
                  </span>
                  <Button type="button" variant="plain" onClick={() => open({ kind: 'entry', list: 'cadres', entry: c, parentKey: parent })} aria-label={`Change ${c.name}`}>
                    <Pencil size={18} />
                    Change
                  </Button>
                </div>
                {here('cadres', parent) && task?.kind === 'entry' && task.entry?.id === c.id ? entryForm(task) : null}
                <div className="settings__ranks">
                  {entries('ranks', c.ranks, c.key)}
                  {here('ranks', c.key) && task?.kind === 'entry' ? entryForm(task) : add('ranks', `Add a rank to ${c.name}`, c.key)}
                </div>
              </section>
            );
          })}
          {task?.kind === 'entry' && task.list === 'cadres' && task.entry === null ? (
            entryForm(task)
          ) : (
            <SelectField
              label="Add a cadre to a category"
              value=""
              onChange={(e) => {
                if (e.target.value) open({ kind: 'entry', list: 'cadres', entry: null, parentKey: e.target.value });
              }}
            >
              <option value="">Choose the category</option>
              {catalogues.categories
                .filter((c) => c.status === 'ACTIVE')
                .map((c) => (
                  <option key={c.id} value={c.key}>
                    {c.name}
                  </option>
                ))}
            </SelectField>
          )}
        </section>

        {simple.slice(1).map((s) => (
          <section key={s.list} className="uv-card settings__card" id={s.list}>
            <h2 className="section-title">{s.title}</h2>
            {entries(s.list, s.items)}
            {here(s.list) && task?.kind === 'entry' ? entryForm(task) : add(s.list, s.addLabel)}
          </section>
        ))}

        <section className="uv-card settings__card settings__card--wide" id="offices">
          <h2 className="section-title">Offices</h2>
          <ul className="plain-rows">
            {offices.map((o) => (
              <li key={o.id} className="plain-row plain-row--split">
                <span className="plain-row__text">
                  <span className="plain-row__main">
                    {o.name}
                    {o.status === 'ARCHIVED' ? <span className="status status--off">Archived</span> : null}
                  </span>
                  <span className="plain-row__meta">
                    {o.scope === 'INSTITUTION' ? 'The institution' : `At ${o.unitTypes.map((k) => typeName.get(k) ?? k).join(', ') || 'no unit type yet'}`} · {o.singleHolder ? 'one holder' : 'several holders'} ·{' '}
                    {o.role ? `gives ${o.role.name}` : 'no role'}
                  </span>
                </span>
                <Button type="button" variant="plain" onClick={() => open({ kind: 'office', office: o })} aria-label={`Change ${o.name}`}>
                  <Pencil size={18} />
                  Change
                </Button>
              </li>
            ))}
          </ul>
          {task?.kind === 'office' ? (
            <OfficeForm
              office={task.office}
              unitTypes={unitTypes}
              roles={roles}
              error={error}
              pending={pending}
              onCancel={() => setTask(null)}
              onSubmit={(key, version, body) =>
                void run(() => unwrap(client.PUT('/api/v1/offices/{key}', { params: { path: { key }, header: { 'If-Match': `"v${String(version)}"` } }, body }))).then((r) => {
                  if (r) finish(r.holdersAffected ? `${r.name} was saved. ${String(r.holdersAffected)} holder${r.holdersAffected === 1 ? ' was' : 's were'} told about the role.` : `${r.name} was saved.`);
                })
              }
            />
          ) : (
            <Button type="button" variant="quiet" onClick={() => open({ kind: 'office', office: null })}>
              <Plus size={18} />
              Add an office
            </Button>
          )}
        </section>
      </div>
    </div>
  );
}

type OfficeBody = { name: string; scope: 'INSTITUTION' | 'UNIT'; singleHolder: boolean; unitTypes: string[]; roleKey: string | null; status: 'ACTIVE' | 'ARCHIVED'; reason?: string };

function OfficeForm({
  office,
  unitTypes,
  roles,
  error,
  pending,
  onCancel,
  onSubmit,
}: {
  office: Office | null;
  unitTypes: readonly UnitType[];
  roles: readonly RoleOption[] | null;
  error: ReturnType<typeof useAction>['error'];
  pending: boolean;
  onCancel: () => void;
  onSubmit: (key: string, version: number, body: OfficeBody) => void;
}) {
  const [scope, setScope] = useState<'INSTITUTION' | 'UNIT'>(office?.scope ?? 'UNIT');
  const officeRoles = (roles ?? []).filter((r) => !r.grantsGrants && (scope === 'UNIT' ? r.grantableAt.includes('ORG_UNIT') : r.grantableAt.includes('INSTITUTION')));
  return (
    <Frame
      title={office ? `Change ${office.name}` : 'Add an office'}
      lede="Changing the role re-grants it to the current and future holders from now, and tells them. It needs a reason."
      error={error}
      submit={office ? 'Save the office' : 'Add the office'}
      pending={pending}
      onCancel={onCancel}
      onSubmit={(f) => {
        const name = text(f, 'name');
        const roleKey = roles ? text(f, 'roleKey') || null : (office?.role?.key ?? null);
        const reason = text(f, 'reason');
        onSubmit(office?.key ?? keyOf(name), office?.version ?? 0, {
          name,
          scope,
          singleHolder: f.get('singleHolder') === 'on',
          unitTypes: scope === 'UNIT' ? f.getAll('unitTypes').filter((v): v is string => typeof v === 'string') : [],
          roleKey,
          status: f.get('archived') === 'on' ? 'ARCHIVED' : 'ACTIVE',
          ...(reason ? { reason } : {}),
        });
      }}
    >
      <TextField label="Name" name="name" defaultValue={office?.name ?? ''} maxLength={80} required />
      <SelectField label="Held at" value={scope} onChange={(e) => setScope(e.target.value as 'INSTITUTION' | 'UNIT')} disabled={Boolean(office)} hint={office ? 'Fixed once made.' : undefined}>
        <option value="UNIT">Units of some types</option>
        <option value="INSTITUTION">The institution</option>
      </SelectField>
      {scope === 'UNIT' ? (
        <fieldset className="settings__types">
          <legend className="uv-field__label">Unit types it’s held at</legend>
          {unitTypes.map((t) => (
            <label key={t.id} className="roll__check">
              <input type="checkbox" name="unitTypes" value={t.key} defaultChecked={office?.unitTypes.includes(t.key) ?? false} />
              {t.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      <label className="roll__check">
        <input type="checkbox" name="singleHolder" defaultChecked={office?.singleHolder ?? true} />
        One holder at a time (a vacancy shows when there’s none)
      </label>
      {roles ? (
        <SelectField label="The role it gives" name="roleKey" defaultValue={office?.role?.key ?? ''} hint="Never one that grants roles itself.">
          <option value="">No role</option>
          {officeRoles.map((r) => (
            <option key={r.id} value={r.key}>
              {r.name}
            </option>
          ))}
        </SelectField>
      ) : (
        <p className="task__lede">{office?.role ? `It gives ${office.role.name}. Changing that needs the permission to grant roles.` : 'Giving it a role needs the permission to grant roles.'}</p>
      )}
      {office ? (
        <label className="roll__check">
          <input type="checkbox" name="archived" defaultChecked={office.status === 'ARCHIVED'} />
          Archived: no new appointments
        </label>
      ) : null}
      <ReasonField required={false} hint="Needed when the role changes." />
    </Frame>
  );
}
