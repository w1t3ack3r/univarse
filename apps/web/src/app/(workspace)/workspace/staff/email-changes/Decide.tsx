'use client';

import { Button, Notice } from '@univarse/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { useAction, words } from '../forms';

/** Approve (a fresh step-up) or reject someone else's held change. The API refuses one's own (Q10). */
export function Decide({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const [which, setWhich] = useState<'approve' | 'reject' | null>(null);
  const go = (approve: boolean) => {
    setWhich(approve ? 'approve' : 'reject');
    void run(() => unwrap(approve ? client.POST('/api/v1/staff/email-changes/{id}/approve', { params: { path: { id } } }) : client.POST('/api/v1/staff/email-changes/{id}/reject', { params: { path: { id } } }))).then((r) => {
      if (r) router.refresh();
    });
  };
  return (
    <span className="decide">
      {error ? <Notice requestId={error.requestId}>{words(error)}</Notice> : null}
      <span className="decide__buttons">
        <Button type="button" variant="quiet" pending={pending && which === 'approve'} disabled={pending} onClick={() => go(true)} aria-label={`Approve the change for ${name}`}>
          Approve
        </Button>
        <Button type="button" variant="plain" pending={pending && which === 'reject'} disabled={pending} onClick={() => go(false)} aria-label={`Reject the change for ${name}`}>
          Reject
        </Button>
      </span>
    </span>
  );
}
