'use client';

import { Button, Notice } from '@univarse/ui';
import { SelectField, TextAreaField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, Frame, ReasonField, text, useAction } from '../../task';
import { StandingChip } from '../Standing';
import { day, DECISIONS, instant, type AccreditationRecord, type Decision, type Standing } from '../words';

const optional = (f: FormData, k: string) => {
  const v = text(f, k);
  return v === '' ? null : v;
};

/**
 * Q14 (T47): each regulator's standing, worked out for today, and the records it comes from. A record is never edited:
 * a mistake is voided once, with a reason, and the next decision recorded. Who recorded or voided one shows only to
 * those who may record (Q24); the API leaves it out otherwise.
 */
export function Accreditation({
  programmeId,
  standings,
  records,
  canManage,
  regulators,
}: {
  programmeId: string;
  standings: readonly Standing[];
  records: readonly AccreditationRecord[];
  canManage: boolean;
  regulators: readonly { key: string; name: string }[];
}) {
  const router = useRouter();
  const [task, setTask] = useState<{ kind: 'record' } | { kind: 'void'; record: AccreditationRecord } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
  const key = useRef(crypto.randomUUID());
  const [decision, setDecision] = useState<Decision>('FULL');
  const open = (t: NonNullable<typeof task>) => {
    setError(null);
    setDone(null);
    setTask(t);
  };
  const finish = (m: string) => {
    setTask(null);
    setDone(m);
    key.current = crypto.randomUUID();
    router.refresh();
  };
  const ends = decision === 'FULL' || decision === 'INTERIM' || decision === 'APPROVED_TO_RUN';

  return (
    <div className="acc">
      <div className="acc__standings">
        {standings.map((s) => (
          <div key={s.regulator} className="acc__standing">
            <span className="acc__regulator">{s.name}</span>
            <StandingChip s={s} withName={false} />
            {s.validTo && s.standing !== 'NONE_RECORDED' ? <span className="acc__until">{s.standing === 'EXPIRED' ? `Ended ${day(s.validTo)}` : `Until ${day(s.validTo)}`}</span> : null}
          </div>
        ))}
      </div>

      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}

      {records.length > 0 ? (
        <details className="acc__records">
          <summary>
            {records.length === 1 ? 'The record' : `The ${String(records.length)} records`}, newest first
          </summary>
          <ul className="plain-rows">
            {records.map((r) => (
              <li key={r.id} className="plain-row plain-row--split" data-voided={r.voidedAt ? '' : undefined}>
                <span className="plain-row__text">
                  <span className="plain-row__main">
                    {r.regulator.toUpperCase()}: {DECISIONS[r.decision]}
                    {r.voidedAt ? <span className="acc__voided">Voided</span> : null}
                  </span>
                  <span className="plain-row__meta">
                    Decided {day(r.decidedOn)}
                    {r.validFrom || r.validTo ? ` · valid ${r.validFrom ? day(r.validFrom) : ''} to ${r.validTo ? day(r.validTo) : 'no end'}` : ''}
                    {r.reviewOn ? ` · review ${day(r.reviewOn)}` : ''}
                    {r.reference ? ` · ref. ${r.reference}` : ''}
                  </span>
                  {r.conditions ? <span className="plain-row__meta">Conditions: {r.conditions}</span> : null}
                  {r.recordedBy ? (
                    <span className="plain-row__meta">
                      Recorded by {r.recordedBy.displayName}, {instant(r.recordedAt)}
                    </span>
                  ) : null}
                  {r.voidedAt && r.voidedBy ? (
                    <span className="plain-row__meta">
                      Voided by {r.voidedBy.displayName}: {r.voidReason}
                    </span>
                  ) : null}
                </span>
                {canManage && !r.voidedAt ? (
                  <Button type="button" variant="plain" onClick={() => open({ kind: 'void', record: r })}>
                    Void it
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <p className="acc__none">Nothing recorded yet.</p>
      )}

      {canManage && task === null ? (
        <Button type="button" variant="quiet" onClick={() => open({ kind: 'record' })}>
          Record a decision
        </Button>
      ) : null}

      {task?.kind === 'record' ? (
        <Frame
          title="Record a decision"
          lede="As the regulator decided it. It can’t be edited later, only voided."
          error={error}
          submit="Record it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const body = {
              programmeId,
              regulator: text(f, 'regulator') as 'nuc' | 'nbte' | 'ncce',
              decision,
              decidedOn: text(f, 'decidedOn'),
              reference: optional(f, 'reference'),
              validFrom: optional(f, 'validFrom'),
              validTo: ends ? optional(f, 'validTo') : null,
              reviewOn: optional(f, 'reviewOn'),
              conditions: optional(f, 'conditions'),
            };
            void run(() => unwrap(client.POST('/api/v1/accreditation', { headers: { 'idempotency-key': key.current }, body }))).then((r) => {
              if (r) finish(`${DECISIONS[r.decision]} from ${r.regulator.toUpperCase()} is recorded.`);
            });
          }}
        >
          <div className="task__grid">
            <SelectField label="Regulator" name="regulator" defaultValue={regulators[0]?.key ?? ''} required>
              {regulators.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.name}
                </option>
              ))}
            </SelectField>
            <SelectField label="Decision" value={decision} onChange={(e) => setDecision(e.target.value as Decision)}>
              {Object.entries(DECISIONS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </SelectField>
            <DayField label="Decided on" name="decidedOn" />
            <TextField label="Reference (optional)" name="reference" maxLength={120} />
            <DayField label="Valid from (optional)" name="validFrom" future required={false} />
            {ends ? <DayField label="Valid to (optional)" name="validTo" future required={false} hint="Its last valid day." /> : null}
            <DayField label="Review on (optional)" name="reviewOn" future required={false} />
          </div>
          <TextAreaField label="Conditions (optional)" name="conditions" rows={2} maxLength={2000} />
        </Frame>
      ) : null}

      {task?.kind === 'void' ? (
        <Frame
          title="Void this record"
          lede={`${task.record.regulator.toUpperCase()}: ${DECISIONS[task.record.decision]}, decided ${day(task.record.decidedOn)}. It stays in the list, marked void, and stops counting.`}
          error={error}
          submit="Void it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            void run(() => unwrap(client.POST('/api/v1/accreditation/{id}/void', { params: { path: { id: task.record.id } }, body: { reason: text(f, 'reason') } }))).then((r) => {
              if (r) finish('The record is void.');
            });
          }}
        >
          <ReasonField hint="Why it was a mistake. Kept with the record." />
        </Frame>
      ) : null}
    </div>
  );
}
