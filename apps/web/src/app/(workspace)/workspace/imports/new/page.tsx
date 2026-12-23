import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { NewImport } from '../NewImport';
import { hasScreens, recordsOf } from '../words';
import '../imports.css';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The tab says what's imported: units unless the link asks for staff. */
export async function generateMetadata({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }): Promise<Metadata> {
  const sp = await searchParams;
  return { title: recordsOf(typeof sp.importer === 'string' ? sp.importer : 'org.units').title };
}

/** Spec 0043: a new import of the importer chosen (Structure's "Import units", or the Imports page). */
export default async function NewImportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession();
  const sp = await searchParams;
  const key = typeof sp.importer === 'string' ? sp.importer : 'org.units';
  const importers = await serverGet((api) => api.GET('/api/v1/importers'));
  const importer = importers.status === 200 && importers.data ? importers.data.data.find((i) => i.key === key) : undefined;
  if (!importer || !hasScreens(key)) notFound();
  // Spec 0048 PR D2b: a curriculum import started from a programme's page carries the programme.
  const programme = typeof sp.programme === 'string' && UUID.test(sp.programme) ? sp.programme : undefined;
  return (
    <div className="page page--wide imp">
      <Link className="imp__back" href="/workspace/imports">
        Imports
      </Link>
      <NewImport importer={importer} programme={programme} />
    </div>
  );
}
