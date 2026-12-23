'use client';

import { Button, Notice } from '@univarse/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { Frame, useAction } from '../../task';

type Kind = 'confirm' | 'resume' | 'activate' | 'cancel';

/**
 * Spec 0049 Q17, Q18: what a person does to a run, one task at a time. Confirming (or resuming) carries the dry run's
 * digest and a key, activation the digest of what activating does now; both ask for step-up (the server's 428), and a plan
 * that changed since it was shown is refused in words. The run's version guards activation and cancelling.
 */
export function RunActions({
  run,
  can,
  digest,
  activationDigest,
  targetName,
}: {
  run: { id: string; version: number };
  can: readonly Kind[];
  digest: string;
  activationDigest: string | null;
  targetName: string;
}) {
  const router = useRouter();
  const [task, setTask] = useState<Kind | null>(null);
  const key = useRef(crypto.randomUUID());
  const { pending, error, run: act, setError } = useAction();
  const open = (k: Kind) => {
    setError(null);
    key.current = crypto.randomUUID();
    setTask(k);
  };
  const ifMatch = { 'If-Match': `"v${String(run.version)}"` };
  const words: Record<Kind, { button: string; title: string; lede: string; submit: string }> = {
    confirm: {
      button: 'Confirm the rollover',
      title: 'Confirm the rollover',
      lede: `${targetName} is prepared as this dry run says, and its structure checked; then it waits for you to review it and activate it. You’ll be asked to confirm it’s you.`,
      submit: 'Confirm it',
    },
    resume: {
      button: 'Resume the rollover',
      title: 'Resume the rollover',
      lede: 'It goes on from the step that stopped; nothing it already did is done again. You’ll be asked to confirm it’s you.',
      submit: 'Resume it',
    },
    activate: {
      button: `Activate ${targetName}`,
      title: `Activate ${targetName}`,
      lede: 'This happens as shown above, in one step. You’ll be asked to confirm it’s you.',
      submit: 'Activate it',
    },
    cancel: {
      button: 'Cancel the rollover',
      title: 'Cancel the rollover',
      lede: 'What it has already done stays: a session it prepared is kept, scheduled, for the calendar’s own screens.',
      submit: 'Cancel it',
    },
  };
  if (task) {
    const w = words[task];
    return (
      <Frame
        title={w.title}
        lede={w.lede}
        error={error}
        submit={w.submit}
        pending={pending}
        onCancel={() => setTask(null)}
        onSubmit={() => {
          const params = { path: { id: run.id } };
          const call =
            task === 'activate'
              ? () => unwrap(client.POST('/api/v1/calendar/rollover/{id}/activate', { params: { ...params, header: ifMatch }, body: { planDigest: activationDigest ?? '' } }))
              : task === 'cancel'
                ? () => unwrap(client.POST('/api/v1/calendar/rollover/{id}/cancel', { params: { ...params, header: ifMatch } }))
                : () => unwrap(client.POST('/api/v1/calendar/rollover/{id}/confirm', { params, headers: { 'idempotency-key': key.current }, body: { planDigest: digest } }));
          void act(call).then((r) => {
            if (r) {
              setTask(null);
              router.refresh();
            }
          });
        }}
      >
        {null}
      </Frame>
    );
  }
  return (
    <div className="cal__actions">
      {can.map((k) => (
        <Button key={k} type="button" variant={k === 'cancel' ? 'plain' : 'action'} onClick={() => open(k)}>
          {words[k].button}
        </Button>
      ))}
      {error ? <Notice requestId={error.requestId}>{error.message}</Notice> : null}
    </div>
  );
}

/**
 * Q19: while the worker runs the operations, the page reads the run again every two seconds (the worker takes it up within
 * a pass), and stops once it pauses or ends. Says so to screen readers once, not on every refresh.
 */
export function RunWatcher() {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(t);
  }, [router]);
  return (
    <p className="cal-run__watching" role="status">
      <span className="uv-btn__spinner" aria-hidden="true" /> Working through the steps. This page follows along.
    </p>
  );
}
