'use client';

import { Button, Mail, Notice, Pencil, Plus, Send } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, Frame, ReasonField, text, useAction } from '../forms';
import { inviteWords } from '../Roll';
import { type Catalogues, type StaffView, type Unit } from '../words';

type Task = 'invite' | 'email' | 'edit' | 'unit' | { end: { id: string; name: string } } | null;

const NONE = '';

/**
 * A manager's actions on a person (Q18): invite (step-up), change the email (applied, or held for a second person, Q10),
 * change the record from a day (a reason for a status, a rank or a number; step-up when the change needs it), and their
 * units. One task at a time; its submit is the page's one lime action. The API decides; the page shows its words.
 */
export function PersonActions({ view, catalogues, units }: { view: StaffView; catalogues: Catalogues | null; units: readonly Unit[] }) {
  const router = useRouter();
  const [task, setTask] = useState<Task>(null);
  const [done, setDone] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
  const account = view.account;
  const canInvite = account?.state === 'PENDING_ACTIVATION' && Boolean(view.email) && view.serviceState !== 'SEPARATED' && !account.heldEmailChange;
  const finish = (message: string) => {
    setTask(null);
    setDone(message);
    router.refresh();
  };
  const open = (t: Task) => {
    setError(null);
    setDone(null);
    setTask(t);
  };
  const ifMatch = `"v${String(view.version)}"`;

  if (task === 'invite') {
    return (
      <Frame
        title="Invite them to UniVarse"
        lede={`An email goes to ${view.email ?? 'their address'} with a link to set their password. You’ll confirm it’s you first.`}
        error={error}
        submit="Send the invitation"
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={() =>
          void run(() => unwrap(client.POST('/api/v1/staff/{id}/invite', { params: { path: { id: view.id } } }))).then((r) => {
            if (r) finish(inviteWords(r));
          })
        }
      >
        {null}
      </Frame>
    );
  }

  if (task === 'email') {
    return (
      <Frame
        title="Change their email"
        lede={
          account?.activated
            ? 'They’ve activated their account, so they change their own email from their account page.'
            : 'If their account carries authority, the change waits for a second person to approve it. Codes already sent stop working.'
        }
        error={error}
        submit="Change the email"
        pending={pending}
        disabled={account?.activated === true}
        onCancel={() => setTask(null)}
        onSubmit={(f) => {
          const email = text(f, 'email');
          const reason = text(f, 'reason');
          void run(() => unwrap(client.POST('/api/v1/staff/{id}/email', { params: { path: { id: view.id } }, body: { email: email === '' ? null : email, ...(reason ? { reason } : {}) } }))).then((r) => {
            if (r) finish(r.applied ? 'The email was changed.' : 'The change waits for a second person to approve it.');
          });
        }}
      >
        <TextField label="New email" name="email" type="email" autoComplete="off" defaultValue={view.email ?? ''} hint="Leave it empty to remove the email." />
        <ReasonField required={false} />
      </Frame>
    );
  }

  if (task === 'edit') {
    return <EditRecord view={view} catalogues={catalogues} ifMatch={ifMatch} onCancel={() => setTask(null)} onDone={finish} />;
  }

  if (task === 'unit') {
    return (
      <Frame
        title="Add a unit"
        lede="A second unit is a joint appointment. Making it the primary unit ends the old one, unless you keep it as joint."
        error={error}
        submit="Add the unit"
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={(f) => {
          const unitId = text(f, 'unitId');
          if (!unitId) return;
          const reason = text(f, 'reason');
          const primary = f.get('primary') === 'on';
          void run(() =>
            unwrap(
              client.POST('/api/v1/staff/{id}/units', {
                params: { path: { id: view.id } },
                body: { unitId, primary, ...(primary ? { keepOldAsJoint: f.get('keep') === 'on' } : {}), startsOn: text(f, 'startsOn'), ...(reason ? { reason } : {}) },
              }),
            ),
          ).then((r) => {
            if (r) finish('The unit was added.');
          });
        }}
      >
        <SelectField label="Unit" name="unitId" required defaultValue="">
          <option value="" disabled>
            Choose a unit
          </option>
          {units
            .filter((u) => !view.units.some((x) => x.unit.id === u.id))
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
                {u.code ? ` (${u.code})` : ''}
              </option>
            ))}
        </SelectField>
        <label className="roll__check">
          <input type="checkbox" name="primary" />
          Make it their primary unit
        </label>
        <label className="roll__check">
          <input type="checkbox" name="keep" />
          If so, keep the old primary unit as a joint one
        </label>
        <DayField label="From" name="startsOn" hint="Today, or the day it really started." />
        <ReasonField required={false} />
      </Frame>
    );
  }

  if (task && typeof task === 'object') {
    const unit = task.end;
    return (
      <Frame
        title={`End the joint appointment in ${unit.name}`}
        lede="Roles held on that unit end with it."
        error={error}
        submit="End it"
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={(f) =>
          void run(() => unwrap(client.POST('/api/v1/staff/{id}/units/{unitId}/end', { params: { path: { id: view.id, unitId: unit.id } }, body: { endsOn: text(f, 'endsOn'), reason: text(f, 'reason') } }))).then((r) => {
            if (r) finish(`They’re no longer in ${unit.name}.`);
          })
        }
      >
        <DayField label="Their first day no longer in it" name="endsOn" hint="Today, or the day it really happened." />
        <ReasonField />
      </Frame>
    );
  }

  return (
    <div className="person__actions">
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      <div className="person__buttons">
        {canInvite ? (
          <Button type="button" onClick={() => open('invite')}>
            <Send size={20} />
            {account.invitedAt ? 'Invite again' : 'Invite'}
          </Button>
        ) : null}
        <Button type="button" variant="quiet" onClick={() => open('edit')}>
          <Pencil size={20} />
          Change the record
        </Button>
        <Button type="button" variant="quiet" onClick={() => open('email')}>
          <Mail size={20} />
          Change the email
        </Button>
        {units.length ? (
          <Button type="button" variant="quiet" onClick={() => open('unit')}>
            <Plus size={20} />
            Add a unit
          </Button>
        ) : null}
        {view.units
          .filter((u) => !u.primary)
          .map((u) => (
            <Button key={u.unit.id} type="button" variant="plain" onClick={() => open({ end: { id: u.unit.id, name: u.unit.name } })}>
              End the joint appointment in {u.unit.name}
            </Button>
          ))}
      </div>
    </div>
  );
}

