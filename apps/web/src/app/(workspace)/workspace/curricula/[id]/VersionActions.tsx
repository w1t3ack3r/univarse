'use client';

import { Button, Notice } from '@univarse/ui';
import { TextAreaField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { Frame, text, useAction, words } from '../../task';
import { nextSession, sessionProblem, type Version } from '../words';

type Task = 'details' | 'copy' | 'delete' | null;

/**
 * A version's own changes (Q3, Q5, Q7): its details, a new version made from it, and deleting a draft never submitted.
 * Each opens one task frame under the header; what's offered follows `can`, and the API decides.
 */
export function VersionActions({ v }: { v: Version }) {
  const router = useRouter();
  const [task, setTask] = useState<Task>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { pending: sending, error, run, setError } = useAction();
  // The form closes when the refreshed page is drawn, not before: until then the page would show the old version, and an
  // action sent from it would carry that version's If-Match.
  const [refreshing, startTransition] = useTransition();
  const pending = sending || refreshing;
  // A 412: someone changed the version first. The page is refreshed, so the message's "here are the latest values" is
  // true and a retry carries the version as it is now.
  useEffect(() => {
    if (error?.code === 'precondition.failed') startTransition(() => router.refresh());
  }, [error, router]);
  const key = useRef(crypto.randomUUID());
  const ifMatch = { 'If-Match': `"v${String(v.version)}"` };
  const open = (t: Task) => {
    setError(null);
    setProblem(null);
    setTask(t);
  };

  return (
    <div className="pactions">
      {problem ? (
        <Notice>{problem}</Notice>
      ) : null}
      {task === null ? (
        <div className="pactions__menu" role="group" aria-label="Change this version">
          {v.can.edit ? (
            <Button type="button" variant="quiet" onClick={() => open('details')}>
              Edit its details
            </Button>
          ) : null}
          {v.can.copy ? (
            <Button type="button" variant="quiet" onClick={() => open('copy')}>
              Make a new version from it
            </Button>
          ) : null}
          {v.can.delete ? (
            <Button type="button" variant="quiet" onClick={() => open('delete')}>
              Delete this draft
            </Button>
          ) : null}
        </div>
      ) : null}

      {task === 'details' ? (
        <Frame
          key={v.version}
          title="Edit its details"
          lede="The label and the cohort say which students it’s for. The courses are edited below, one semester at a time."
          error={error}
          submit="Save the details"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const cohort = text(f, 'cohort');
            const bad = sessionProblem(cohort);
            if (bad) { setProblem(bad); return; }
            setProblem(null);
            const edition = text(f, 'edition');
            const notes = text(f, 'notes');
            const body = {
              ...(text(f, 'label') !== v.label ? { label: text(f, 'label') } : {}),
              ...(cohort !== v.cohort ? { cohort } : {}),
              ...(edition !== (v.edition ?? '') ? { edition: edition === '' ? null : edition } : {}),
              ...(notes !== (v.notes ?? '') ? { notes: notes === '' ? null : notes } : {}),
            };
            if (Object.keys(body).length === 0) { setTask(null); return; }
            void run(() => unwrap(client.PATCH('/api/v1/curricula/{id}', { params: { path: { id: v.id }, header: ifMatch }, body }))).then((r) => {
              if (!r) return;
              startTransition(() => {
                setTask(null);
                router.refresh();
              });
            });
          }}
        >
          <div className="task__grid">
            <TextField label="Label" name="label" defaultValue={v.label} maxLength={20} required hint="Letters, digits, dots and hyphens, such as 2025.1." />
            <TextField label="First cohort" name="cohort" defaultValue={v.cohort} maxLength={9} required hint="The students admitted in this session, and after." />
          </div>
          <TextField label="Edition (optional)" name="edition" defaultValue={v.edition ?? ''} maxLength={60} hint="The handbook or CCMAS edition it follows, if you track one." />
          <TextAreaField label="Notes (optional)" name="notes" defaultValue={v.notes ?? ''} rows={3} maxLength={2000} />
        </Frame>
      ) : null}

      {task === 'copy' ? (
        <Frame
          title="Make a new version from it"
          lede="The new version starts as a draft holding everything this one does. You change it there, and its page shows what changed."
          error={error}
          submit="Make the new version"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const cohort = text(f, 'cohort');
            const bad = sessionProblem(cohort);
            if (bad) { setProblem(bad); return; }
            setProblem(null);
            const label = text(f, 'label');
            void run(() =>
              unwrap(client.POST('/api/v1/curricula/{id}/copy', { params: { path: { id: v.id } }, headers: { 'idempotency-key': key.current }, body: { cohort, ...(label ? { label } : {}) } })),
            ).then((r) => {
              if (r) router.push(`/workspace/curricula/${r.id}`);
              else key.current = crypto.randomUUID();
            });
          }}
        >
          <div className="task__grid">
            <TextField label="First cohort" name="cohort" defaultValue={nextSession(v.cohort)} maxLength={9} required hint="The students it’s for: admitted in this session, and after." />
            <TextField label="Label (optional)" name="label" maxLength={20} hint="Left empty, the next free one for that year, such as 2026.1." />
          </div>
        </Frame>
      ) : null}

      {task === 'delete' ? (
        <Frame
          title="Delete this draft?"
          lede="It was never submitted, so nothing depends on it. Deleting it can’t be undone."
          error={error}
          submit="Delete the draft"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={() => {
            void run(async () => {
              await unwrap(client.DELETE('/api/v1/curricula/{id}', { params: { path: { id: v.id }, header: ifMatch } }));
              return true;
            }).then((deleted) => {
              if (deleted) router.push(`/workspace/programmes/${v.programme.id}`);
            });
          }}
        >
          <p className="task__lede">
            Version {v.label}, {v.cohort}
          </p>
        </Frame>
      ) : null}
      {error && task === null ? <Notice requestId={error.requestId}>{words(error)}</Notice> : null}
    </div>
  );
}
