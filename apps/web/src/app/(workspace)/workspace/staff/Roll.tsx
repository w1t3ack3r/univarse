'use client';

import { messageFor } from '@univarse/contracts';
import { Button, Card, Check, Notice, Pause, Send, Users } from '@univarse/ui';
import Link from 'next/link';
import { useState } from 'react';
import { useStepUp } from '@/components/StepUp';
import { ApiError, client, unwrap } from '@/lib/client-api';
import { ACCOUNT_WORDS, count, rollName, SERVICE_WORDS, type InviteResult, type StaffRow } from './words';

/** A row may be invited when its account waits for activation and has an email (the API decides the rest). */
const invitable = (r: StaffRow) => r.account?.state === 'PENDING_ACTIVATION' && Boolean(r.email) && r.serviceState !== 'SEPARATED';

export function ServiceChip({ state }: { state: StaffRow['serviceState'] }) {
  return (
    <span className={`svc svc--${state.toLowerCase()}`}>
      {state === 'IN_SERVICE' ? <Check size={14} /> : state === 'AWAY' ? <Pause size={14} /> : null}
      {SERVICE_WORDS[state]}
    </span>
  );
}

/** What the invitation did, in words: sent, and why some weren't (Q9). */
export function inviteWords(r: InviteResult): string {
  const s = r.skipped;
  const why = [
    s.recent ? `${count(s.recent, 'was', 'were')} invited in the last 24 hours` : '',
    s.activated ? `${count(s.activated, 'has', 'have')} already activated` : '',
    s.noEmail ? `${count(s.noEmail, 'has', 'have')} no email` : '',
    s.held ? `${count(s.held, 'has', 'have')} an email change waiting for approval` : '',
    s.separated ? `${count(s.separated, 'is', 'are')} separated` : '',
  ].filter(Boolean);
  const sent = r.sent === 0 ? 'No invitations were sent.' : `${count(r.sent, 'invitation', 'invitations')} sent.`;
  return why.length ? `${sent} Not sent: ${why.join('; ')}.` : sent;
}

/**
 * The staff roll: a page of rows, each linking to the person's page. Q20: the account column and the selection are a
 * manager's. Choosing rows makes "Invite" the page's one lime action (the toolbar's "Import staff" steps back), and the
 * invitation needs a fresh step-up.
 */
export function Roll({
  rows,
  manager,
  invitable: worklist,
  filtered,
  continued,
  onChanged,
}: {
  rows: readonly StaffRow[];
  manager: boolean;
  invitable: boolean;
  filtered: boolean;
  continued: boolean;
  onChanged: () => void;
}) {
  const withStepUp = useStepUp();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const can = manager ? rows.filter(invitable) : [];
  const all = can.length > 0 && can.every((r) => chosen.has(r.id));

  const toggle = (id: string, on: boolean) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const invite = async () => {
    setPending(true);
    setProblem(null);
    setDone(null);
    try {
      const r = await withStepUp(() => unwrap(client.POST('/api/v1/staff/invite', { body: { staffIds: [...chosen] } })));
      if (r) {
        setDone(inviteWords(r));
        setChosen(new Set());
        onChanged();
      }
    } catch (err) {
      setProblem(err instanceof ApiError ? err : new ApiError(0, undefined, undefined));
    } finally {
      setPending(false);
    }
  };

  // What the last invite did stays in view, also when it emptied the list (the "not invited yet" worklist does).
  const notices = (
    <>
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      {problem ? <Notice requestId={problem.requestId}>{problem.code ? messageFor(problem.code) : problem.message}</Notice> : null}
    </>
  );

  if (rows.length === 0) {
    return (
      <>
        {notices}
        <Card className="roll__empty">
        <span className="uv-icon-tile">
          <Users />
        </span>
        <div>
          <h3 className="roll__empty-title">{filtered ? 'No one matches' : worklist ? 'Everyone has been invited' : 'No staff yet'}</h3>
          <p>
            {filtered
              ? 'Try fewer filters, or part of a name or number.'
              : manager
                ? 'Import the staff list from a spreadsheet, using the UniVarse template or your own.'
                : 'Staff appear here once the Registry adds them.'}
          </p>
        </div>
        </Card>
      </>
    );
  }

  return (
    <div className="roll__body" data-choosing={chosen.size > 0 ? '' : undefined}>
      {notices}
      {manager && can.length > 0 ? (
        <div className="roll__bar">
          <label className="roll__check">
            <input type="checkbox" checked={all} onChange={(e) => setChosen(e.target.checked ? new Set(can.map((r) => r.id)) : new Set())} />
            Choose everyone on this page who can be invited ({can.length})
          </label>
          <Button type="button" variant={chosen.size ? 'action' : 'quiet'} pending={pending} disabled={chosen.size === 0} onClick={() => void invite()}>
            <Send size={20} />
            {chosen.size ? `Invite ${count(chosen.size, 'person', 'people')}` : 'Invite'}
          </Button>
        </div>
      ) : null}
      <Card className="roll__card">
        <table className="roll__table">
          <caption className="uv-visually-hidden">Staff{continued ? ', continued' : ''}</caption>
          <thead>
            <tr>
              {manager ? (
                <th scope="col" className="roll__pick">
                  <span className="uv-visually-hidden">Choose</span>
                </th>
              ) : null}
              <th scope="col">Name</th>
              <th scope="col">Unit</th>
              <th scope="col">Rank</th>
              <th scope="col">Service</th>
              {manager ? <th scope="col">Account</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-chosen={chosen.has(r.id) ? '' : undefined}>
                {manager ? (
                  <td className="roll__pick">
                    {invitable(r) ? (
                      <input type="checkbox" aria-label={`Choose ${rollName(r)}`} checked={chosen.has(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} />
                    ) : null}
                  </td>
                ) : null}
                <td className="roll__who">
                  <Link className="roll__name" href={`/workspace/staff/${r.id}`}>
                    {rollName(r)}
                  </Link>
                  <span className="roll__number">{r.staffNumber}</span>
                </td>
                <td className="roll__unit">{r.primaryUnit?.name ?? <span className="roll__none">No unit</span>}</td>
                <td className="roll__rank">{r.rank?.name ?? <span className="roll__none">Not set</span>}</td>
                <td className="roll__svc">
                  <ServiceChip state={r.serviceState} />
                  {r.status && r.status.name !== SERVICE_WORDS[r.serviceState] ? <span className="roll__status">{r.status.name}</span> : null}
                </td>
                {manager ? (
                  <td className="roll__acct">
                    {r.account ? (
                      <>
                        {r.account.state === 'PENDING_ACTIVATION' ? (r.account.invitedAt ? 'Invited' : r.email ? 'Not invited' : 'No email') : ACCOUNT_WORDS[r.account.state]}
                        {r.account.holds.length ? <span className="roll__status">On hold</span> : null}
                      </>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
