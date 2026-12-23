import { messageFor } from '@univarse/contracts';
import { ArrowLeft, Card, Notice, Steps } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { lagosDay, moment } from '../../words';
import { ActivationFacts, Operations, operationWords, PlannedSession, runChip, runWords, STEPS, stepOf, StructureReport } from '../parts';
import { RunActions, RunWatcher } from '../RunActions';
import '../../../worklist.css';
import '../../calendar.css';

export const metadata: Metadata = { title: 'Rollover' };

/**
 * Spec 0049 Q15–Q19: one rollover run, as a wizard (the step strip says where it is). The dry run's plan drawn as the new
 * session's ribbon, its structure report and what activation will do, kept as confirmed (Q17); the worker's progress while
 * it runs; then the pause (Q18): the new session to review on its own page, and what activating does now, read fresh.
 */
export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireSession();
  const [found, types] = await Promise.all([serverGet((api) => api.GET('/api/v1/calendar/rollover/{id}', { params: { path: { id } } })), serverGet((api) => api.GET('/api/v1/calendar/types'))]);
  if (found.status !== 200 || !found.data) notFound();
  const r = found.data;
  const names = new Map((types.data?.windowTypes ?? []).map((t) => [t.key, t.name]));
  const typeName = (k: string) => names.get(k) ?? k;
  const today = lagosDay(new Date());
  const working = r.status === 'CONFIRMED' || r.status === 'RUNNING';
  const sessionHref = r.target ? `/workspace/calendar/sessions/${r.target.id}` : null;
  return (
    <div className="page page--wide cal cal-run">
      <Link className="back" href="/workspace/calendar/rollover">
        <ArrowLeft aria-hidden="true" /> Rollover
      </Link>
      <div className="cal__head-text">
        <h1 className="page__title">{r.sourceName ? `${r.sourceName} to ${r.targetName}` : `To ${r.targetName}`}</h1>
        <div className="cal__chips">
          <span className={`cal-chip ${runChip(r.status)}`}>{runWords(r.status)}</span>
          <span className="cal-chip">
            Started by {r.startedBy.displayName}, {moment(r.startedAt)}
          </span>
        </div>
      </div>
      {r.status === 'CANCELLED' || r.status === 'FAILED' ? null : <Steps steps={STEPS} current={stepOf(r)} />}

      {r.status === 'PARTIAL' ? (
        <Notice>
          {operationWords(r.failedOperation ?? '')} stopped: {messageFor(r.failure ?? undefined)}
        </Notice>
      ) : null}
      {r.status === 'FAILED' ? <Notice>The rollover can’t go on: {messageFor(r.failure ?? undefined)} Start a new dry run from the Rollover page.</Notice> : null}
      {r.status === 'CANCELLED' ? <Notice tone="info">This rollover was cancelled. What it had done stays.</Notice> : null}
      {r.status === 'DONE' ? (
        <Notice tone="success">
          {r.targetName} is the active session.{' '}
          {sessionHref ? (
            <Link href={sessionHref} className="cal-run__link">
              Open {r.targetName}
            </Link>
          ) : null}
        </Notice>
      ) : null}

      {r.status === 'AWAITING_ACTIVATION' && r.activation ? (
        <>
          <Card className="cal-run__card">
            <h2 className="cal-panel__title">Review {r.targetName}, then activate it</h2>
            <p className="cal__note">It’s prepared and scheduled. Check its semesters and windows, and change anything on its own page: this waits until you activate it, usually on the day it starts.</p>
            {sessionHref ? (
              <Link className="uv-btn uv-btn--quiet" href={sessionHref}>
                Review {r.targetName}
              </Link>
            ) : null}
            <h3 className="cal-run__sub">What activating does now</h3>
            <ActivationFacts plan={r.activation.plan} />
            <RunActions run={r} can={r.activation.plan.problem ? ['cancel'] : ['activate', 'cancel']} digest={r.planDigest} activationDigest={r.activation.digest} targetName={r.targetName} />
          </Card>
          <StructureReport report={r.activation.structure} title={`${r.targetName}’s structure, now`} targetName={r.targetName} />
        </>
      ) : null}

      {working ? <RunWatcher /> : null}
      {r.status !== 'DRY_RUN' ? (
        <Card className="cal-run__card">
          <h2 className="cal-panel__title">Steps</h2>
          <Operations run={r} />
          {r.status === 'PARTIAL' ? <RunActions run={r} can={['resume', 'cancel']} digest={r.planDigest} activationDigest={null} targetName={r.targetName} /> : null}
          {r.status === 'CONFIRMED' ? <RunActions run={r} can={['cancel']} digest={r.planDigest} activationDigest={null} targetName={r.targetName} /> : null}
        </Card>
      ) : null}

      {r.status === 'DRY_RUN' || r.status === 'CANCELLED' ? (
        <>
          <PlannedSession plan={r.plan} today={today} typeName={typeName} />
          <StructureReport report={r.plan.structure} title="The academic structure" targetName={r.targetName} />
        </>
      ) : (
        <details className="uv-card cal-run__card cal-history">
          <summary>The dry run, as confirmed</summary>
          <PlannedSession plan={r.plan} today={today} typeName={typeName} bare />
        </details>
      )}
      {r.status === 'DRY_RUN' ? (
        <Card className="cal-run__card">
          <h2 className="cal-panel__title">What activating will do</h2>
          <ActivationFacts plan={r.plan.activation} />
          <p className="cal__note">Nothing has changed yet. Confirming prepares {r.targetName} and checks it; activating is a separate step, after you’ve reviewed it.</p>
          <RunActions run={r} can={['confirm', 'cancel']} digest={r.planDigest} activationDigest={null} targetName={r.targetName} />
        </Card>
      ) : null}
    </div>
  );
}