/** Q7: the record changes from a day, today or earlier; a status, a rank or a number change needs a reason. */
function EditRecord({ view, catalogues, ifMatch, onCancel, onDone }: { view: StaffView; catalogues: Catalogues | null; ifMatch: string; onCancel: () => void; onDone: (m: string) => void }) {
  const { pending, error, run } = useAction();
  const active = <T extends { status: string }>(xs: readonly T[] | undefined) => (xs ?? []).filter((x) => x.status === 'ACTIVE');
  const ranks = (catalogues?.cadres ?? []).flatMap((c) => active(c.ranks).map((r) => ({ ...r, cadre: c.name })));
  const sel = (name: string, label: string, current: string | null | undefined, options: readonly { id: string; name: string }[], nullable = true) => (
    <SelectField label={label} name={name} defaultValue={current ?? NONE}>
      {nullable ? <option value={NONE}>Not set</option> : null}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </SelectField>
  );
  return (
    <Frame
      title="Change the record"
      lede="Only what you change is recorded, from the day you give, with the reason. A status, a rank or a staff number needs a reason."
      error={error}
      submit="Save the changes"
      pending={pending}
      onCancel={onCancel}
      onSubmit={(f) => {
        const body: Record<string, unknown> = {};
        const str = (k: 'title' | 'surname' | 'firstName' | 'otherNames' | 'phone', cur: string | null | undefined, nullable: boolean) => {
          const v = text(f, k);
          if (v === (cur ?? '')) return;
          body[k] = v === '' && nullable ? null : v;
        };
        str('title', view.title, true);
        str('surname', view.surname, false);
        str('firstName', view.firstName, false);
        str('otherNames', view.otherNames, true);
        str('phone', view.phone, true);
        const ref = (k: string, cur: string | null | undefined, nullable = true) => {
          const v = text(f, k);
          if (v === (cur ?? NONE)) return;
          body[k] = v === NONE && nullable ? null : v;
        };
        ref('categoryId', view.category?.id);
        ref('cadreId', view.cadre?.id);
        ref('rankId', view.rank?.id);
        ref('gradeId', view.grade?.id);
        ref('employmentTypeId', view.employmentType?.id);
        ref('statusId', view.status?.id, false);
        const number = text(f, 'staffNumber');
        if (number && number !== view.staffNumber) body.staffNumber = number;
        if (Object.keys(body).length === 0) {
          onCancel();
          return;
        }
        const reason = text(f, 'reason');
        body.effectiveOn = text(f, 'effectiveOn');
        if (reason) body.reason = reason;
        if (f.get('correction') === 'on') body.correction = true;
        void run(() => unwrap(client.PATCH('/api/v1/staff/{id}', { params: { path: { id: view.id }, header: { 'If-Match': ifMatch } }, body: body as never }))).then((r) => {
          if (r) onDone('The record was changed.');
        });
      }}
    >
      <div className="task__grid">
        <TextField label="Title" name="title" defaultValue={view.title ?? ''} maxLength={30} />
        <TextField label="Surname" name="surname" defaultValue={view.surname} maxLength={80} required />
        <TextField label="First name" name="firstName" defaultValue={view.firstName} maxLength={80} required />
        <TextField label="Other names" name="otherNames" defaultValue={view.otherNames ?? ''} maxLength={120} />
        <TextField label="Phone" name="phone" type="tel" defaultValue={view.phone ?? ''} hint="With the country code, like +2348031234567." />
        {catalogues ? (
          <>
            {sel('categoryId', 'Category', view.category?.id, active(catalogues.categories))}
            {sel('cadreId', 'Cadre', view.cadre?.id, active(catalogues.cadres))}
            {sel(
              'rankId',
              'Rank',
              view.rank?.id,
              ranks.map((r) => ({ id: r.id, name: `${r.name} (${r.cadre})` })),
            )}
            {sel('gradeId', 'Grade', view.grade?.id, active(catalogues.grades))}
            {sel('employmentTypeId', 'Employment', view.employmentType?.id, active(catalogues.employmentTypes))}
            {sel('statusId', 'Status', view.status?.id, active(catalogues.employmentStatuses), false)}
          </>
        ) : null}
        <TextField label="Staff number" name="staffNumber" defaultValue={view.staffNumber} maxLength={40} hint="Change it only to correct a mistake. It’s never reused." />
      </div>
      <DayField label="Takes effect" name="effectiveOn" hint="Today, or the day it really happened. Never a later day." />
      <label className="roll__check">
        <input type="checkbox" name="correction" />
        This corrects a mistaken record
      </label>
      <ReasonField required={false} hint="Needed for a status, a rank or a staff-number change." />
    </Frame>
  );
}
