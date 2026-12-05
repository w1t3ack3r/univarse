'use client';

import { Button, Notice, Pencil, Plus } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, Frame, ReasonField, text, useAction } from '../forms';
import { StaffPicker } from '../StaffPicker';
import type { BodyView, Unit } from '../words';

type Member = BodyView['members'][number];

/** governance.body.manage (step-up): a new body. */
export function NewBody() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { pending, error, run } = useAction();
  const key = useRef(crypto.randomUUID());
  if (!open)
    return (
      <Button type="button" onClick={() => setOpen(true)}>
        <Plus size={20} />
        Add a body
      </Button>
    );
  return (
    <Frame
      title="Add a governance body"
      error={error}
      submit="Add the body"
      pending={pending}
      onCancel={() => setOpen(false)}
      onSubmit={(f) => {
        const fn = text(f, 'function');
        void run(() =>
          unwrap(
            client.POST('/api/v1/governance-bodies', {
              headers: { 'idempotency-key': key.current },
              body: { name: text(f, 'name'), kind: text(f, 'kind') as 'ACADEMIC', scope: text(f, 'scope') as 'INSTITUTION', ...(fn ? { function: fn as 'governing_body' } : {}) },
            }),
          ),
        ).then((r) => {
          if (r) router.push(`/workspace/staff/bodies/${r.id}`);
          else key.current = crypto.randomUUID();
        });
      }}
    >
      <TextField label="Name" name="name" maxLength={80} required />
      <div className="task__grid">
        <SelectField label="Kind" name="kind" defaultValue="ACADEMIC">
          <option value="ACADEMIC">Academic</option>
          <option value="ADMINISTRATIVE">Administrative</option>
          <option value="ASSEMBLY">Assembly</option>
        </SelectField>
        <SelectField label="Covers" name="scope" defaultValue="INSTITUTION">
          <option value="INSTITUTION">The whole institution</option>
          <option value="UNIT">One in each unit (a faculty board)</option>
        </SelectField>
        <SelectField label="Its role" name="function" defaultValue="">
          <option value="">None of these</option>
          <option value="governing_body">The governing body (Council)</option>
          <option value="academic_governing_body">The academic governing body (Senate)</option>
          <option value="executive_management">Executive management</option>
          <option value="unit_academic_board">A unit’s academic board</option>
        </SelectField>
      </div>
    </Frame>
  );
}

/** Add a member, rename, archive or restore. One task at a time; its submit is the page's lime. */
export function BodyActions({ body, etag, units }: { body: BodyView; etag: string; units: readonly Unit[] }) {
  const router = useRouter();
  const [task, setTask] = useState<'add' | 'rename' | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
  const key = useRef(crypto.randomUUID());
  const finish = (m: string) => {
    setTask(null);
    setDone(m);
    router.refresh();
  };
  const archive = (status: 'ACTIVE' | 'ARCHIVED') =>
    void run(() => unwrap(client.PATCH('/api/v1/governance-bodies/{id}', { params: { path: { id: body.id }, header: { 'If-Match': etag } }, body: { status } }))).then((r) => {
      if (r) finish(status === 'ARCHIVED' ? 'The body was archived.' : 'The body was restored.');
    });

  if (task === 'add')
    return (
      <Frame
        title={`Add a member to ${body.name}`}
        error={error}
        submit="Add the member"
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={(f) => {
          const staffId = text(f, 'staffId');
          if (!staffId) return;
          const endsOn = text(f, 'endsOn');
          const unitId = text(f, 'unitId');
          const reason = text(f, 'reason');
          void run(() =>
            unwrap(
              client.POST('/api/v1/governance-bodies/{id}/members', {
                params: { path: { id: body.id } },
                headers: { 'idempotency-key': key.current },
                body: {
                  staffId,
                  position: text(f, 'position') as 'MEMBER',
                  ...(unitId ? { unitId } : {}),
                  ...(f.get('exOfficio') === 'on' ? { exOfficio: true } : {}),
                  startsOn: text(f, 'startsOn'),
                  ...(endsOn ? { endsOn } : {}),
                  ...(reason ? { reason } : {}),
                },
              }),
            ),
          ).then((r) => {
            key.current = crypto.randomUUID();
            if (r) finish(`${r.staff.name} was added.`);
          });
        }}
      >
        <StaffPicker label="Who" />
        <div className="task__grid">
          <SelectField label="Position" name="position" defaultValue="MEMBER">
            <option value="MEMBER">Member</option>
            <option value="CHAIR">Chair</option>
            <option value="SECRETARY">Secretary</option>
          </SelectField>
          {body.scope === 'UNIT' ? (
            <SelectField label="Unit" name="unitId" defaultValue="" required>
              <option value="" disabled>
                Choose the unit
              </option>
              {[...units]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
            </SelectField>
          ) : null}
          <DayField label="From" name="startsOn" future />
          <DayField label="Last day (optional)" name="endsOn" future required={false} />
        </div>
        <label className="roll__check">
          <input type="checkbox" name="exOfficio" />
          Ex officio: a member by virtue of an office
        </label>
        <ReasonField required={false} />
      </Frame>
    );

  if (task === 'rename')
    return (
      <Frame
        title="Rename the body"
        error={error}
        submit="Save the name"
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={(f) =>
          void run(() => unwrap(client.PATCH('/api/v1/governance-bodies/{id}', { params: { path: { id: body.id }, header: { 'If-Match': etag } }, body: { name: text(f, 'name') } }))).then((r) => {
            if (r) finish('The body was renamed.');
          })
        }
      >
        <TextField label="Name" name="name" defaultValue={body.name} maxLength={80} required />
      </Frame>
    );

  return (
    <div className="person__actions">
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      {error ? <Notice requestId={error.requestId}>{error.message}</Notice> : null}
      <div className="person__buttons">
        {body.status === 'ACTIVE' ? (
          <Button
            type="button"
            onClick={() => {
              setError(null);
              setDone(null);
              setTask('add');
            }}
          >
            <Plus size={20} />
            Add a member
          </Button>
        ) : null}
        <Button type="button" variant="quiet" onClick={() => setTask('rename')}>
          <Pencil size={20} />
          Rename
        </Button>
        <Button type="button" variant="plain" pending={pending} onClick={() => archive(body.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE')}>
          {body.status === 'ACTIVE' ? 'Archive the body' : 'Restore the body'}
        </Button>
      </div>
    </div>
  );
}

/** End a membership, on a day, with a reason. */
export function EndMember({ bodyId, member }: { bodyId: string; member: Member }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { pending, error, run } = useAction();
  if (!open)
    return (
      <Button type="button" variant="plain" onClick={() => setOpen(true)} aria-label={`End ${member.staff.name}’s membership`}>
        End
      </Button>
    );
  return (
    <Frame
      title={`End ${member.staff.name}’s membership`}
      error={error}
      submit="End the membership"
      pending={pending}
      onCancel={() => setOpen(false)}
      onSubmit={(f) =>
        void run(() => unwrap(client.POST('/api/v1/governance-bodies/{id}/members/{memberId}/end', { params: { path: { id: bodyId, memberId: member.id } }, body: { lastDay: text(f, 'lastDay'), reason: text(f, 'reason') } }))).then((r) => {
          if (r) {
            setOpen(false);
            router.refresh();
          }
        })
      }
    >
      <DayField label="Last day" name="lastDay" future />
      <ReasonField />
    </Frame>
  );
}
