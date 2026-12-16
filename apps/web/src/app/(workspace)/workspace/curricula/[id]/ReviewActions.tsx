'use client';

import { Button, Notice } from '@univarse/ui';
import { SelectField, TextAreaField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, useTransition } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, Frame, text, useAction, words } from '../../task';
import { OUTCOMES, type Version } from '../words';
import { DocumentPicker } from './DocumentPicker';

type Task = 'submit' | 'withdraw' | 'approve' | 'return' | 'reject' | 'publish' | 'regulator' | null;

/**
 * Spec 0048 Q15 to Q20: what the person may do with the review, as the API's `can` says. Each opens one task frame under
 * the trail; deciding, publishing and changing anything are sent with the version they were read at (If-Match), and a
 * stale step-up is asked for on the way (the API answers 428).
 */
export function ReviewActions({ v }: { v: Version }) {
  const router = useRouter();
  const [task, setTask] = useState<Task>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [documents, setDocuments] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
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
  const ifMatch = { 'If-Match': `"v${String(v.version)}"` };
  const waiting = v.review?.stages.find((s) => s.state === 'WAITING') ?? null;
  const body = waiting?.kind === 'BODY';
  const bodyName = waiting?.name ?? 'the body';
  const errors = v.checks?.errors.length ?? 0;
  const onDocs = useCallback((ids: string[]) => setDocuments(ids), []);
  const onBusy = useCallback((b: boolean) => setUploading(b), []);
  const open = (t: Task) => {
    setError(null);
    setProblem(null);
    setDocuments([]);
    setTask(t);
  };
  const done = (r: unknown) => {
    if (r === undefined) return;
    startTransition(() => {
      setTask(null);
      router.refresh();
    });
  };
  const path = { path: { id: v.id }, header: ifMatch };
  // An open form whose action the page no longer offers (a refresh after a 412 showed someone else acted) closes; the
  // problem is then said under the actions.
  const allowed: Record<NonNullable<Task>, boolean> = {
    submit: v.can.submit,
    withdraw: v.can.withdraw,
    approve: v.can.decide,
    return: v.can.decide,
    reject: v.can.decide,
    publish: v.can.publish,
    regulator: v.can.recordRegulator && v.regulators.length > 0,
  };
  const shown = task !== null && allowed[task] ? task : null;

  const decide = (kind: 'approve' | 'return' | 'reject', f: FormData) => {
    const comment = text(f, 'comment');
    if (kind !== 'approve' && comment === '') { setProblem(kind === 'return' ? 'Say what to correct.' : 'Say why it’s turned down.'); return; }
    const extra = {
      ...(comment ? { comment } : {}),
      ...(body ? { bodyDecidedOn: text(f, 'bodyDecidedOn'), ...(text(f, 'bodyReference') ? { bodyReference: text(f, 'bodyReference') } : {}) } : {}),
      ...(documents.length > 0 ? { documents } : {}),
    };
    setProblem(null);
    const call =
      kind === 'approve'
        ? () => unwrap(client.POST('/api/v1/curricula/{id}/approve', { params: path, body: extra }))
        : kind === 'return'
          ? () => unwrap(client.POST('/api/v1/curricula/{id}/return', { params: path, body: { ...extra, comment } }))
          : () => unwrap(client.POST('/api/v1/curricula/{id}/reject', { params: path, body: { ...extra, comment } }));
    void run(call).then(done);
  };

  const decisionFields = (needComment: boolean, commentLabel: string) => (
    <>
      {body ? (
        <div className="task__grid">
          <DayField label={`The day ${bodyName} met`} name="bodyDecidedOn" hint="Not later than today." />
          <TextField label="Its reference (optional)" name="bodyReference" maxLength={120} hint="The minute or decision number, such as SEN/2026/12." />
        </div>
      ) : null}
      <TextAreaField label={needComment ? commentLabel : `${commentLabel} (optional)`} name="comment" rows={3} maxLength={2000} required={needComment} />
      <DocumentPicker onChange={onDocs} onBusy={onBusy} />
    </>
  );

  return (
    <div className="pactions vreview__actions">
      {problem ? <Notice>{problem}</Notice> : null}
      {shown === null ? (
        <div className="pactions__menu" role="group" aria-label="The review">
          {v.can.submit ? (
            <Button type="button" onClick={() => open('submit')} disabled={errors > 0}>
              Submit for review
            </Button>
          ) : null}
          {v.can.decide ? (
            <>
              <Button type="button" onClick={() => open('approve')}>
                {body ? `Record ${bodyName}’s approval` : 'Approve'}
              </Button>
              <Button type="button" variant="quiet" onClick={() => open('return')}>
                Return for correction
              </Button>
              <Button type="button" variant="quiet" onClick={() => open('reject')}>
                Turn it down
              </Button>
            </>
          ) : null}
          {v.can.publish ? (
            <Button type="button" onClick={() => open('publish')}>
              Publish it
            </Button>
          ) : null}
          {v.can.recordRegulator && v.regulators.length > 0 ? (
            <Button type="button" variant="quiet" onClick={() => open('regulator')}>
              Record a regulator’s decision
            </Button>
          ) : null}
          {v.can.withdraw ? (
            <Button type="button" variant="quiet" onClick={() => open('withdraw')}>
              Withdraw it
            </Button>
          ) : null}
        </div>
      ) : null}
      {shown === null && v.can.submit && errors > 0 ? <p className="vreview__none">Fix the {errors === 1 ? 'one thing' : `${String(errors)} things`} listed above before submitting it.</p> : null}

      {shown === 'submit' ? (
        <Frame
          title="Submit it for review?"
          lede="Its contents can’t change while it’s reviewed. Each stage of the approval chain decides it in turn; you can withdraw it until the first one does."
          error={error}
          submit="Submit for review"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={() => void run(() => unwrap(client.POST('/api/v1/curricula/{id}/submit', { params: path }))).then(done)}
        >
          {null}
        </Frame>
      ) : null}

      {shown === 'withdraw' ? (
        <Frame
          title="Withdraw it?"
          lede="It goes back to being a draft you can change, and the review stops. Submitting it again starts at the first stage."
          error={error}
          submit="Withdraw it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={() => void run(() => unwrap(client.POST('/api/v1/curricula/{id}/withdraw', { params: path }))).then(done)}
        >
          {null}
        </Frame>
      ) : null}

      {shown === 'approve' ? (
        <Frame
          title={body ? `Record ${bodyName}’s approval` : 'Approve it'}
          lede={body ? 'As its chair or secretary, record what the body decided, with the day it met.' : 'It goes on to the next stage, or is approved if this is the last.'}
          error={error}
          submit={body ? 'Record the approval' : 'Approve it'}
          pending={pending}
          disabled={uploading}
          onCancel={() => setTask(null)}
          onSubmit={(f) => decide('approve', f)}
        >
          {decisionFields(false, 'Comment')}
        </Frame>
      ) : null}

      {shown === 'return' ? (
        <Frame
          title="Return it for correction"
          lede="It goes back to its preparers with your comment. When they submit it again, it starts at the first stage."
          error={error}
          submit="Return it"
          pending={pending}
          disabled={uploading}
          onCancel={() => setTask(null)}
          onSubmit={(f) => decide('return', f)}
        >
          {decisionFields(true, 'What to correct')}
        </Frame>
      ) : null}

      {shown === 'reject' ? (
        <Frame
          title="Turn it down?"
          lede="It’s final for this version. Its preparers can make a new version from it and start again."
          error={error}
          submit="Turn it down"
          pending={pending}
          disabled={uploading}
          onCancel={() => setTask(null)}
          onSubmit={(f) => decide('reject', f)}
        >
          {decisionFields(true, 'Why it’s turned down')}
        </Frame>
      ) : null}

      {shown === 'publish' ? (
        <Frame
          title="Publish it?"
          lede="It applies to its cohort from now on and never changes. Each course keeps its title and units as they are today, and the course codes and the programme’s code are locked for good."
          error={error}
          submit="Publish it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={() => void run(() => unwrap(client.POST('/api/v1/curricula/{id}/publish', { params: path }))).then(done)}
        >
          {null}
        </Frame>
      ) : null}

      {shown === 'regulator' ? (
        <Frame
          title="Record a regulator’s decision"
          lede="Recorded beside the review, never as one of its stages: it doesn’t approve the curriculum for the institution, nor does the institution’s approval stand for it."
          error={error}
          submit="Record the decision"
          pending={pending}
          disabled={uploading}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const outcome = text(f, 'outcome') as keyof typeof OUTCOMES;
            const conditions = text(f, 'conditions');
            if (outcome === 'APPROVED_WITH_CONDITIONS' && conditions === '') { setProblem('Say what the conditions are.'); return; }
            setProblem(null);
            const reference = text(f, 'reference');
            void run(() =>
              unwrap(
                client.POST('/api/v1/curricula/{id}/regulator-decisions', {
                  params: { path: { id: v.id } },
                  body: {
                    regulator: text(f, 'regulator'),
                    outcome,
                    decidedOn: text(f, 'decidedOn'),
                    ...(reference ? { reference } : {}),
                    ...(outcome === 'APPROVED_WITH_CONDITIONS' ? { conditions } : {}),
                    ...(documents.length > 0 ? { documents } : {}),
                  },
                }),
              ),
            ).then(done);
          }}
        >
          <div className="task__grid">
            <SelectField label="Regulator" name="regulator" defaultValue={v.regulators[0]?.key ?? ''} required>
              {v.regulators.map((g) => (
                <option key={g.key} value={g.key}>
                  {g.name}
                </option>
              ))}
            </SelectField>
            <SelectField label="Its decision" name="outcome" defaultValue="APPROVED" required>
              {(Object.keys(OUTCOMES) as (keyof typeof OUTCOMES)[]).map((o) => (
                <option key={o} value={o}>
                  {OUTCOMES[o]}
                </option>
              ))}
            </SelectField>
          </div>
          <div className="task__grid">
            <DayField label="The day it decided" name="decidedOn" />
            <TextField label="Its reference (optional)" name="reference" maxLength={120} hint="The letter’s reference, if it has one." />
          </div>
          <TextAreaField label="Conditions (with an approval with conditions)" name="conditions" rows={3} maxLength={2000} />
          <DocumentPicker onChange={onDocs} onBusy={onBusy} />
        </Frame>
      ) : null}
      {error && shown === null ? <Notice requestId={error.requestId}>{words(error)}</Notice> : null}
    </div>
  );
}
