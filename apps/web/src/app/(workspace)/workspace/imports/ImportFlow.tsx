'use client';

import { messageFor } from '@univarse/contracts';
import { Button, buttonClass, Card, Check, Notice, Steps } from '@univarse/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, client, unwrap, type ResponseBody } from '@/lib/client-api';
import { Bridge } from './Bridge';
import { COURSE_BRIDGE } from './course-import';
import { CurriculumBridge } from './curriculum-import';
import { NO_SESSIONS, type InstitutionSessions } from '../calendar/sessions';
import { FieldBridge } from './FieldBridge';
import { PROGRAMME_BRIDGE } from './programme-import';
import { Preview } from './Preview';
import { StaffBridge } from './StaffBridge';
import { BUSY, COURSE_IMPORTER, CURRICULUM_IMPORTER, PROGRAMME_IMPORTER, recordsOf, STAFF_IMPORTER, stepOf, STEPS, type ImportView } from './words';

export type UnitType = ResponseBody<'/api/v1/org/unit-types', 'get'>['data'][number];

const POLL_MS = 1_500;
const longDay = new Intl.DateTimeFormat('en-NG', { dateStyle: 'long', timeZone: 'UTC' });


/**
 * Spec 0043: one import, following its state. The worker reads, checks and writes; the page polls while it does,
 * and shows the step that's the person's: matching the columns (the bridge), or the check and the add.
 */
