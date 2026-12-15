import { ChevronRight } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { CreateCourse } from './CreateCourse';
import '../../worklist.css';
import '../../programmes/catalogue.css';
import '../courses.css';

export const metadata: Metadata = { title: 'Add a course' };

/** Spec 0047 PR D2: a manager adds a course, owned by any active unit but the institution itself (Q15). */
export default async function NewCoursePage() {
  const me = await requireSession();
  const manager = me.permissions.includes('catalogue.course.manage') || (me.unitPermissions ?? []).includes('catalogue.course.manage');
  if (!manager) notFound();
  const [settings, units] = await Promise.all([serverGet((api) => api.GET('/api/v1/catalogue/settings')), serverGet((api) => api.GET('/api/v1/org/units'))]);
  const owners =
    units.status === 200 && units.data
      ? units.data.data
          .filter((u) => u.parentId !== null && u.state === 'ACTIVE')
          .map((u) => ({ id: u.id, name: u.name, code: u.code }))
          .sort((a, b) => a.name.localeCompare(b.name))
      : [];
  const levels = settings.status === 200 && settings.data ? settings.data.courseLevels.filter((l) => l.status === 'ACTIVE') : [];
  const tags = settings.status === 200 && settings.data ? settings.data.courseTags.filter((t) => t.status === 'ACTIVE') : [];
  return (
    <div className="page catalogue">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href="/workspace/courses">Courses</Link>
        <ChevronRight size={16} />
        <span aria-current="page">Add a course</span>
      </nav>
      <div className="catalogue__intro">
        <h1 className="page__title">Add a course</h1>
        <p className="page__lede">One code, one course, for ever: a retired course keeps its code too.</p>
      </div>
      <CreateCourse units={owners} levels={levels} tags={tags} />
    </div>
  );
}
