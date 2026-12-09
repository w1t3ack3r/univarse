'use client';

import { Button, Notice, Plus } from '@univarse/ui';
import { SelectField, TextAreaField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, Frame, ReasonField, text, useAction } from '../../task';
import { MOVES, STATUSES, STUDY_MODES, type Programme, type Settings } from '../words';

type Task = 'facts' | 'routes' | 'status' | 'owner' | 'code' | 'participants' | 'options' | 'progressions' | null;
export interface UnitChoice {
  id: string;
  name: string;
  code: string | null;
}
const n = (f: FormData, k: string) => {
  const v = text(f, k);
  return v === '' ? undefined : Number(v);
};
const optional = (f: FormData, k: string) => {
  const v = text(f, k);
  return v === '' ? null : v;
};

/**
 * A manager's changes to one programme (Q5 to Q13): quiet buttons under the header, each opening one task frame whose
 * submit is the page's one lime action. Every write sends the version it was read at (If-Match); the owner, the status
 * and a locked code ask for step-up (the frame retries once after it). The API decides each one on the programme.
 */
export function ProgrammeActions({
  p,
  settings,
  units,
  hnd,
}: {
  p: Programme;
  settings: Settings | null;
  units: readonly UnitChoice[];
  hnd: readonly { id: string; name: string; code: string | null; abbreviation: string }[];
}) {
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
  const ifMatch = { 'If-Match': `"v${String(p.version)}"` };
  const path = { id: p.id };
  const family = p.qualification.family;
  const modes = (settings?.entryModes ?? []).filter((m) => m.status === 'ACTIVE' && m.families.includes(family));
  const nce = family === 'nce';
  const subjects = (settings?.teachingSubjects ?? []).filter((s) => s.status === 'ACTIVE');

  return (
    <div className="pactions">
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      {task === null ? (
        <div className="pactions__menu" role="group" aria-label="Change this programme">
          <Button type="button" variant="quiet" onClick={() => open('facts')}>
            Edit the facts
          </Button>
          <Button type="button" variant="quiet" onClick={() => open('routes')}>
            Entry routes
          </Button>
          {p.moves.length > 0 ? (
            <Button type="button" variant="quiet" onClick={() => open('status')}>
              Change the status
            </Button>
          ) : null}
          <Button type="button" variant="quiet" onClick={() => open('owner')}>
            Change the owner
          </Button>
          <Button type="button" variant="quiet" onClick={() => open('participants')}>
            Participating units
          </Button>
          <Button type="button" variant="quiet" onClick={() => open('options')}>
            {nce ? 'Subject combinations' : 'Options'}
          </Button>
          {family === 'nd' ? (
            <Button type="button" variant="quiet" onClick={() => open('progressions')}>
              Leads to an HND
            </Button>
          ) : null}
          {p.codeLocked ? (
            <Button type="button" variant="quiet" onClick={() => open('code')}>
              Change the code
            </Button>
          ) : null}
        </div>
      ) : null}

      {task === 'facts' ? (
        <Frame
          title="Edit the facts"
          lede="What a change says takes effect from the day you give, and is kept in the history."
          error={error}
          submit="Save the changes"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const body = {
              name: text(f, 'name'),
              description: optional(f, 'description'),
              ...(p.codeLocked ? {} : { code: optional(f, 'code') }),
              ...(n(f, 'normalSemesters') === undefined ? {} : { normalSemesters: n(f, 'normalSemesters') as number }),
              ...(n(f, 'minSemesters') === undefined ? {} : { minSemesters: n(f, 'minSemesters') as number }),
              ...(n(f, 'maxSemesters') === undefined ? {} : { maxSemesters: n(f, 'maxSemesters') as number }),
              graduationUnits: n(f, 'graduationUnits') ?? null,
              firstSession: optional(f, 'firstSession'),
              ...(p.status === 'PLANNED' ? { studyMode: text(f, 'studyMode') as keyof typeof STUDY_MODES } : {}),
              effectiveFrom: text(f, 'effectiveFrom'),
              ...(text(f, 'reason') ? { reason: text(f, 'reason') } : {}),
            };
            void run(() => unwrap(client.PATCH('/api/v1/programmes/{id}', { params: { path, header: ifMatch }, body }))).then((r) => {
              if (r) finish('The programme is saved.');
            });
          }}
        >
          <div className="task__grid">
            <TextField label="Name" name="name" defaultValue={p.name} maxLength={160} required hint={`Without the award: the ${p.qualification.abbreviation} is shown with it.`} />
            {p.codeLocked ? null : <TextField label="Code" name="code" defaultValue={p.code ?? ''} maxLength={20} hint={p.code === null && p.suggestedCode ? `Suggested: ${p.suggestedCode}. Letters, digits and hyphens; needed before it’s active.` : 'Letters, digits and hyphens. Needed before it’s active.'} />}
            {p.status === 'PLANNED' ? (
              <SelectField label="Study mode" name="studyMode" defaultValue={p.studyMode}>
                {Object.entries(STUDY_MODES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <TextField label="Normal duration, in semesters" name="normalSemesters" type="number" min={1} max={60} defaultValue={String(p.normalSemesters)} required />
            <TextField label="Shortest, in semesters" name="minSemesters" type="number" min={1} max={60} defaultValue={String(p.minSemesters)} />
            <TextField label="Longest, in semesters" name="maxSemesters" type="number" min={1} max={60} defaultValue={String(p.maxSemesters)} />
            <TextField label="Units to graduate" name="graduationUnits" type="number" min={1} max={999} defaultValue={p.graduationUnits === null ? '' : String(p.graduationUnits)} />
            <TextField label="First session" name="firstSession" defaultValue={p.firstSession ?? ''} maxLength={20} hint="Two years: 2025/2026." />
            <DayField label="Takes effect" name="effectiveFrom" />
          </div>
          <TextAreaField label="Description (optional)" name="description" rows={3} maxLength={2000} defaultValue={p.description ?? ''} />
          <ReasonField required={false} />
        </Frame>
      ) : null}

      {task === 'routes' ? <Routes p={p} modes={modes} pending={pending} error={error} onCancel={() => setTask(null)} run={run} finish={finish} /> : null}

      {task === 'status' ? (
        <Frame
          title="Change the status"
          lede={p.moves.includes('ACTIVE') ? 'Active needs a code, an offered qualification, an active owner and at least one entry route.' : undefined}
          error={error}
          submit="Change it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const chosen = text(f, 'status');
            if (!chosen) return;
            const status = chosen as keyof typeof STATUSES;
            void run(() =>
              unwrap(client.POST('/api/v1/programmes/{id}/status', { params: { path, header: ifMatch }, body: { status, effectiveFrom: text(f, 'effectiveFrom'), reason: text(f, 'reason') } })),
            ).then((r) => {
              if (r) finish(`It’s ${STATUSES[status].toLowerCase()} now.`);
            });
          }}
        >
          <fieldset className="task__choice">
            <legend className="uv-field__label">Now {STATUSES[p.status].toLowerCase()}. Move it to</legend>
            {p.moves.map((m, i) => (
              <label key={m} className="pactions__radio">
                <input type="radio" name="status" value={m} defaultChecked={i === 0} />
                {MOVES[m]}
              </label>
            ))}
          </fieldset>
          <DayField label="Takes effect" name="effectiveFrom" />
          <ReasonField />
        </Frame>
      ) : null}

      {task === 'owner' ? (
        <Frame
          title="Change the owner"
          lede="Its new owner’s head can see and act on it at once; the old one’s can’t."
          error={error}
          submit="Change the owner"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const ownerId = text(f, 'ownerId');
            if (!ownerId) return;
            void run(() => unwrap(client.POST('/api/v1/programmes/{id}/owner', { params: { path, header: ifMatch }, body: { ownerId, effectiveFrom: text(f, 'effectiveFrom'), reason: text(f, 'reason') } }))).then(
              (r) => {
                if (r) finish(`It’s owned by ${r.owner.name} now.`);
              },
            );
          }}
        >
          <div className="task__grid">
            <SelectField label="New owner" name="ownerId" defaultValue="" required>
              <option value="">Choose a unit</option>
              {units
                .filter((u) => u.id !== p.owner.id)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                    {u.code ? ` (${u.code})` : ''}
                  </option>
                ))}
            </SelectField>
            <DayField label="Takes effect" name="effectiveFrom" />
          </div>
          <ReasonField />
        </Frame>
      ) : null}

      {task === 'code' ? (
        <Frame
          title="Change the code"
          lede="Its code is locked: an issued identifier carries it. The old code stays used, and can’t be given to another programme."
          error={error}
          submit="Change the code"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            void run(() =>
              unwrap(client.POST('/api/v1/programmes/{id}/code', { params: { path, header: ifMatch }, body: { code: text(f, 'code'), effectiveFrom: text(f, 'effectiveFrom'), reason: text(f, 'reason') } })),
            ).then((r) => {
              if (r) finish(`Its code is ${r.code ?? ''} now.`);
            });
          }}
        >
          <div className="task__grid">
            <TextField label="New code" name="code" maxLength={20} required />
            <DayField label="Takes effect" name="effectiveFrom" />
          </div>
          <ReasonField />
        </Frame>
      ) : null}

      {task === 'participants' ? <Participants p={p} units={units} pending={pending} error={error} onCancel={() => setTask(null)} run={run} finish={finish} /> : null}
      {task === 'options' ? <Options p={p} nce={nce} subjects={subjects} pending={pending} error={error} onCancel={() => setTask(null)} run={run} finish={finish} /> : null}
      {task === 'progressions' ? <Progressions p={p} hnd={hnd} pending={pending} error={error} onCancel={() => setTask(null)} run={run} finish={finish} /> : null}
    </div>
  );
}

