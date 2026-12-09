import { ChevronRight } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { CreateProgramme } from './CreateProgramme';
import '../../worklist.css';
import '../catalogue.css';

export const metadata: Metadata = { title: 'Add a programme' };

/** Spec 0047 PR D1: a manager adds a programme. It starts planned; routes, code and status come on its own page. */
export default async function NewProgrammePage() {
  const me = await requireSession();
  const manager = me.permissions.includes('catalogue.programme.manage') || (me.unitPermissions ?? []).includes('catalogue.programme.manage');
  if (!manager) notFound();
  const [settings, units] = await Promise.all([serverGet((api) => api.GET('/api/v1/catalogue/settings')), serverGet((api) => api.GET('/api/v1/org/units'))]);
  const qualifications = settings.status === 200 && settings.data ? settings.data.qualifications.filter((q) => q.offered) : [];
  const owners =
    units.status === 200 && units.data
      ? units.data.data
          .filter((u) => u.parentId !== null && u.state === 'ACTIVE')
          .map((u) => ({ id: u.id, name: u.name, code: u.code }))
          .sort((a, b) => a.name.localeCompare(b.name))
      : [];
  return (
    <div className="page catalogue">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href="/workspace/programmes">Programmes</Link>
        <ChevronRight size={16} />
        <span aria-current="page">Add a programme</span>
      </nav>
      <div className="catalogue__intro">
        <h1 className="page__title">Add a programme</h1>
        <p className="page__lede">It starts planned. Give it its entry routes and a code on its own page, then make it active.</p>
      </div>
      <CreateProgramme qualifications={qualifications} units={owners} />
    </div>
  );
}
