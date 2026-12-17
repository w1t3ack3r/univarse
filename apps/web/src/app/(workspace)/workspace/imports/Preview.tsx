'use client';

import { importNoteMessage, messageFor } from '@univarse/contracts';
import { Button, Card, Download, Notice } from '@univarse/ui';
import { TextField } from '@univarse/ui/client';
import { useEffect, useRef, useState } from 'react';
import { useStepUp } from '@/components/StepUp';
import { ApiError, client, importReportUrl, unwrap } from '@/lib/client-api';
import type { UnitType } from './ImportFlow';
import { CourseCells, courseChoices, COURSE_VALUE_FIELDS, StruckQuestion } from './course-import';
import { CurriculumCells, CurriculumQuestions, useLevels } from './curriculum-import';
import { HeldValues } from './HeldValues';
import { ProgrammeCells, programmeChoices, PROGRAMME_VALUE_FIELDS } from './programme-import';
import { StaffHeld } from './StaffHeld';
import { at, COURSE_IMPORTER, CURRICULUM_IMPORTER, OUTCOME_WORDS, PROGRAMME_IMPORTER, recordsOf, rows as rowsWord, STAFF_IMPORTER, today, type ImportRow, type ImportView, type Outcome } from './words';

const PAGE = 100;
const FILTERS: readonly (Outcome | 'ALL')[] = ['ALL', 'CREATE', 'EXISTS', 'SKIPPED', 'ERROR'];
const TYPE_FROM = { column: 'from the file', name: 'from its name', level: 'from its level', default: 'by default' } as const;

/**
 * The check (spec 0043 Q5–Q10, Q12): the counts, every row's outcome with why, the report of the rows in error, and
 * the add: a day the records take effect (today or earlier), skipping the rows in error when there are some, a fresh
 * step-up. The worker writes; the page follows. Spec 0044 Q23: a staff import also holds the add while a value isn't
 * matched or a proposed name split isn't confirmed, and shows each row as the person it makes.
 */