export function ImportFlow({
  initial,
  types,
  mine = false,
  startSheet,
  startProgramme,
  own = NO_SESSIONS,
}: {
  initial: ImportView;
  types: readonly UnitType[];
  /** Spec 0047 PR D2: the person made this import, so its file is theirs to import another sheet from (E10). */
  mine?: boolean;
  startSheet?: number | undefined;
  /** Spec 0048 PR D2b: the programme whose page a curriculum import started from. */
  startProgramme?: string | undefined;
  /** Spec 0049 Q5: the institution's sessions, for a curriculum's cohort. */
  own?: InstitutionSessions;
}) {
  const [view, setView] = useState(initial);
  const [remapping, setRemapping] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);

  const refresh = useCallback(async () => {
    try {
      setView(await unwrap(client.GET('/api/v1/imports/{id}', { params: { path: { id: initial.id } } })));
    } catch (err) {
      if (err instanceof ApiError) setProblem(err);
    }
  }, [initial.id]);

  useEffect(() => {
    if (!BUSY.has(view.state)) return;
    const t = setTimeout(() => void refresh(), POLL_MS);
    return () => clearTimeout(t);
  }, [view, refresh]);

  const changed = (v: ImportView) => {
    setProblem(null);
    setRemapping(false);
    setView(v);
  };

  const cancel = async () => {
    setProblem(null);
    try {
      changed(await unwrap(client.POST('/api/v1/imports/{id}/cancel', { params: { path: { id: view.id } } })));
    } catch (err) {
      setProblem(err instanceof ApiError ? err : new ApiError(0, undefined, undefined));
    }
  };

  const mapping = view.state === 'MAPPING' || (view.state === 'PREVIEW_READY' && remapping);
  const words = recordsOf(view.importer);
  const isStaff = view.importer === STAFF_IMPORTER;
  const isProgrammes = view.importer === PROGRAMME_IMPORTER;
  const isCourses = view.importer === COURSE_IMPORTER;
  const isCurriculum = view.importer === CURRICULUM_IMPORTER;
  // A curriculum's draft is on its programme's page.
  const programmeId = view.mapping?.layout.kind === 'curriculum' ? view.mapping.layout.programmeId : null;
  const router = useRouter();
  // Q28: one sheet at a time; the workbook's next sheet with rows, after this import's, is another import of the same file.
  // Only the person who uploaded it may use the file again.
  const nextSheet = !mine ? null : (view.sheets ?? []).find((s) => s.rows > 0 && !s.hidden && s.index > (view.mapping?.sheet ?? -1)) ?? null;
  const [another, setAnother] = useState(false);
  const anotherSheet = async () => {
    setAnother(true);
    setProblem(null);
    try {
      const next = await unwrap(client.POST('/api/v1/imports', { body: { importer: view.importer, fileId: view.fileId } }));
      router.push(`/workspace/imports/${next.id}${nextSheet ? `?sheet=${String(nextSheet.index)}` : ''}`);
    } catch (err) {
      setProblem(err instanceof ApiError ? err : new ApiError(0, undefined, undefined));
      setAnother(false);
    }
  };
  const busy =
    view.state === 'READING'
      ? `Reading ${view.fileName || 'the file'}…`
      : view.state === 'VALIDATING'
        ? words.checking
        : view.batches && view.batches.total > 1
          ? `${words.adding.replace('…', '')}: ${String(view.batches.done)} of ${String(view.batches.total)} batches done…`
          : words.adding;
  const step = mapping ? 1 : stepOf(view.state);
  const again = '/workspace/imports/new?importer=' + encodeURIComponent(view.importer);

  return (
    <>
      <div className="imp__head imp__head--flow">
        <div>
          <h1 className="page__title">{words.title}</h1>
          <p className="imp__file">{view.fileName}</p>
        </div>
        <Steps steps={STEPS} current={step} />
      </div>
      {problem ? <Notice requestId={problem.requestId}>{problem.code ? messageFor(problem.code) : problem.message}</Notice> : null}

      {view.state === 'READING' || view.state === 'VALIDATING' || view.state === 'COMMITTING' ? (
        <Card className="imp-busy">
          <span className="uv-btn__spinner imp-busy__spin" aria-hidden="true" />
          <p role="status">{busy}</p>
          {view.state === 'COMMITTING' && view.batches && view.batches.total > 1 ? (
            <span className="imp-drop__bar imp-busy__bar" role="progressbar" aria-label="Batches added" aria-valuemin={0} aria-valuemax={view.batches.total} aria-valuenow={view.batches.done}>
              <span className="imp-drop__fill" style={{ transform: `scaleX(${String(view.batches.done / view.batches.total)})` }} />
            </span>
          ) : null}
        </Card>
      ) : null}

      {mapping && isStaff ? <StaffBridge view={view} onMapped={changed} onCancel={remapping ? () => setRemapping(false) : () => void cancel()} cancelLabel={remapping ? 'Keep the matching' : 'Cancel the import'} /> : null}
      {mapping && isProgrammes ? <FieldBridge config={PROGRAMME_BRIDGE} view={view} onMapped={changed} onCancel={remapping ? () => setRemapping(false) : () => void cancel()} cancelLabel={remapping ? 'Keep the matching' : 'Cancel the import'} /> : null}
      {mapping && isCourses ? (
        <FieldBridge
          config={COURSE_BRIDGE}
          view={view}
          onMapped={changed}
          onCancel={remapping ? () => setRemapping(false) : () => void cancel()}
          cancelLabel={remapping ? 'Keep the matching' : 'Cancel the import'}
          startSheet={startSheet}
        />
      ) : null}
      {mapping && isCurriculum ? (
        <CurriculumBridge
          view={view}
          onMapped={changed}
          onCancel={remapping ? () => setRemapping(false) : () => void cancel()}
          cancelLabel={remapping ? 'Keep the matching' : 'Cancel the import'}
          startProgramme={startProgramme}
          own={own}
        />
      ) : null}
      {mapping && !isStaff && !isProgrammes && !isCourses && !isCurriculum ? <Bridge view={view} types={types} onMapped={changed} onCancel={remapping ? () => setRemapping(false) : () => void cancel()} cancelLabel={remapping ? 'Keep the matching' : 'Cancel the import'} /> : null}

      {view.state === 'PREVIEW_READY' && !remapping ? <Preview view={view} types={types} onChanged={changed} onRemap={() => setRemapping(true)} onCancel={() => void cancel()} /> : null}

      {view.state === 'DONE' ? (
        <Card className="imp-done">
          <span className="uv-icon-tile imp-done__tile">
            <Check />
          </span>
          <div className="imp-done__text">
            <h2 className="imp-done__title">{words.count(view.createdCount ?? 0)} added</h2>
            {isCurriculum ? (
              (view.createdCount ?? 0) > 0 ? (
                <p>It’s a draft: check it on its page, then submit it for review.</p>
              ) : (
                <p>A version of this programme for this cohort already holds these courses, so nothing new was made.</p>
              )
            ) : (
              <p>{view.takesEffect ? `${words.since} ${longDay.format(new Date(`${view.takesEffect}T00:00:00Z`))}.` : `${words.since} today.`}</p>
            )}
            {isStaff ? <p>Nobody has been emailed yet. Invite them from Staff when you’re ready.</p> : null}
          </div>
          <div className="imp-done__actions">
            <Link className={buttonClass('action')} href={isStaff ? '/workspace/staff?invitable=true' : isCurriculum && programmeId ? `/workspace/programmes/${programmeId}` : words.href}>
              {words.where}
            </Link>
            {isCourses && nextSheet ? (
              <Button type="button" variant="plain" pending={another} onClick={() => void anotherSheet()}>
                Import another sheet from this file
              </Button>
            ) : null}
            <Link className={buttonClass('plain')} href={again}>
              Import another file
            </Link>
          </div>
          {isCourses && nextSheet ? <p className="imp-done__next">Next in the workbook: “{nextSheet.name}”, {nextSheet.rows.toLocaleString('en-NG')} rows.</p> : null}
        </Card>
      ) : null}

      {view.state === 'FAILED' || view.state === 'CANCELLED' || view.state === 'EXPIRED' ? (
        <Card className="imp-ended">
          <Notice tone={view.state === 'FAILED' ? 'danger' : 'info'}>
            {view.state === 'FAILED'
              ? messageFor(view.failure ?? 'import.failed')
              : view.state === 'CANCELLED'
                ? 'This import was cancelled. Nothing was added.'
                : 'This import was left unfinished for 7 days, so it expired. Nothing was added.'}
          </Notice>
          <Link className={buttonClass('action')} href={again}>
            Start a new import
          </Link>
        </Card>
      ) : null}
    </>
  );
}
