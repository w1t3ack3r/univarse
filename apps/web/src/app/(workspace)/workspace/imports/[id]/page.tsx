import type { Metadata } from 'next';
import { institutionSessions } from '../../calendar/institution-sessions';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { ImportFlow } from '../ImportFlow';
import { hasScreens } from '../words';
import '../imports.css';

export const metadata: Metadata = { title: 'Import' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Spec 0043: one import, from its file to the units it added. The page follows the import's state. */
export default async function ImportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ sheet?: string | string[]; programme?: string | string[] }> }) {
  const me = await requireSession();
  const { id } = await params;
  const { sheet, programme } = await searchParams;
  // Spec 0048 PR D2b: the programme whose page a curriculum import started from, for its matching.
  const startProgramme = typeof programme === 'string' && UUID.test(programme) ? programme : undefined;
  // Spec 0047 PR D2 (E10): the workbook's sheet to open first, when this import is another sheet of a file imported before.
  const startSheet = typeof sheet === 'string' && /^[0-9]{1,3}$/.test(sheet) ? Number(sheet) : undefined;
  if (!UUID.test(id)) notFound();
  const [view, types] = await Promise.all([serverGet((api) => api.GET('/api/v1/imports/{id}', { params: { path: { id } } })), serverGet((api) => api.GET('/api/v1/org/unit-types'))]);
  if (view.status !== 200 || !view.data || !hasScreens(view.data.importer)) notFound();
  return (
    <div className="page page--wide imp">
      <Link className="imp__back" href="/workspace/imports">
        Imports
      </Link>
      <ImportFlow initial={view.data} types={types.status === 200 && types.data ? types.data.data : []} mine={view.data.createdBy.id === me.id} startSheet={startSheet} startProgramme={startProgramme} own={await institutionSessions()} />
    </div>
  );
}
