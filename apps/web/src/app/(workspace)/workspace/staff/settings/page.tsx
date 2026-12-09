import { ArrowLeft } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { Settings } from './Settings';
import '../../worklist.css';
import '../staff.css';

export const metadata: Metadata = { title: 'Staff settings' };

/**
 * Q2, Q3, Q11, Q15 (Q27's "Staff settings"): the institution's staff catalogues and its offices, for those who manage
 * them (staff.catalogue.manage, step-up). An office's role also needs identity.role.assign.
 */
export default async function StaffSettingsPage() {
  const me = await requireSession();
  if (!me.permissions.includes('staff.catalogue.manage')) notFound();
  const canGrant = me.permissions.includes('identity.role.assign');
  const [catalogues, offices, unitTypes, roles] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/staff/catalogues')),
    serverGet((api) => api.GET('/api/v1/offices')),
    serverGet((api) => api.GET('/api/v1/org/unit-types')),
    canGrant ? serverGet((api) => api.GET('/api/v1/staff/roles')) : null,
  ]);
  if (catalogues.status !== 200 || !catalogues.data || offices.status !== 200 || !offices.data) notFound();
  return (
    <div className="page page--wide staff">
      <Link className="back" href="/workspace/staff">
        <ArrowLeft size={18} />
        Staff
      </Link>
      <h1 className="page__title">Staff settings</h1>
      <p className="page__lede">The words your institution uses for its staff, and its offices. A change applies from now; records keep what they had.</p>
      <Settings
        catalogues={catalogues.data}
        offices={offices.data.data}
        unitTypes={unitTypes.status === 200 && unitTypes.data ? unitTypes.data.data.filter((t) => t.status === 'ACTIVE') : []}
        roles={roles?.status === 200 && roles.data ? roles.data.data : null}
      />
    </div>
  );
}
