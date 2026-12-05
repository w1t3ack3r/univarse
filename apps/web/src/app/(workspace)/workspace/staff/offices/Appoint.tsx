'use client';

import { Briefcase, Button, Notice, Plus } from '@univarse/ui';
import { SelectField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, Frame, ReasonField, text, useAction } from '../forms';
import { StaffPicker } from '../StaffPicker';
import { day, place, type Appointment, type Office } from '../words';

interface AppointUnit {
  id: string;
  name: string;
  code: string | null;
  typeKey: string | null;
}
interface Start {
  officeId: string;
  unitId: string | null;
  acting: boolean;
  covers: string | null;
}
const Ctx = createContext<((s: Start) => void) | null>(null);

/** A lane's own entry to the form: appoint to its vacancy, or an acting cover for its holder. */
export function AppointHere({ office, unitId, covers }: { office: Office; unitId: string | null; covers: Appointment | null }) {
  const open = useContext(Ctx);
  if (!open) return null;
  return (
    <Button type="button" variant="plain" onClick={() => open({ officeId: office.id, unitId, acting: covers !== null, covers: covers?.id ?? null })}>
      {covers ? 'Appoint an acting cover' : 'Appoint someone'}
    </Button>
  );
}

/**
 * Q11, Q12: appoint someone to an office, at a unit of a type it's held at, from a day, for a term or open-ended. An acting
 * appointment covers a holder who is away or suspended, or holds a vacancy. A reason and a fresh step-up; nobody
 * appoints themselves. "Appoint someone" is the page's one lime action until a form is open.
 */
export function Appoint({ enabled, offices, units, running, children }: { enabled: boolean; offices: readonly Office[]; units: readonly AppointUnit[]; running: readonly Appointment[]; children: ReactNode }) {
  const router = useRouter();
  const [start, setStart] = useState<Start | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const open = (s: Start) => {
    setDone(null);
    setStart(s);
    top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  return (
    <Ctx.Provider value={enabled ? open : null}>
      <div ref={top} className="offices__appoint">
        {done ? (
          <Notice tone="success">
            <span role="status">{done}</span>
          </Notice>
        ) : null}
        {start ? (
          <AppointForm
            key={`${start.officeId}${start.unitId ?? ''}${String(start.acting)}`}
            start={start}
            offices={offices}
            units={units}
            running={running}
            onCancel={() => setStart(null)}
            onDone={(m) => {
              setStart(null);
              setDone(m);
              router.refresh();
            }}
          />
        ) : enabled ? (
          <Button type="button" onClick={() => open({ officeId: '', unitId: null, acting: false, covers: null })}>
            <Plus size={20} />
            Appoint someone
          </Button>
        ) : null}
      </div>
      {children}
    </Ctx.Provider>
  );
}

function AppointForm({ start, offices, units, running, onCancel, onDone }: { start: Start; offices: readonly Office[]; units: readonly AppointUnit[]; running: readonly Appointment[]; onCancel: () => void; onDone: (m: string) => void }) {
  const { pending, error, run } = useAction();
  const key = useRef(crypto.randomUUID());
  const [officeId, setOfficeId] = useState(start.officeId);
  const [unitId, setUnitId] = useState(start.unitId ?? '');
  const [acting, setActing] = useState(start.acting);
  const office = offices.find((o) => o.id === officeId);
  const places = office?.scope === 'UNIT' ? units.filter((u) => u.typeKey !== null && office.unitTypes.includes(u.typeKey)).sort((a, b) => a.name.localeCompare(b.name)) : [];
  const holders = running.filter((a) => a.office.id === officeId && (a.unit?.id ?? '') === unitId && !a.acting);
  return (
    <Frame
      title="Appoint someone"
      lede="Their office’s role is granted for the term’s days, and ends with it."
      error={error}
      submit={acting ? 'Make the acting appointment' : 'Appoint them'}
      pending={pending}
      onCancel={onCancel}
      disabled={!office || (office.scope === 'UNIT' && !unitId)}
      onSubmit={(f) => {
        const staffId = text(f, 'staffId');
        if (!office || !staffId) return;
        const endsOn = text(f, 'endsOn');
        const covers = acting ? text(f, 'covers') : '';
        void run(() =>
          unwrap(
            client.POST('/api/v1/appointments', {
              headers: { 'idempotency-key': key.current },
              body: {
                officeId: office.id,
                staffId,
                ...(office.scope === 'UNIT' ? { unitId } : {}),
                startsOn: text(f, 'startsOn'),
                ...(endsOn ? { endsOn } : {}),
                ...(acting ? { acting: true } : {}),
                ...(covers ? { coversAppointmentId: covers } : {}),
                reason: text(f, 'reason'),
              },
            }),
          ),
        ).then((r) => {
          if (r) onDone(`${r.staff.name} is ${r.acting ? 'acting ' : ''}${r.office.name}, ${place(r.unit)}, from ${day(r.startsOn)}.`);
          else key.current = crypto.randomUUID();
        });
      }}
    >
      <div className="task__grid">
        <SelectField
          label="Office"
          value={officeId}
          onChange={(e) => {
            setOfficeId(e.target.value);
            setUnitId('');
          }}
          required
        >
          <option value="" disabled>
            Choose an office
          </option>
          {offices.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </SelectField>
        {office?.scope === 'UNIT' ? (
          <SelectField label="Unit" value={unitId} onChange={(e) => setUnitId(e.target.value)} required hint={places.length ? undefined : 'No active unit is of a type this office is held at.'}>
            <option value="" disabled>
              Choose a unit
            </option>
            {places.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
                {u.code ? ` (${u.code})` : ''}
              </option>
            ))}
          </SelectField>
        ) : null}
      </div>
      <StaffPicker label="Who" />
      <label className="roll__check">
        <input type="checkbox" checked={acting} onChange={(e) => setActing(e.target.checked)} />
        <Briefcase size={18} />
        An acting appointment
      </label>
      {acting ? (
        <SelectField label="Covering" name="covers" defaultValue={start.covers ?? ''} hint="A cover needs its holder away or suspended on the first day.">
          <option value="">No one: the office is vacant</option>
          {holders.map((h) => (
            <option key={h.id} value={h.id}>
              {h.staff.name}, while they’re away
            </option>
          ))}
        </SelectField>
      ) : null}
      <div className="task__grid">
        <DayField label="From" name="startsOn" future />
        <DayField label="Last day (optional)" name="endsOn" future required={false} hint="Leave it empty for an open-ended term." />
      </div>
      <ReasonField />
    </Frame>
  );
}