interface Sub {
  p: Programme;
  pending: boolean;
  error: ReturnType<typeof useAction>['error'];
  onCancel: () => void;
  run: ReturnType<typeof useAction>['run'];
  finish: (m: string) => void;
}

/** Q9: each route is a mode of the qualification's family, at a level it has; what's left from there unless given. */
function Routes({ p, modes, pending, error, onCancel, run, finish }: Sub & { modes: readonly { id: string; name: string }[] }) {
  const [rows, setRows] = useState(p.entryRoutes.map((r) => ({ k: crypto.randomUUID(), modeId: r.entryMode.id, level: String(r.entryLevel), semesters: String(r.durationSemesters) })));
  const set = (k: string, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r) => (r.k === k ? { ...r, ...patch } : r)));
  return (
    <Frame
      title="Entry routes"
      lede="Where each way in arrives, and how long it takes from there. Leave the duration empty for what’s left of the programme."
      error={error}
      submit="Save the routes"
      pending={pending}
      onCancel={onCancel}
      disabled={rows.some((r) => !r.modeId)}
      onSubmit={(f) => {
        const routes = rows.map((r) => ({ entryModeId: r.modeId, entryLevel: Number(r.level), ...(r.semesters ? { durationSemesters: Number(r.semesters) } : {}) }));
        void run(() =>
          unwrap(
            client.PUT('/api/v1/programmes/{id}/entry-routes', {
              params: { path: { id: p.id }, header: { 'If-Match': `"v${String(p.version)}"` } },
              body: { routes, effectiveFrom: text(f, 'effectiveFrom'), ...(text(f, 'reason') ? { reason: text(f, 'reason') } : {}) },
            }),
          ),
        ).then((r) => {
          if (r) finish(r.entryRoutes.length === 1 ? 'The entry route is saved.' : `${String(r.entryRoutes.length)} entry routes are saved.`);
        });
      }}
    >
      {rows.length === 0 ? <p className="task__lede">No routes yet.</p> : null}
      <ul className="prow-list">
        {rows.map((r, i) => (
          <li key={r.k} className="prow">
            <SelectField label={`Route ${String(i + 1)}: entry mode`} value={r.modeId} onChange={(e) => set(r.k, { modeId: e.target.value })} required>
              <option value="">Choose one</option>
              {modes.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </SelectField>
            <SelectField label="Arrives at" value={r.level} onChange={(e) => set(r.k, { level: e.target.value })}>
              {p.levels.map((l, j) => (
                <option key={l} value={String(j + 1)}>
                  {l}
                </option>
              ))}
            </SelectField>
            <TextField label="Semesters from there" type="number" min={1} max={60} value={r.semesters} onChange={(e) => set(r.k, { semesters: e.target.value })} />
            <Button type="button" variant="plain" onClick={() => setRows((rs) => rs.filter((x) => x.k !== r.k))}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <Button type="button" variant="quiet" onClick={() => setRows((rs) => [...rs, { k: crypto.randomUUID(), modeId: '', level: '1', semesters: '' }])}>
        <Plus size={18} />
        Add a route
      </Button>
      <DayField label="Takes effect" name="effectiveFrom" />
      <ReasonField required={false} />
    </Frame>
  );
}

/** Q3: participating units teach in it; they don't own it, and their heads don't reach it. */
function Participants({ p, units, pending, error, onCancel, run, finish }: Sub & { units: readonly UnitChoice[] }) {
  const [chosen, setChosen] = useState(new Set(p.participants.map((u) => u.id)));
  const [find, setFind] = useState('');
  // Every chosen unit stays shown (so it can be unticked); only the other matches are capped.
  const others = units.filter((u) => u.id !== p.owner.id && !chosen.has(u.id));
  const term = find.trim().toLowerCase();
  const shown = [...units.filter((u) => chosen.has(u.id)), ...others.filter((u) => `${u.name} ${u.code ?? ''}`.toLowerCase().includes(term)).slice(0, 40)];
  return (
    <Frame
      title="Participating units"
      lede={`Units that teach in it besides ${p.owner.name}. They don’t own it.`}
      error={error}
      submit="Save the units"
      pending={pending}
      onCancel={onCancel}
      onSubmit={(f) => {
        void run(() =>
          unwrap(
            client.PUT('/api/v1/programmes/{id}/participants', {
              params: { path: { id: p.id }, header: { 'If-Match': `"v${String(p.version)}"` } },
              body: { unitIds: [...chosen], effectiveFrom: text(f, 'effectiveFrom'), ...(text(f, 'reason') ? { reason: text(f, 'reason') } : {}) },
            }),
          ),
        ).then((r) => {
          if (r) finish(r.participants.length === 0 ? 'No other unit takes part now.' : `${String(r.participants.length)} units take part.`);
        });
      }}
    >
      <TextField label="Find a unit" value={find} onChange={(e) => setFind(e.target.value)} autoComplete="off" />
      <fieldset className="task__choice pactions__checks">
        <legend className="uv-visually-hidden">Units</legend>
        {shown.map((u) => (
          <label key={u.id} className="pactions__check">
            <input
              type="checkbox"
              checked={chosen.has(u.id)}
              onChange={(e) =>
                setChosen((c) => {
                  const next = new Set(c);
                  if (e.target.checked) next.add(u.id);
                  else next.delete(u.id);
                  return next;
                })
              }
            />
            {u.name}
            {u.code ? ` (${u.code})` : ''}
          </label>
        ))}
      </fieldset>
      <DayField label="Takes effect" name="effectiveFrom" />
      <ReasonField required={false} />
    </Frame>
  );
}

/** Q12: an NCE programme takes combinations of two teaching subjects; any other takes named options. Never deleted. */
function Options({ p, nce, subjects, pending, error, onCancel, run, finish }: Sub & { nce: boolean; subjects: readonly { id: string; name: string }[] }) {
  type Row = { k: string; id?: string; name: string; code: string; first: string; second: string; doubleMajor: boolean; archived: boolean; fixed: boolean };
  const [rows, setRows] = useState<Row[]>(
    p.options.map((o) => ({ k: o.id, id: o.id, name: o.name ?? '', code: o.code ?? '', first: o.firstSubject?.id ?? '', second: o.secondSubject?.id ?? '', doubleMajor: o.doubleMajor, archived: o.status === 'ARCHIVED', fixed: true })),
  );
  const set = (k: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.k === k ? { ...r, ...patch } : r)));
  return (
    <Frame
      title={nce ? 'Subject combinations' : 'Options'}
      lede={nce ? 'Two teaching subjects each, or one as a double major. A combination’s subjects never change: another pair is another combination.' : 'Named options within the programme. One taken out is archived, never deleted.'}
      error={error}
      submit="Save them"
      pending={pending}
      onCancel={onCancel}
      onSubmit={(f) => {
        const options = rows.map((r) => ({
          ...(r.id ? { id: r.id } : {}),
          ...(nce ? (r.id ? {} : { firstSubjectId: r.first || null, secondSubjectId: r.doubleMajor ? null : r.second || null, doubleMajor: r.doubleMajor }) : { name: r.name || null, code: r.code || null }),
          status: r.archived ? ('ARCHIVED' as const) : ('ACTIVE' as const),
        }));
        void run(() =>
          unwrap(
            client.PUT('/api/v1/programmes/{id}/options', {
              params: { path: { id: p.id }, header: { 'If-Match': `"v${String(p.version)}"` } },
              body: { options, effectiveFrom: text(f, 'effectiveFrom'), ...(text(f, 'reason') ? { reason: text(f, 'reason') } : {}) },
            }),
          ),
        ).then((r) => {
          if (r) finish('Saved.');
        });
      }}
    >
      <ul className="prow-list">
        {rows.map((r, i) => (
          <li key={r.k} className="prow" data-archived={r.archived || undefined}>
            {nce ? (
              <>
                <SelectField label={`Combination ${String(i + 1)}: first subject`} value={r.first} disabled={r.fixed} onChange={(e) => set(r.k, { first: e.target.value })}>
                  <option value="">Choose one</option>
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </SelectField>
                <SelectField label="Second subject" value={r.second} disabled={r.fixed || r.doubleMajor} onChange={(e) => set(r.k, { second: e.target.value })}>
                  <option value="">None</option>
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </SelectField>
                <label className="pactions__check">
                  <input type="checkbox" checked={r.doubleMajor} disabled={r.fixed} onChange={(e) => set(r.k, { doubleMajor: e.target.checked })} />
                  Double major
                </label>
              </>
            ) : (
              <>
                <TextField label={`Option ${String(i + 1)}: name`} value={r.name} maxLength={120} onChange={(e) => set(r.k, { name: e.target.value })} />
                <TextField label="Code (optional)" value={r.code} maxLength={12} onChange={(e) => set(r.k, { code: e.target.value })} />
              </>
            )}
            <label className="pactions__check">
              <input type="checkbox" checked={r.archived} onChange={(e) => set(r.k, { archived: e.target.checked })} />
              Archived
            </label>
          </li>
        ))}
      </ul>
      <Button type="button" variant="quiet" onClick={() => setRows((rs) => [...rs, { k: crypto.randomUUID(), name: '', code: '', first: '', second: '', doubleMajor: false, archived: false, fixed: false }])}>
        <Plus size={18} />
        {nce ? 'Add a combination' : 'Add an option'}
      </Button>
      <DayField label="Takes effect" name="effectiveFrom" />
      <ReasonField required={false} />
    </Frame>
  );
}

/** Q13: only an ND programme leads to an HND one. It's a link between two programmes, never a level of this one. */
function Progressions({ p, hnd, pending, error, onCancel, run, finish }: Sub & { hnd: readonly { id: string; name: string; code: string | null; abbreviation: string }[] }) {
  const [rows, setRows] = useState(p.leadsTo.map((l) => ({ k: l.programme.id, id: l.programme.id, conditions: l.conditions ?? '' })));
  const set = (k: string, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r) => (r.k === k ? { ...r, ...patch } : r)));
  return (
    <Frame
      title="Leads to an HND"
      lede="The HND programmes a graduate of this ND may go on to, with any conditions."
      error={error}
      submit="Save the links"
      pending={pending}
      onCancel={onCancel}
      disabled={rows.some((r) => !r.id)}
      onSubmit={(f) => {
        void run(() =>
          unwrap(
            client.PUT('/api/v1/programmes/{id}/progressions', {
              params: { path: { id: p.id }, header: { 'If-Match': `"v${String(p.version)}"` } },
              body: { leadsTo: rows.map((r) => ({ programmeId: r.id, conditions: r.conditions.trim() || null })), effectiveFrom: text(f, 'effectiveFrom'), ...(text(f, 'reason') ? { reason: text(f, 'reason') } : {}) },
            }),
          ),
        ).then((r) => {
          if (r) finish('The links are saved.');
        });
      }}
    >
      <ul className="prow-list">
        {rows.map((r, i) => (
          <li key={r.k} className="prow">
            <SelectField label={`HND ${String(i + 1)}`} value={r.id} onChange={(e) => set(r.k, { id: e.target.value })} required>
              <option value="">Choose a programme</option>
              {hnd.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.abbreviation} {h.name}
                  {h.code ? ` (${h.code})` : ''}
                </option>
              ))}
            </SelectField>
            <TextField label="Conditions (optional)" value={r.conditions} maxLength={2000} onChange={(e) => set(r.k, { conditions: e.target.value })} />
            <Button type="button" variant="plain" onClick={() => setRows((rs) => rs.filter((x) => x.k !== r.k))}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <Button type="button" variant="quiet" onClick={() => setRows((rs) => [...rs, { k: crypto.randomUUID(), id: '', conditions: '' }])}>
        <Plus size={18} />
        Add an HND
      </Button>
      <DayField label="Takes effect" name="effectiveFrom" />
      <ReasonField required={false} />
    </Frame>
  );
}
