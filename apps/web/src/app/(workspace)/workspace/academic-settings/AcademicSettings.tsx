'use client';

import { Button, Notice, Pencil, Plus } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { Frame, ReasonField, text, useAction } from '../task';
import type { Settings } from '../programmes/words';

type ListKey = 'qualifications' | 'entry-modes' | 'course-levels' | 'course-tags' | 'teaching-subjects';
type Qualification = Settings['qualifications'][number];
type EntryMode = Settings['entryModes'][number];
type Simple = Settings['courseLevels'][number];
type Subject = Settings['teachingSubjects'][number];
type Task =
  | { list: 'qualifications'; entry: Qualification | null }
  | { list: 'entry-modes'; entry: EntryMode | null }
  | { list: 'course-levels' | 'course-tags'; entry: Simple | null }
  | { list: 'teaching-subjects'; entry: Subject | null }
  | null;
type Family = Settings['families'][number]['key'];
type Regulator = Settings['regulators'][number]['key'];

const AWARDS = { degree: 'Degree', diploma: 'Diploma', certificate: 'Certificate' } as const;
const TITLES: Record<ListKey, { title: string; one: string; why: string }> = {
  qualifications: { title: 'Qualifications', one: 'a qualification', why: 'The awards the institution offers, with their level labels and regulators. Turning one on isn’t a claim that anything is approved.' },
  'entry-modes': { title: 'Entry modes', one: 'an entry mode', why: 'The ways in (UTME, Direct Entry…), each for the families it applies to.' },
  'course-levels': { title: 'Course levels', one: 'a course level', why: 'The levels a course is taught at.' },
  'course-tags': { title: 'Course tags', one: 'a course tag', why: 'Classifications a course may carry, as many as apply: a course has tags, not one category.' },
  'teaching-subjects': { title: 'Teaching subjects', one: 'a teaching subject', why: 'The subjects an NCE combination is made of, each taught by a unit.' },
};

/** A new entry's key from its name: lower-case snake_case, fixed once made. */
const keyOf = (name: string) => {
  const k = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
  return /^[a-z]/.test(k) ? k : `x_${k}`.slice(0, 40);
};
const checked = (f: FormData, k: string) => f.getAll(k).filter((v): v is string => typeof v === 'string');

/**
 * Academic settings (Q3, Q4, Q12, Q16): each of the institution's academic lists a card of entries, changed or archived
 * in place and never deleted (programmes and courses point at them). One task at a time, its submit the lime. A
 * qualification's family and award are fixed once a programme uses it; turning one on needs a reason (A11, Q3).
 */
