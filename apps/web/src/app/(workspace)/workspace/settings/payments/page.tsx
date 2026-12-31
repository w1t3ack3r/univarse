import { PROVIDERS } from '@univarse/contracts';
import { ArrowLeft, Notice } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { whoCan } from '../setting-links';
import { Connections } from './Connections';
import '../settings.css';

export const metadata: Metadata = { title: 'Payment connections' };

/** Spec 0050 Q9 to Q14: the payment providers an institution has connected. The API never sends a secret, so none is here. */
export default async function PaymentConnectionsPage() {
  await requireSession();
  const res = await serverGet((api) => api.GET('/api/v1/integrations'));
  if (res.status === 403 || res.status === 404) notFound();
  return (
    <div className="page">
      <Link className="back" href="/workspace/settings">
        <ArrowLeft size={18} />
        Settings
      </Link>
      <h1 className="page__title">Payment connections</h1>
      <p className="page__lede">Connect the providers your institution will collect fees through, with their test details. No payment is taken yet: that starts with Bursary.</p>
      {res.status === 200 && res.data ? (
        <Connections initial={res.data.data.filter((c) => c.provider in PROVIDERS)} canManage={res.data.canManage} who={whoCan('settings.integration.manage')} />
      ) : (
        <Notice requestId={res.requestId}>Your connections couldn’t be loaded. Reload the page to try again.</Notice>
      )}
    </div>
  );
}
