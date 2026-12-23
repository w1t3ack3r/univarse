import { ChevronRight, Notice } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { AcademicSettings } from './AcademicSettings';
import { CalendarTypes } from './CalendarTypes';
import { CurriculumChain } from './CurriculumChain';
import '../worklist.css';
import '../programmes/catalogue.css';
import '../curricula/curricula.css';

export const metadata: Metadata = { title: 'Academic settings' };

/**
 * Spec 0047 PR D1: the institution's academic lists. Reading them is for anyone who reads programmes; changing them is
 * for the institution's own administrators (catalogue.settings.manage). The API decides both.
 */
export default async function AcademicSettingsPage() {
  await requireSession();
  const [settings, units, chain, calendarTypes] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/catalogue/settings')),
    serverGet((api) => api.GET('/api/v1/org/units')),
    // Spec 0048 Q16: the curriculum approval chain, Academics' own; answered only while Academics is on.
    serverGet((api) => api.GET('/api/v1/curriculum/chain')),
    // Spec 0049 Q8: the calendar's period and window types (Core's), for everyone who reads the calendar.
    serverGet((api) => api.GET('/api/v1/calendar/types')),
  ]);
  if (settings.status === 403 || settings.status === 404) notFound();
  const teaching =
    units.status === 200 && units.data
      ? units.data.data
          .filter((u) => u.parentId !== null && u.state === 'ACTIVE')
          .map((u) => ({ id: u.id, name: u.name, code: u.code }))
          .sort((a, b) => a.name.localeCompare(b.name))
      : [];
  return (
    <div className="page page--wide catalogue">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href="/workspace/programmes">Programmes</Link>
        <ChevronRight size={16} />
        <span aria-current="page">Academic settings</span>
      </nav>
      <div className="catalogue__intro">
        <h1 className="page__title">Academic settings</h1>
        <p className="page__lede">The lists programmes and courses are built from. Entries are archived, never deleted: records point at them.</p>
      </div>
      {settings.status === 200 && settings.data ? (
        <AcademicSettings settings={settings.data} units={teaching} />
      ) : (
        <Notice requestId={settings.requestId}>The academic lists couldn’t be loaded. Reload the page to try again.</Notice>
      )}
      {chain.status === 200 && chain.data ? <CurriculumChain chain={chain.data} /> : null}
      {calendarTypes.status === 200 && calendarTypes.data ? <CalendarTypes types={calendarTypes.data} /> : null}
    </div>
  );
}
