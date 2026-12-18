'use client';

import { Button, Notice } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, Frame, ReasonField, text, today, useAction } from '../../task';
import { creditUnits, sessionOn, sessionsAround, type Equivalence } from '../../courses/words';
import { currentSession, NO_SESSIONS, sessionsOffered, type InstitutionSessions } from '../../calendar/sessions';

type Task = 'approve' | 'reject' | 'withdraw' | 'end' | null;

/**
 * Q20: what this person may do with one equivalence, as the API says (`can`): decide someone else's proposal (approve,
 * with the academic body's decision, or turn it down), withdraw their own, or propose ending an approved one from a
 * session. Approving and turning down ask for step-up; the frame retries once after it. Every write sends its version.
 */
export function EquivalenceActions({ e, own = NO_SESSIONS }: { e: Equivalence; own?: InstitutionSessions }) {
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
  const params = { path: { id: e.id }, header: { 'If-Match': `"v${String(e.version)}"` } };
  const waiting = e.proposals.find((p) => p.status === 'PROPOSED');
  const ending = waiting?.kind === 'END';
  const gap = Math.abs(e.passedUnits - e.countsAsUnits);
  const later = sessionsOffered(own, sessionsAround(today(), 0, 4)).filter((s) => s > e.appliesFrom);
  if (!e.can.decide && !e.can.withdraw && !e.can.proposeEnd && !done) return null;

  return (
    <div className="pactions">
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      {task === null ? (
        <div className="pactions__menu" role="group" aria-label="Act on this equivalence">
          {e.can.decide ? (
            <>
              <Button type="button" onClick={() => open('approve')}>
                {ending ? 'Approve the end' : 'Approve it'}
              </Button>
              <Button type="button" variant="quiet" onClick={() => open('reject')}>
                Turn it down
              </Button>
            </>
          ) : null}
          {e.can.withdraw ? (
            <Button type="button" variant="quiet" onClick={() => open('withdraw')}>
              Withdraw your proposal
            </Button>
          ) : null}
          {e.can.proposeEnd ? (
            <Button type="button" variant="quiet" onClick={() => open('end')}>
              Propose ending it
            </Button>
          ) : null}
        </div>
      ) : null}

      {task === 'approve' ? (
        <Frame
          title={ending ? 'Approve ending it' : 'Approve this equivalence'}
          lede={
            ending
              ? `It stops applying from ${waiting.endsFrom ?? ''}. Record the academic body that decided.`
              : `Record the academic body that decided. UniVarse records that decision; it doesn’t replace it.${gap > 0 ? ` The sides differ by ${creditUnits(gap)}.` : ''}`
          }
          error={error}
          submit={ending ? 'Approve the end' : 'Approve it'}
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const reference = text(f, 'reference');
            void run(() => unwrap(client.POST('/api/v1/equivalences/{id}/approve', { params, body: { body: text(f, 'body'), decidedOn: text(f, 'decidedOn'), reference: reference || null } }))).then((r) => {
              if (r) finish(ending ? 'The end is approved.' : 'The equivalence is approved.');
            });
          }}
        >
          <div className="task__grid">
            <TextField label="Decided by" name="body" maxLength={120} required defaultValue="Senate" hint="The academic body: Senate, a board of studies…" />
            <DayField label="On" name="decidedOn" hint="The day it decided, not today’s unless it was today." />
            <TextField label="Its reference (optional)" name="reference" maxLength={120} hint="The minute or paper: SEN/2026/14." />
          </div>
        </Frame>
      ) : null}

      {task === 'reject' ? (
        <Frame
          title="Turn it down"
          lede="The proposer sees your reason. It can be proposed again."
          error={error}
          submit="Turn it down"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            void run(() => unwrap(client.POST('/api/v1/equivalences/{id}/reject', { params, body: { reason: text(f, 'reason') } }))).then((r) => {
              if (r) finish('It’s turned down.');
            });
          }}
        >
          <ReasonField hint="Why, for the proposer and the record." />
        </Frame>
      ) : null}

      {task === 'withdraw' ? (
        <Frame
          title="Withdraw your proposal"
          lede="Nobody decides it any more. You can propose it again."
          error={error}
          submit="Withdraw it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={() => {
            void run(() => unwrap(client.POST('/api/v1/equivalences/{id}/withdraw', { params }))).then((r) => {
              if (r) finish('Your proposal is withdrawn.');
            });
          }}
        >
          {null}
        </Frame>
      ) : null}

      {task === 'end' ? (
        <Frame
          title="Propose ending it"
          lede="It stays approved until someone else approves the end. Results before that session keep it."
          error={error}
          submit="Propose the end"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            void run(() => unwrap(client.POST('/api/v1/equivalences/{id}/propose-end', { params, body: { endsFrom: text(f, 'endsFrom'), reason: text(f, 'reason') } }))).then((r) => {
              if (r) finish('The end is proposed, for someone else to decide.');
            });
          }}
        >
          <div className="task__grid">
            <SelectField label="No longer applies from" name="endsFrom" defaultValue={later.find((s) => s > currentSession(own, sessionOn(today()))) ?? later[0] ?? ''} required>
              {later.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </SelectField>
          </div>
          <ReasonField />
        </Frame>
      ) : null}
    </div>
  );
}
