'use client';

import { Button, Notice } from '@univarse/ui';
import { TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useRef, useState, type SubmitEvent } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { text, useAction, words } from '../../task';

/**
 * Spec 0049 Q17: a dry run to the session after the active one (or one set up by hand). It changes nothing: it says what
 * each step would do, and is kept with the run for the confirmation.
 */
export function StartRollover({ suggested }: { suggested: string }) {
  const router = useRouter();
  const key = useRef(crypto.randomUUID());
  const [name, setName] = useState(suggested);
  const { pending, error, run } = useAction();
  const go = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const targetName = text(new FormData(e.currentTarget), 'targetName');
    void run(() => unwrap(client.POST('/api/v1/calendar/rollover', { headers: { 'idempotency-key': key.current }, body: { targetName } }))).then((r) => {
      if (r) router.push(`/workspace/calendar/rollover/${r.id}`);
      else key.current = crypto.randomUUID();
    });
  };
  return (
    <form method="post" className="cal-start" onSubmit={go} noValidate>
      {error ? <Notice requestId={error.requestId}>{words(error)}</Notice> : null}
      <TextField label="Roll over to" name="targetName" value={name} onChange={(e) => setName(e.currentTarget.value)} required hint="The session after the active one, or one you’ve set up that hasn’t started." />
      <div>
        <Button type="submit" pending={pending}>
          Make a dry run
        </Button>
      </div>
    </form>
  );
}
