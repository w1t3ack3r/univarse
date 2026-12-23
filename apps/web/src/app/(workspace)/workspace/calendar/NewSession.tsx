'use client';

import { Button, Plus } from '@univarse/ui';
import { TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { Frame, text, useAction } from '../task';

/**
 * Spec 0049 Q3: a new session, as a draft (only the Registry sees it until it's scheduled). Its name and days start as
 * the next session's usual ones, September to August; the institution's own days replace them. The key keeps a retried
 * request from making two.
 */
export function NewSession({ suggested, lead }: { suggested: { name: string; startDay: string; endDay: string }; lead: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const key = useRef(crypto.randomUUID());
  const { pending, error, run, setError } = useAction();
  if (!open)
    return (
      <Button
        type="button"
        variant={lead ? 'action' : 'quiet'}
        onClick={() => {
          setError(null);
          key.current = crypto.randomUUID();
          setOpen(true);
        }}
      >
        <Plus aria-hidden="true" /> New session
      </Button>
    );
  return (
    <div className="cal-new">
      <Frame
        title="A new session"
        lede="It starts as a draft, which only the Registry sees. Add its semesters and windows, then schedule it."
        error={error}
        submit="Create the draft"
        pending={pending}
        onCancel={() => setOpen(false)}
        onSubmit={(f) => {
          const body = { name: text(f, 'name'), startDay: text(f, 'startDay'), endDay: text(f, 'endDay') };
          void run(() => unwrap(client.POST('/api/v1/calendar/sessions', { headers: { 'idempotency-key': key.current }, body }))).then((r) => {
            if (r) router.push(`/workspace/calendar/sessions/${r.id}`);
          });
        }}
      >
        <div className="task__grid">
          <TextField label="Name" name="name" defaultValue={suggested.name} required hint="Two years in a row: 2026/2027." />
          <TextField label="Starts on" name="startDay" type="date" defaultValue={suggested.startDay} required />
          <TextField label="Ends on" name="endDay" type="date" defaultValue={suggested.endDay} required />
        </div>
      </Frame>
    </div>
  );
}
