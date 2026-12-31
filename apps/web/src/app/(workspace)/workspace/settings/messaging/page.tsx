import { ArrowLeft, Notice } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { whoCan } from '../setting-links';
import { Messaging } from './Messaging';
import '../settings.css';

export const metadata: Metadata = { title: 'Email and SMS' };

/** Spec 0050 Q15, Q16: how the institution's messages are signed. */
export default async function MessagingPage() {
  await requireSession();
  const res = await serverGet((api) => api.GET('/api/v1/messaging/identity'));
  if (res.status === 403 || res.status === 404) notFound();
  return (
    <div className="page">
      <Link className="back" href="/workspace/settings">
        <ArrowLeft size={18} />
        Settings
      </Link>
      <h1 className="page__title">Email and SMS</h1>
      <p className="page__lede">How your students and staff know a message is from you, and where their replies go.</p>
      {res.status === 200 && res.data ? (
        <Messaging initial={res.data} who={whoCan('settings.branding.manage')} />
      ) : (
        <Notice requestId={res.requestId}>These settings couldn’t be loaded. Reload the page to try again.</Notice>
      )}
    </div>
  );
}
