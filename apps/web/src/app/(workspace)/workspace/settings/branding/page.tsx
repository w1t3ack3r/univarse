import { ArrowLeft, Notice } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { tenantProfile } from '@/lib/tenant';
import { whoCan } from '../setting-links';
import { Branding } from './Branding';
import '../settings.css';
import '@univarse/ui/letterhead.css';
import './branding.css';

export const metadata: Metadata = { title: 'Branding' };

/** Spec 0050 Q17, Q18: the institution's colour and logo, and its letterhead. */
export default async function BrandingPage() {
  await requireSession();
  const [res, { profile }] = await Promise.all([serverGet((api) => api.GET('/api/v1/letterhead')), tenantProfile()]);
  if (res.status === 403 || res.status === 404) notFound();
  return (
    <div className="page">
      <Link className="back" href="/workspace/settings">
        <ArrowLeft size={18} />
        Settings
      </Link>
      <h1 className="page__title">Branding</h1>
      <p className="page__lede">How your institution looks here, and on the documents UniVarse will make for you.</p>
      {res.status === 200 && res.data && profile ? (
        <Branding brand={profile.branding} shortName={profile.shortName} initial={res.data} who={whoCan('settings.branding.manage')} />
      ) : (
        <Notice requestId={res.requestId}>Your branding couldn’t be loaded. Reload the page to try again.</Notice>
      )}
    </div>
  );
}
