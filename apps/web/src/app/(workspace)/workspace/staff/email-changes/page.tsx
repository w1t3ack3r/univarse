import { ArrowLeft, Card, Check, Mail } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { instant } from '../words';
import { Decide } from './Decide';
import '../../worklist.css';
import '../staff.css';

export const metadata: Metadata = { title: 'Email changes to approve' };

/**
 * Q10: an email change on an account that bears authority, before it's activated, waits for a second person. Those who
 * manage the person's profile see the changes here: someone else's to approve (step-up) or reject, their own as waiting.
 */
export default async function EmailChangesPage() {
  await requireSession();
  const res = await serverGet((api) => api.GET('/api/v1/staff/email-changes'));
  if (res.status !== 200 || !res.data) notFound();
  const theirs = res.data.data.filter((c) => !c.mine);
  const mine = res.data.data.filter((c) => c.mine);
  return (
    <div className="page staff">
      <Link className="back" href="/workspace/staff">
        <ArrowLeft size={18} />
        Staff
      </Link>
      <h1 className="page__title">Email changes to approve</h1>
      <p className="page__lede">A new email on an account with authority takes a second person’s yes before it’s used: an invitation sent there would hand over that authority.</p>
      {theirs.length === 0 ? (
        <p className="desk__clear">
          <span className="desk__clear-mark" aria-hidden="true">
            <Check size={18} />
          </span>
          No change is waiting for you.
        </p>
      ) : (
        <Card>
          <ul className="plain-rows">
            {theirs.map((c) => (
              <li key={c.id} className="plain-row plain-row--split">
                <span className="plain-row__text">
                  <Link className="plain-row__main plain-row__link" href={`/workspace/staff/${c.staff.id}`}>
                    {c.staff.name}
                  </Link>
                  <span className="plain-row__meta">
                    {c.staff.staffNumber} · asked {instant(c.requestedAt)}
                  </span>
                  <span className="change__email">
                    <Mail size={16} />
                    {c.newEmail}
                  </span>
                </span>
                <Decide id={c.id} name={c.staff.name} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      {mine.length ? (
        <section className="roll" aria-labelledby="mine-title">
          <h2 id="mine-title" className="section-title">
            Yours, waiting for someone else
          </h2>
          <Card>
            <ul className="plain-rows">
              {mine.map((c) => (
                <li key={c.id} className="plain-row">
                  <span className="plain-row__main">{c.staff.name}</span>
                  <span className="plain-row__meta">
                    {c.newEmail} · asked {instant(c.requestedAt)}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      ) : null}
    </div>
  );
}