export function AcademicSettings({ settings, units }: { settings: Settings; units: readonly { id: string; name: string; code: string | null }[] }) {
  const router = useRouter();
  const [task, setTask] = useState<Task>(null);
  const [done, setDone] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
  const manage = settings.canManage;
  const familyName = new Map(settings.families.map((f) => [f.key, f.name]));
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
  const header = (version: number | undefined) => ({ 'If-Match': `"v${String(version ?? 0)}"` });
  const saved = (entry: { name: string } | null) => (r: { name: string } | undefined) => {
    if (r) finish(entry ? `${r.name} was saved.` : `${r.name} was added.`);
  };

  const form = (t: NonNullable<Task>) => {
    const { one } = TITLES[t.list];
    const status = (f: FormData) => (f.get('archived') === 'on' ? ('ARCHIVED' as const) : ('ACTIVE' as const));
    if (t.list === 'qualifications') {
      const q = t.entry;
      const used = (q?.programmes ?? 0) > 0;
      return (
        <Frame
          title={q ? `Change ${q.abbreviation}` : `Add ${one}`}
          lede={used ? `${String(q?.programmes ?? 0)} programmes use it: its family and award are fixed, and a level label in use can be renamed but not removed.` : undefined}
          error={error}
          submit={q ? 'Save' : 'Add it'}
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const name = text(f, 'name');
            const key = q?.key ?? keyOf(text(f, 'abbreviation') || name);
            const body = {
              abbreviation: text(f, 'abbreviation'),
              name,
              family: (text(f, 'family') || q?.family) as Family,
              award: (text(f, 'award') || q?.award) as keyof typeof AWARDS,
              levels: text(f, 'levels')
                .split('\n')
                .map((x) => x.trim())
                .filter(Boolean),
              regulators: checked(f, 'regulators') as Regulator[],
              offered: f.get('offered') === 'on',
              ...(text(f, 'reason') ? { reason: text(f, 'reason') } : {}),
            };
            void run(() => unwrap(client.PUT('/api/v1/catalogue/settings/qualifications/{key}', { params: { path: { key }, header: header(q?.version) }, body }))).then(saved(q));
          }}
        >
          <div className="task__grid">
            <TextField label="Abbreviation" name="abbreviation" defaultValue={q?.abbreviation ?? ''} maxLength={20} required hint="As it’s written before a name: B.Sc." />
            <TextField label="Name" name="name" defaultValue={q?.name ?? ''} maxLength={120} required />
            <SelectField label="Family" name="family" defaultValue={q?.family ?? ''} disabled={used} required>
              <option value="">Choose one</option>
              {settings.families.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.name}
                </option>
              ))}
            </SelectField>
            <SelectField label="Award" name="award" defaultValue={q?.award ?? 'degree'} disabled={used}>
              {Object.entries(AWARDS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </SelectField>
          </div>
          <label className="uv-field">
            <span className="uv-field__label">Level labels, one per line, first year first</span>
            <textarea className="uv-field__input settings__levels" name="levels" rows={5} defaultValue={(q?.levels ?? []).join('\n')} required />
          </label>
          <fieldset className="task__choice">
            <legend className="uv-field__label">Regulators that accredit it</legend>
            {settings.regulators.map((g) => (
              <label key={g.key} className="pactions__check">
                <input type="checkbox" name="regulators" value={g.key} defaultChecked={q?.regulators.includes(g.key) ?? false} />
                {g.name}
              </label>
            ))}
          </fieldset>
          <label className="pactions__check">
            <input type="checkbox" name="offered" defaultChecked={q?.offered ?? false} />
            Offered by the institution
          </label>
          <ReasonField required={false} hint="Needed when you turn on “Offered”. Kept with the change." />
        </Frame>
      );
    }
    if (t.list === 'entry-modes') {
      const m = t.entry;
      return (
        <Frame
          title={m ? `Change ${m.name}` : `Add ${one}`}
          error={error}
          submit={m ? 'Save' : 'Add it'}
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const name = text(f, 'name');
            const body = { name, families: checked(f, 'families') as Family[], status: status(f) };
            void run(() => unwrap(client.PUT('/api/v1/catalogue/settings/entry-modes/{key}', { params: { path: { key: m?.key ?? keyOf(name) }, header: header(m?.version) }, body }))).then(saved(m));
          }}
        >
          <TextField label="Name" name="name" defaultValue={m?.name ?? ''} maxLength={80} required />
          <fieldset className="task__choice settings__families">
            <legend className="uv-field__label">For the families</legend>
            {settings.families.map((x) => (
              <label key={x.key} className="pactions__check">
                <input type="checkbox" name="families" value={x.key} defaultChecked={m?.families.includes(x.key) ?? false} />
                {x.name}
              </label>
            ))}
          </fieldset>
          {m ? (
            <label className="pactions__check">
              <input type="checkbox" name="archived" defaultChecked={m.status === 'ARCHIVED'} />
              Archived
            </label>
          ) : null}
        </Frame>
      );
    }
    if (t.list === 'teaching-subjects') {
      const s = t.entry;
      return (
        <Frame
          title={s ? `Change ${s.name}` : `Add ${one}`}
          error={error}
          submit={s ? 'Save' : 'Add it'}
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const name = text(f, 'name');
            const body = { name, code: text(f, 'code') || null, unitId: text(f, 'unitId'), status: status(f) };
            void run(() => unwrap(client.PUT('/api/v1/catalogue/settings/teaching-subjects/{key}', { params: { path: { key: s?.key ?? keyOf(name) }, header: header(s?.version) }, body }))).then(saved(s));
          }}
        >
          <div className="task__grid">
            <TextField label="Name" name="name" defaultValue={s?.name ?? ''} maxLength={80} required />
            <TextField label="Code (optional)" name="code" defaultValue={s?.code ?? ''} maxLength={40} />
            <SelectField label="Taught by" name="unitId" defaultValue={s?.unit.id ?? ''} required>
              <option value="">Choose a unit</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                  {u.code ? ` (${u.code})` : ''}
                </option>
              ))}
            </SelectField>
          </div>
          {s ? (
            <label className="pactions__check">
              <input type="checkbox" name="archived" defaultChecked={s.status === 'ARCHIVED'} />
              Archived
            </label>
          ) : null}
        </Frame>
      );
    }
    const x = t.entry;
    const list = t.list;
    return (
      <Frame
        title={x ? `Change ${x.name}` : `Add ${one}`}
        error={error}
        submit={x ? 'Save' : 'Add it'}
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={(f) => {
          const name = text(f, 'name');
          const body = { name, status: status(f) };
          const key = x?.key ?? keyOf(name);
          void run(() =>
            list === 'course-levels'
              ? unwrap(client.PUT('/api/v1/catalogue/settings/course-levels/{key}', { params: { path: { key }, header: header(x?.version) }, body }))
              : unwrap(client.PUT('/api/v1/catalogue/settings/course-tags/{key}', { params: { path: { key }, header: header(x?.version) }, body })),
          ).then(saved(x));
        }}
      >
        <TextField label="Name" name="name" defaultValue={x?.name ?? ''} maxLength={80} required />
        {x ? (
          <label className="pactions__check">
            <input type="checkbox" name="archived" defaultChecked={x.status === 'ARCHIVED'} />
            Archived
          </label>
        ) : null}
      </Frame>
    );
  };

  const card = (list: ListKey, rows: readonly { id: string; name: string; meta: string; archived: boolean; open: () => void }[]) => (
    <section key={list} className="uv-card pcard" aria-labelledby={`set-${list}`}>
      <div className="settings__head">
        <h2 id={`set-${list}`} className="pcard__title">
          {TITLES[list].title}
        </h2>
        {manage ? (
          <Button type="button" variant="quiet" onClick={() => open({ list, entry: null })}>
            <Plus size={18} />
            Add
          </Button>
        ) : null}
      </div>
      <p className="settings__why">{TITLES[list].why}</p>
      {task?.list === list ? form(task) : null}
      {rows.length === 0 ? (
        <p className="acc__none">None yet.</p>
      ) : (
        <ul className="plain-rows">
          {rows.map((r) => (
            <li key={r.id} className="plain-row plain-row--split" data-archived={r.archived || undefined}>
              <span className="plain-row__text">
                <span className="plain-row__main">
                  {r.name}
                  {r.archived ? <span className="acc__voided">Archived</span> : null}
                </span>
                {r.meta ? <span className="plain-row__meta">{r.meta}</span> : null}
              </span>
              {manage ? (
                <Button type="button" variant="plain" onClick={r.open} aria-label={`Change ${r.name}`}>
                  <Pencil size={18} />
                  Change
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  return (
    <div className="settings">
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      {card(
        'qualifications',
        settings.qualifications.map((q) => ({
          id: q.id,
          name: `${q.abbreviation} · ${q.name}`,
          meta: `${familyName.get(q.family) ?? q.family} · ${q.levels.join(', ')} · ${q.regulators.map((r) => r.toUpperCase()).join(', ')}${q.offered ? '' : ' · not offered'}${q.programmes ? ` · ${String(q.programmes)} programmes` : ''}`,
          archived: false,
          open: () => open({ list: 'qualifications', entry: q }),
        })),
      )}
      {card(
        'entry-modes',
        settings.entryModes.map((m) => ({ id: m.id, name: m.name, meta: m.families.map((f) => familyName.get(f) ?? f).join(', '), archived: m.status === 'ARCHIVED', open: () => open({ list: 'entry-modes', entry: m }) })),
      )}
      {card(
        'course-levels',
        settings.courseLevels.map((l) => ({ id: l.id, name: l.name, meta: '', archived: l.status === 'ARCHIVED', open: () => open({ list: 'course-levels', entry: l }) })),
      )}
      {card(
        'course-tags',
        settings.courseTags.map((l) => ({ id: l.id, name: l.name, meta: '', archived: l.status === 'ARCHIVED', open: () => open({ list: 'course-tags', entry: l }) })),
      )}
      {card(
        'teaching-subjects',
        settings.teachingSubjects.map((s) => ({ id: s.id, name: s.name, meta: `${s.unit.name}${s.code ? ` · ${s.code}` : ''}`, archived: s.status === 'ARCHIVED', open: () => open({ list: 'teaching-subjects', entry: s }) })),
      )}
    </div>
  );
}
