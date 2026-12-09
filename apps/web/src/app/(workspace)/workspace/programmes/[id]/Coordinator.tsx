'use client';

import { Button, Notice } from '@univarse/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { StaffPicker } from '../../staff/StaffPicker';
import { DayField, Frame, ReasonField, text, useAction } from '../../task';
import { day } from '../words';

export interface Holder {
  id: string;
  acting: boolean;
  startsOn: string;
  endsOn: string | null;
  staff: { id: string; name: string };
}

/**
 * Q26: the programme's coordinator is an appointment to the programme's office, never a direct grant. Shown to those
 * who may see staff; appointing (and the grants that follow) is for those who manage appointments. A programme with
 * none says so here (A15): it isn't on the vacancies list.
 */
export function Coordinator({ programmeId, officeId, officeName, holders, canAppoint }: { programmeId: string; officeId: string | null; officeName: string; holders: readonly Holder[]; canAppoint: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
  const key = useRef(crypto.randomUUID());
  return (
    <div className="coord">
      {holders.length === 0 ? (
        <p className="coord__none">No {officeName.toLowerCase()} today.</p>
      ) : (
        <ul className="plain-rows">
          {holders.map((h) => (
            <li key={h.id} className="plain-row">
              <span className="plain-row__main">
                {h.acting ? 'Acting ' : ''}
                <Link className="plain-row__link" href={`/workspace/staff/${h.staff.id}`}>
                  {h.staff.name}
                </Link>
              </span>
              <span className="plain-row__meta">
                From {day(h.startsOn)}
                {h.endsOn ? ` to ${day(h.endsOn)}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      {canAppoint && officeId && !open ? (
        <Button
          type="button"
          variant="quiet"
          onClick={() => {
            setError(null);
            setDone(null);
            setOpen(true);
          }}
        >
          Appoint a {officeName.toLowerCase()}
        </Button>
      ) : null}
      {open && officeId ? (
        <Frame
          title={`Appoint a ${officeName.toLowerCase()}`}
          lede="They can see this programme and its accreditation for the term’s days, and nothing else of the institution through it."
          error={error}
          submit="Appoint them"
          pending={pending}
          onCancel={() => setOpen(false)}
          onSubmit={(f) => {
            const staffId = text(f, 'staffId');
            if (!staffId) return;
            const endsOn = text(f, 'endsOn');
            void run(() =>
              unwrap(
                client.POST('/api/v1/appointments', {
                  headers: { 'idempotency-key': key.current },
                  body: { officeId, staffId, programmeId, startsOn: text(f, 'startsOn'), ...(endsOn ? { endsOn } : {}), reason: text(f, 'reason') },
                }),
              ),
            ).then((r) => {
              if (r) {
                setOpen(false);
                setDone(`${r.staff.name} is ${officeName.toLowerCase()} from ${day(r.startsOn)}.`);
                key.current = crypto.randomUUID();
                router.refresh();
              } else key.current = crypto.randomUUID();
            });
          }}
        >
          <StaffPicker />
          <div className="task__grid">
            <DayField label="Starts on" name="startsOn" future />
            <DayField label="Ends on (optional)" name="endsOn" future required={false} />
          </div>
          <ReasonField />
        </Frame>
      ) : null}
    </div>
  );
}
