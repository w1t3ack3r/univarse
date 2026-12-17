import { importerTemplateUrl } from '@univarse/api-client';
import { buttonClass, Card, Download, FileText, Notice, Upload } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { at, hasScreens, recordsOf, STAFF_IMPORTER, STATE_WORDS, type ImportState } from './words';
import './imports.css';

export const metadata: Metadata = { title: 'Imports' };

const TONE: Record<ImportState, 'wait' | 'ok' | 'bad' | 'todo' | 'off'> = {
  READING: 'wait',
  MAPPING: 'todo',
  VALIDATING: 'wait',
  PREVIEW_READY: 'todo',
  COMMITTING: 'wait',
  DONE: 'ok',
  FAILED: 'bad',
  CANCELLED: 'off',
  EXPIRED: 'off',
};

/**
 * Spec 0043 (P2-S2 PR B): recent imports, newest first (the person's own, and everyone's for an importer they may use
 * across the institution, Q13), and where a new one starts. With no importer they may use, the page isn't theirs.
 */
export default async function ImportsPage() {
  await requireSession();
  const [importers, list] = await Promise.all([serverGet((api) => api.GET('/api/v1/importers')), serverGet((api) => api.GET('/api/v1/imports', { params: { query: { limit: '50' } } }))]);
  const usable = importers.status === 200 && importers.data ? importers.data.data.filter((i) => hasScreens(i.key)) : [];
  if (usable.length === 0) notFound();
  const titles = new Map(usable.map((i) => [i.key, i.title]));
  const items = list.status === 200 && list.data ? list.data.data.filter((i) => hasScreens(i.importer)) : [];
  // Spec 0048 PR D2b: someone who imports only curricula starts from a programme's page.
  const curriculaOnly = !usable.some((i) => i.key === 'org.units' || i.key === STAFF_IMPORTER);

  return (
    <div className="page page--wide imp">
      <div className="imp__head">
        <div>
          <h1 className="page__title">Imports</h1>
          <p className="page__lede">Bring the institution’s records in from a spreadsheet. Every row is checked and shown to you before anything is added.</p>
        </div>
        <div className="imp__starts">
          {usable.some((i) => i.key === STAFF_IMPORTER) ? (
            <Link href={`/workspace/imports/new?importer=${STAFF_IMPORTER}`} className={buttonClass(usable.some((i) => i.key === 'org.units') ? 'quiet' : 'action')}>
              <Upload size={20} />
              Import staff
            </Link>
          ) : null}
          {usable.some((i) => i.key === 'org.units') ? (
            <Link href="/workspace/imports/new?importer=org.units" className={buttonClass('action')}>
              <Upload size={20} />
              Import units
            </Link>
          ) : null}
        </div>
      </div>

      {list.status !== 200 ? <Notice requestId={list.requestId}>Your imports couldn’t be loaded. Reload the page to try again.</Notice> : null}

      {items.length === 0 && list.status === 200 && curriculaOnly ? (
        <Card className="imp-empty">
          <span className="uv-icon-tile">
            <FileText />
          </span>
          <div className="imp-empty__text">
            <h2 className="imp-empty__title">No imports yet</h2>
            <p>A curriculum is imported from its programme’s page: open the programme, then choose Import from a spreadsheet under its Curricula.</p>
          </div>
          <Link className={buttonClass('quiet')} href="/workspace/programmes">
            Open Programmes
          </Link>
        </Card>
      ) : null}

      {items.length === 0 && list.status === 200 && !curriculaOnly ? (
        <Card className="imp-empty">
          <span className="uv-icon-tile">
            <FileText />
          </span>
          <div className="imp-empty__text">
            <h2 className="imp-empty__title">No imports yet</h2>
            <p>
              Start from the UniVarse template: fill in one row for each {usable.some((i) => i.key === 'org.units') ? 'unit' : 'person'}, then upload it. A spreadsheet of your own works too; you’ll
              match its columns to UniVarse’s.
            </p>
          </div>
          <a className={buttonClass('quiet')} href={importerTemplateUrl(usable.some((i) => i.key === 'org.units') ? 'org.units' : STAFF_IMPORTER) ?? undefined} download>
            <Download size={20} />
            Download the template
          </a>
        </Card>
      ) : null}

      {items.length ? (
        <section aria-labelledby="imp-list-title">
          <h2 id="imp-list-title" className="section-title">
            Recent imports
          </h2>
          <Card>
            <ul className="list">
              {items.map((i) => (
                <li key={i.id} className="list__row imp-row">
                  <span className="list__text">
                    <Link className="list__title imp-row__name" href={`/workspace/imports/${i.id}`}>
                      {i.fileName || 'Untitled file'}
                    </Link>
                    <span className="list__meta">
                      {titles.get(i.importer) ?? i.importer} · {at(i.createdAt)}
                      {i.createdBy.displayName ? ` · ${i.createdBy.displayName}` : ''}
                    </span>
                  </span>
                  <span className="imp-row__end">
                    {i.state === 'DONE' && i.createdCount !== null ? <span className="imp-row__count">{recordsOf(i.importer).count(i.createdCount)} added</span> : null}
                    {i.state === 'PREVIEW_READY' && i.counts && i.counts.toCreate > 0 ? <span className="imp-row__count">{recordsOf(i.importer).count(i.counts.toCreate)} to add</span> : null}
                    <span className={`status imp-status imp-status--${TONE[i.state]}`}>{i.state === 'PREVIEW_READY' && i.counts?.toCreate === 0 ? 'Nothing new' : STATE_WORDS[i.state]}</span>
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
