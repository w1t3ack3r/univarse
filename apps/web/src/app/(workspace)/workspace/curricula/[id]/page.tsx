import { AlertCircle, Check, ChevronRight, InfoCircle } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { appliesFrom, STATUSES } from '../words';
import { ChangesSection } from './Changes';
import { Review } from './Review';
import { Contents } from './Contents';
import { VersionActions } from './VersionActions';
import '../../worklist.css';
import '../../programmes/catalogue.css';
import '../curricula.css';

export const metadata: Metadata = { title: 'Curriculum' };

/** What a status means for the version's contents, said once under its heading. */
const STATE_NOTES: Partial<Record<string, string>> = {
  IN_REVIEW: 'It’s being reviewed, so its contents can’t change until it’s returned or decided.',
  APPROVED: 'It’s approved and waits to be published. Its contents no longer change.',
  PUBLISHED: 'Published versions never change. To change this curriculum, make a new version from it.',
  REJECTED: 'It was turned down and stays as it was. Make a new version from it to try again.',
};

/**
 * Spec 0048 PR D1, Q25: one curriculum version. Its levels as a column of cards, each with its periods; per period, the
 * courses (code, title, units, what each is), its electives with their bounds, and its units in all; prerequisites
 * beside their courses; the requirements; the checks; and what changed since the version it was copied from. A draft
 * is edited here, one period at a time. What's drawn follows `can`; the API decides every change.
 */
export default async function CurriculumPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireSession();
  const found = await serverGet((api) => api.GET('/api/v1/curricula/{id}', { params: { path: { id } } }));
  if (found.status !== 200 || !found.data) notFound();
  const v = found.data;
  const [changes, programme] = await Promise.all([
    v.copiedFrom ? serverGet((api) => api.GET('/api/v1/curricula/{id}/changes', { params: { path: { id } } })) : null,
    serverGet((api) => api.GET('/api/v1/programmes/{id}', { params: { path: { id: v.programme.id } } })),
  ]);
  // The levels the programme spans (two semesters a level), and any other that holds something; all of them if unknown.
  const span = programme.status === 200 && programme.data ? Math.ceil(programme.data.normalSemesters / 2) : null;
  const note = STATE_NOTES[v.status];
  const errors = v.checks?.errors ?? [];
  const warnings = v.checks?.warnings ?? [];

  return (
    <div className="page page--wide catalogue curriculum">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href="/workspace/programmes">Programmes</Link>
        <ChevronRight size={16} />
        <Link href={`/workspace/programmes/${v.programme.id}`}>{v.programme.name}</Link>
        <ChevronRight size={16} />
        <span aria-current="page">Curriculum {v.label}</span>
      </nav>

      <header className="uv-card phead vhead">
        <div className="phead__title">
          <h1 className="phead__name">Curriculum {v.label}</h1>
          <p className="phead__award">
            {v.programme.award} {v.programme.name}
            {v.programme.code ? ` · ${v.programme.code}` : ''}
          </p>
          <p className="vhead__applies">{appliesFrom(v.cohort)}</p>
        </div>
        <div className="phead__chips">
          <span className={`vstatus vstatus--${v.status.toLowerCase()}`}>{STATUSES[v.status]}</span>
          {v.current ? (
            <span className="vstatus vstatus--current">
              <Check size={14} aria-hidden="true" />
              New students get this one now
            </span>
          ) : null}
          {v.edition ? <span className="phead__fact">{v.edition}</span> : null}
        </div>
        {v.copiedFrom ? (
          <p className="phead__owner">
            Made from{' '}
            <Link className="plain-row__link" href={`/workspace/curricula/${v.copiedFrom.id}`}>
              version {v.copiedFrom.label}
            </Link>{' '}
            ({v.copiedFrom.cohort})
          </p>
        ) : null}
        {v.createdBy ? <p className="phead__owner">Prepared by {v.createdBy.displayName}</p> : null}
        {v.notes ? <p className="phead__about">{v.notes}</p> : null}
        {note ? <p className="vhead__state">{note}</p> : null}
        {v.can.edit || v.can.copy || v.can.delete ? <VersionActions v={v} /> : null}
      </header>

      {errors.length > 0 || warnings.length > 0 ? (
        <section className="uv-card pcard vchecks" aria-labelledby="checks-title">
          <h2 id="checks-title" className="pcard__title">
            {v.status === 'DRAFT' || v.status === 'RETURNED' ? 'Before it goes for review' : 'What the checks found'}
          </h2>
          {errors.length > 0 ? (
            <div className="vchecks__group">
              <p className="vchecks__lede">
                <AlertCircle size={18} aria-hidden="true" />
                {errors.length === 1 ? 'One thing to fix before it can be submitted:' : `${String(errors.length)} things to fix before it can be submitted:`}
              </p>
              <ul className="vchecks__list vchecks__list--error">
                {errors.map((p, i) => (
                  <li key={`e${String(i)}`}>{p.message}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {warnings.length > 0 ? (
            <div className="vchecks__group">
              <p className="vchecks__lede">
                <InfoCircle size={18} aria-hidden="true" />
                {warnings.length === 1 ? 'One thing the reviewers will see:' : `${String(warnings.length)} things the reviewers will see:`}
              </p>
              <ul className="vchecks__list">
                {warnings.map((p, i) => (
                  <li key={`w${String(i)}`}>{p.message}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      <Review v={v} />

      <Contents v={v} span={span} />

      {changes?.status === 200 && changes.data ? <ChangesSection changes={changes.data} v={v} /> : null}
    </div>
  );
}