export function Preview({ view, types, onChanged, onRemap, onCancel }: { view: ImportView; types: readonly UnitType[]; onChanged: (v: ImportView) => void; onRemap: () => void; onCancel: () => void }) {
  const counts = view.counts ?? { rows: 0, toCreate: 0, existing: 0, skipped: 0, errors: 0 };
  const [filter, setFilter] = useState<Outcome | 'ALL'>(counts.errors ? 'ERROR' : 'ALL');
  const [list, setList] = useState<ImportRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [day, setDay] = useState(today());
  const [skip, setSkip] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<{ text: string; requestId?: string | undefined } | null>(view.failure ? { text: messageFor(view.failure) } : null);
  const key = useRef(crypto.randomUUID());
  const stepUp = useStepUp();
  const typeName = new Map(types.map((t) => [t.id, t.name]));
  const words = recordsOf(view.importer);
  const isStaff = view.importer === STAFF_IMPORTER;
  const isProgrammes = view.importer === PROGRAMME_IMPORTER;
  const isCourses = view.importer === COURSE_IMPORTER;
  const isCurriculum = view.importer === CURRICULUM_IMPORTER;
  // Spec 0048: a curriculum's levels, named as its programme names them.
  const levels = useLevels(isCurriculum && view.mapping?.layout.kind === 'curriculum' ? view.mapping.layout.programmeId : null);
  const held =
    (view.held?.values ?? 0) + (view.held?.names ?? 0) + (view.held?.struck ?? 0) + (view.held?.units ?? 0) + (view.held?.asterisk ?? 0) + (view.held?.electives ?? 0);

  const load = (outcome: Outcome | 'ALL', after: string | null) => {
    setLoading(true);
    return unwrap(client.GET('/api/v1/imports/{id}/rows', { params: { path: { id: view.id }, query: { limit: String(PAGE), ...(outcome === 'ALL' ? {} : { outcome }), ...(after ? { cursor: after } : {}) } } }))
      .then((p) => {
        setList((prev) => (after ? [...prev, ...p.data] : p.data));
        setCursor(p.page.nextCursor);
      })
      .catch((err: unknown) => {
        const e = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
        setProblem({ text: e.code ? messageFor(e.code) : e.message, requestId: e.requestId });
      })
      .finally(() => setLoading(false));
  };
  useEffect(() => {
    void load(filter, null);
  }, [filter, view.id, view.version]);

  // Rows in error hold the add until the person chooses to leave them out (Q10); unmatched values and unconfirmed
  // name splits hold it until they're settled (spec 0044 Q23).
  const blocked = (counts.errors > 0 && !skip) || held > 0;
  const add = async () => {
    setProblem(null);
    setPending(true);
    try {
      const v = await stepUp(() =>
        unwrap(
          client.POST('/api/v1/imports/{id}/commit', {
            params: { path: { id: view.id }, header: { 'If-Match': `"v${String(view.version)}"`, 'Idempotency-Key': key.current } },
            body: { takesEffect: day, skipRowsInError: skip },
          }),
        ),
      );
      if (v) onChanged(v);
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
      key.current = crypto.randomUUID();
      setProblem({ text: e.code ? messageFor(e.code) : e.message, requestId: e.requestId });
    } finally {
      setPending(false);
    }
  };

  const countOf: Record<Outcome | 'ALL', number> = { ALL: counts.rows, CREATE: counts.toCreate, EXISTS: counts.existing, SKIPPED: counts.skipped, ERROR: counts.errors };

  return (
    <div className="check">
      <div className="check__main">
        {view.mapping?.fromTemplate ? (
          <Notice tone="success">
            UniVarse recognised its own template, so the columns were matched for you.{' '}
            <button type="button" className="uv-link" onClick={onRemap}>
              Match them yourself
            </button>
          </Notice>
        ) : null}
        {view.sameFileBefore ? (
          <Notice tone="info">
            This file was imported before, on {at(view.sameFileBefore.at)}.{' '}
            {isCurriculum ? 'A version that already holds these courses for the cohort is left as it is.' : `${isStaff ? 'Staff' : isProgrammes ? 'Programmes' : isCourses ? 'Courses' : 'Units'} already in UniVarse are left as they are.`}
          </Notice>
        ) : null}
        {isStaff && view.held ? <StaffHeld view={view} onChanged={onChanged} /> : null}
        {isProgrammes && view.held && view.held.values > 0 ? <HeldValues view={view} fields={PROGRAMME_VALUE_FIELDS} load={programmeChoices} onChanged={onChanged} /> : null}
        {isCourses && view.held && view.held.values > 0 ? <HeldValues view={view} fields={COURSE_VALUE_FIELDS} load={courseChoices} onChanged={onChanged} /> : null}
        {isCourses ? <StruckQuestion view={view} onChanged={onChanged} /> : null}
        {isCurriculum ? <CurriculumQuestions view={view} onChanged={onChanged} levels={levels} /> : null}

        <div className="check__filters" role="group" aria-label="Show rows">
          {FILTERS.map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} className={`check__filter check__filter--${f.toLowerCase()}`} onClick={() => setFilter(f)} disabled={f !== 'ALL' && countOf[f] === 0}>
              <span className="check__count">{countOf[f].toLocaleString('en-NG')}</span>
              <span>{f === 'ALL' ? 'All rows' : OUTCOME_WORDS[f]}</span>
            </button>
          ))}
        </div>

        <Card className="check__table-card">
          <table className="check__table" role="table">
            <caption className="uv-visually-hidden">The rows of the file and what the import does with each</caption>
            <thead>
              <tr role="row">
                <th scope="col" role="columnheader">Row</th>
                <th scope="col" role="columnheader">{isStaff ? 'Person' : isProgrammes ? 'Programme' : isCourses ? 'Course' : isCurriculum ? 'Courses' : 'Unit'}</th>
                <th scope="col" role="columnheader">{isStaff ? 'Unit and post' : isProgrammes ? 'Owner, duration and ways in' : isCourses ? 'Owner, units and level' : isCurriculum ? 'Where, what and what it needs' : 'Type'}</th>
                <th scope="col" role="columnheader">What happens</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.n} role="row">
                  <td className="check__n" role="cell">{r.n}</td>
                  {r.staff ? (
                    <StaffCells s={r.staff} />
                  ) : r.programme ? (
                    <ProgrammeCells p={r.programme} />
                  ) : r.course ? (
                    <CourseCells c={r.course} />
                  ) : r.curriculum ? (
                    <CurriculumCells c={r.curriculum} levels={levels} />
                  ) : (
                    <>
                  <td role="cell">
                    {r.unit ? (
                      <>
                        <span className="check__name">{r.unit.name}</span>
                        {r.unit.code ? <span className="check__code">{r.unit.code}</span> : null}
                      </>
                    ) : (
                      <span className="check__cells">{r.cells.filter(Boolean).join(' · ') || 'Empty row'}</span>
                    )}
                  </td>
                  <td role="cell">
                    {r.unit?.typeId ? (
                      <>
                        {typeName.get(r.unit.typeId) ?? 'A type'}
                        {r.unit.typeFrom ? <span className="check__from"> {TYPE_FROM[r.unit.typeFrom]}</span> : null}
                      </>
                    ) : (
                      <span className="check__from">None</span>
                    )}
                  </td>
                    </>
                  )}
                  <td role="cell">
                    <span className={`check__outcome check__outcome--${r.outcome.toLowerCase()}`}>{OUTCOME_WORDS[r.outcome]}</span>
                    {r.errors.map((e, n) => (
                      <span key={`e${String(n)}`} className="check__note check__note--error">
                        {importNoteMessage(e.code)}
                        {e.detail ? ` (${e.detail})` : ''}
                      </span>
                    ))}
                    {r.warnings.map((w, n) => (
                      <span key={`w${String(n)}`} className="check__note">
                        {importNoteMessage(w.code)}
                        {w.detail ? ` (${w.detail})` : ''}
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && list.length === 0 ? <p className="check__empty">No rows here.</p> : null}
          {cursor ? (
            <Button type="button" variant="plain" pending={loading} onClick={() => void load(filter, cursor)}>
              Show more rows
            </Button>
          ) : null}
        </Card>
      </div>

      <aside className="check__side" aria-labelledby="check-add-title">
        <Card className="check__add">
          <h2 id="check-add-title" className="check__add-title">
            {isCurriculum ? (counts.toCreate ? 'A draft to make' : 'No draft to make') : counts.toCreate ? `${words.count(counts.toCreate)} to add` : 'Nothing new to add'}
          </h2>
          <p className="check__add-text">
            {rowsWord(counts.rows)} read: {counts.toCreate.toLocaleString('en-NG')} new, {counts.existing.toLocaleString('en-NG')} already there, {counts.skipped.toLocaleString('en-NG')} skipped
            {counts.errors ? `, ${counts.errors.toLocaleString('en-NG')} can’t be imported` : ''}.
          </p>
          {problem ? <Notice requestId={problem.requestId}>{problem.text}</Notice> : null}
          {counts.errors ? (
            <>
              <a className="check__report" href={importReportUrl(view.id) ?? undefined} download>
                <Download size={18} />
                Download the rows to fix (CSV)
              </a>
              <label className="bridge__check">
                <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
                {isCurriculum
                  ? `Make the draft without the ${rowsWord(counts.errors)} that can’t be imported (add those courses on its page)`
                  : `Add the rest, leaving out the ${rowsWord(counts.errors)} that can’t be imported ${isStaff ? 'and the other rows of the same people' : isProgrammes || isCourses ? '' : 'and the units under them'}`}
              </label>
            </>
          ) : null}
          {isCurriculum ? null : <TextField label={words.since} type="date" value={day} max={today()} onChange={(e) => setDay(e.target.value)} hint="Today, or an earlier day." />}
          {held > 0 ? (
            <p className="check__hold">
              First{' '}
              {[
                view.held?.values ? 'match the values above' : null,
                view.held?.names ? 'confirm the names above' : null,
                view.held?.struck ? 'say what the struck-through rows mean' : null,
                view.held?.asterisk ? 'say what the asterisk means' : null,
                view.held?.units ? 'accept the catalogue’s units' : null,
                view.held?.electives ? 'give the electives’ bounds' : null,
              ]
                .filter(Boolean)
                .join(' and ')}
              .
            </p>
          ) : blocked && counts.toCreate ? (
            <p className="check__hold">First choose to leave out the {rowsWord(counts.errors)} that can’t be imported, or fix your file and upload it again.</p>
          ) : null}
          <Button type="button" block pending={pending} disabled={blocked || counts.toCreate === 0 || !day || day > today()} onClick={() => void add()}>
            {isCurriculum ? 'Make the draft' : counts.toCreate ? `Add ${words.count(counts.toCreate)}` : `Add ${words.all}`}
          </Button>
          <div className="check__secondary">
            <Button type="button" variant="plain" onClick={onRemap}>
              Change the matching
            </Button>
            <Button type="button" variant="plain" onClick={onCancel}>
              Cancel the import
            </Button>
          </div>
        </Card>
      </aside>
    </div>
  );
}

/** Spec 0044: a staff row as the person it makes: name and number, their unit (primary or joint), post and offices. */
function StaffCells({ s }: { s: NonNullable<ImportRow['staff']> }) {
  const name = [s.title, s.firstName, s.otherNames, s.surname].filter(Boolean).join(' ');
  return (
    <>
      <td role="cell">
        <span className="check__name">{name || 'No name'}</span>
        <span className="check__code">{s.staffNumber}</span>
        {s.nameFrom === 'proposed' ? <span className="check__from"> {s.confirmed ? 'name confirmed' : 'name split to confirm'}</span> : null}
      </td>
      <td role="cell">
        {s.unit ? s.unit.name : <span className="check__from">No unit</span>}
        <span className="check__from"> {s.primary ? 'primary' : 'joint'}</span>
        {s.rank || s.status ? <span className="check__note">{[s.rank, s.status].filter(Boolean).join(' · ')}</span> : null}
        {s.offices.map((o) => (
          <span key={`${o.office}${o.unit?.id ?? ''}`} className="check__note">
            {o.office}
            {o.unit ? `, ${o.unit.name}` : ''}
          </span>
        ))}
      </td>
    </>
  );
}
