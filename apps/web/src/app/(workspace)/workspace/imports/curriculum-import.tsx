'use client';

import { messageFor } from '@univarse/contracts';
import { Button, Card, Notice } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useEffect, useMemo, useState, type SubmitEvent } from 'react';
import { ApiError, client, unwrap, type ResponseBody } from '@/lib/client-api';
import { admittingNow, KINDS, levelName, periodName, sessionProblem } from '../curricula/words';
import { currentSession, NO_SESSIONS, type InstitutionSessions } from '../calendar/sessions';
import { FileColumns, Lines, useColumns, useLines } from './bridge-parts';
import {
  columnName,
  headingKey,
  rows as rowsWord,
  type Importer,
  type ImportRow,
  type ImportView,
  type Layout,
  type SheetView,
} from './words';

type CurriculumLayout = Extract<Layout, { kind: 'curriculum' }>;
type Block = CurriculumLayout['blocks'][number];
type Kind = NonNullable<CurriculumLayout['asterisk']>;
type Bounds = NonNullable<CurriculumLayout['electives']>[number];
type Period = Bounds['period'];
type ProgrammePage = ResponseBody<'/api/v1/programmes', 'get'>;
type Programme = ProgrammePage['data'][number];
type FieldMap = NonNullable<CurriculumLayout['level']>;

const BLOCK_KEYS = ['code', 'title', 'units', 'status', 'prerequisites'] as const;
type BlockKey = (typeof BLOCK_KEYS)[number];
type Cols = Partial<Record<BlockKey, number | null>>;
const NONE = '';
const KIND_KEYS = Object.keys(KINDS) as Kind[];

const HINTS: Readonly<Record<string, string>> = {
  code: 'CSC 101, csc101 or CSC-101: all the same code. Each must be in the course catalogue.',
  title: 'Only checked: the catalogue’s title is the one kept.',
  units: 'Only checked: a curriculum takes the catalogue’s units.',
  status: 'C, Core, Compulsory; E, Elective; R, Required, GST…',
  prerequisites: '“CSC 101 & MTH 101”, “MTH 101/102”, “CSC 201 or CSC 203”.',
  level: 'Leave out when headings above the courses say which level (“200 LEVEL”).',
  semester: 'Leave out when headings above the courses say which semester.',
};

/** The programme's levels by position (1 for its first), for naming a level the way its version pages do. */
export function useLevels(programmeId: string | null): { position: number; label: string }[] {
  const [levels, setLevels] = useState<{ position: number; label: string }[]>([]);
  useEffect(() => {
    if (!programmeId) return;
    let live = true;
    unwrap(client.GET('/api/v1/programmes/{id}', { params: { path: { id: programmeId } } }))
      .then((p) => {
        if (live) setLevels(p.levels.map((label, i) => ({ position: i + 1, label })));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [programmeId]);
  return levels;
}

/** A level and period in words: “200 Level, Second semester”. A special period shows its key in words. */
const where = (
  level: number | null,
  period: Period | null,
  levels: readonly { position: number; label: string }[],
) =>
  [
    level === null ? null : levelName(level, levels),
    period === null ? null : periodName(period, []),
  ]
    .filter(Boolean)
    .join(', ');
const samePeriod = (a: Period, b: Period) =>
  'special' in a
    ? 'special' in b && a.special === b.special
    : 'semester' in b && a.semester === b.semester;

/** Q6: the first guess from the headings. A field's heading met twice is the second block's (two semesters side by side). */
function guess(fields: Importer['fields'], headings: readonly string[]) {
  const hits = (key: string) => {
    const f = fields.find((x) => x.key === key);
    if (!f) return [];
    const says = new Set([f.label, f.key, ...f.synonyms].map(headingKey));
    return headings.flatMap((h, i) => (says.has(headingKey(h)) ? [i] : []));
  };
  const a: Cols = {};
  const b: Cols = {};
  for (const k of BLOCK_KEYS) {
    const [first, second] = hits(k);
    if (first !== undefined) a[k] = first;
    if (second !== undefined) b[k] = second;
  }
  return {
    a,
    b: b.code !== undefined ? b : null,
    level: hits('level')[0] ?? null,
    semester: hits('semester')[0] ?? null,
  };
}

const colsOf = (b: Block | undefined): Cols =>
  Object.fromEntries(BLOCK_KEYS.map((k) => [k, b?.[k]?.column ?? null]));

/**
 * Spec 0048 Q24, PR D2b: a curriculum sheet's bridge. Which programme's draft it makes, for which cohort; the sheet's
 * course columns as one block, or two blocks side by side (a semester each); where a course's level and semester come
 * from; prerequisites on another sheet; and how the sheet writes. The file's columns on the left, joined to UniVarse's
 * fields on the right, as every importer's bridge. What holds the draft (the asterisk, the units, the electives' bounds)
 * is asked at the check, where the rows show why.
 */
export function CurriculumBridge({
  view,
  onMapped,
  onCancel,
  cancelLabel,
  startProgramme,
  own = NO_SESSIONS,
}: {
  view: ImportView;
  onMapped: (v: ImportView) => void;
  onCancel: () => void;
  cancelLabel: string;
  /** The programme whose page the import started from. */
  startProgramme?: string | undefined;
  /** Spec 0049 Q5: the institution's sessions: the cohort starts at its active one. */
  own?: InstitutionSessions;
}) {
  const before = view.mapping?.layout.kind === 'curriculum' ? view.mapping.layout : null;
  const sheets = (view.sheets ?? []).filter((s) => s.rows > 0);
  const [importer, setImporter] = useState<Importer | null>(null);
  const [programmes, setProgrammes] = useState<Programme[] | null>(null);
  const [programmeId, setProgrammeId] = useState(before?.programmeId ?? startProgramme ?? '');
  const [cohort, setCohort] = useState(before?.cohort ?? currentSession(own, admittingNow()));
  const [label, setLabel] = useState(before?.label ?? '');
  const [sheet, setSheet] = useState<number>(
    view.mapping?.sheet ?? sheets.find((s) => !s.hidden)?.index ?? sheets[0]?.index ?? 0,
  );
  const [sv, setSv] = useState<SheetView | null>(null);
  const [headerRow, setHeaderRow] = useState<number | null>(view.mapping?.headerRow ?? null);
  const [a, setA] = useState<Cols | null>(before ? colsOf(before.blocks[0]) : null);
  const [b, setB] = useState<Cols | null>(before?.blocks[1] ? colsOf(before.blocks[1]) : null);
  const [level, setLevel] = useState<number | null>(before?.level?.column ?? null);
  const [semester, setSemester] = useState<number | null>(before?.semester?.column ?? null);
  const [slash, setSlash] = useState<'ALL' | 'ONE_OF'>(before?.slash ?? 'ALL');
  const [withoutStatus, setWithoutStatus] = useState<Kind>(before?.withoutStatus ?? 'COMPULSORY');
  const [pre, setPre] = useState<{
    sheet: number;
    headerRow: number | null;
    code: number | null;
    prerequisites: number | null;
  } | null>(
    before?.prerequisiteSheet
      ? {
          sheet: before.prerequisiteSheet.sheet,
          headerRow: before.prerequisiteSheet.headerRow,
          code: before.prerequisiteSheet.code,
          prerequisites: before.prerequisiteSheet.prerequisites,
        }
      : null,
  );
  const [preSv, setPreSv] = useState<SheetView | null>(null);
  const [problem, setProblem] = useState<{ text: string; requestId?: string | undefined } | null>(
    null,
  );
  const [pending, setPending] = useState(false);
  const [more, setMore] = useState(false);
  const [hot, setHot] = useState<string | null>(null);

  const fail = (err: unknown) => {
    const e = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
    setProblem({ text: e.code ? messageFor(e.code) : e.message, requestId: e.requestId });
  };

  useEffect(() => {
    unwrap(client.GET('/api/v1/importers'))
      .then((r) => setImporter(r.data.find((i) => i.key === view.importer) ?? null))
      .catch(fail);
    // Every programme that isn't closed (a planned one's curriculum is prepared before it starts), page by page.
    const all = async (): Promise<Programme[]> => {
      const out: Programme[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 20; page++) {
        const r: ProgrammePage = await unwrap(
          client.GET('/api/v1/programmes', {
            params: { query: { limit: '100', ...(cursor ? { cursor } : {}) } },
          }),
        );
        out.push(...r.data);
        cursor = r.page.nextCursor;
        if (!cursor) break;
      }
      return out;
    };
    all().then(setProgrammes).catch(fail);
  }, [view.importer]);

  useEffect(() => {
    if (!importer) return;
    let live = true;
    setSv(null);
    unwrap(
      client.GET('/api/v1/imports/{id}/sheets/{sheet}', {
        params: { path: { id: view.id, sheet: String(sheet) } },
      }),
    )
      .then((s) => {
        if (!live) return;
        setSv(s);
        if (view.mapping?.sheet === sheet && before) return;
        const hr = s.suggestedHeaderRow ?? s.rows[0]?.n ?? 1;
        setHeaderRow(hr);
        const g = guess(importer.fields, s.rows.find((r) => r.n === hr)?.cells ?? []);
        setA(g.a);
        setB(g.b);
        setLevel(g.level);
        setSemester(g.semester);
      })
      .catch((err: unknown) => {
        if (live) fail(err);
      });
    return () => {
      live = false;
    };
    // `before` is read once per sheet: a remap keeps the matching it had.
  }, [sheet, view.id, importer]);

  // The other sheet's rows, for its own header row and columns.
  const preSheet = pre?.sheet ?? null;
  useEffect(() => {
    if (preSheet === null) return;
    let live = true;
    setPreSv(null);
    unwrap(
      client.GET('/api/v1/imports/{id}/sheets/{sheet}', {
        params: { path: { id: view.id, sheet: String(preSheet) } },
      }),
    )
      .then((s) => {
        if (!live) return;
        setPreSv(s);
        setPre((p) =>
          p && p.headerRow === null
            ? { ...p, headerRow: s.suggestedHeaderRow ?? s.rows[0]?.n ?? 1 }
            : p,
        );
      })
      .catch((err: unknown) => {
        if (live) fail(err);
      });
    return () => {
      live = false;
    };
  }, [preSheet, view.id]);

  const columns = useColumns(sv, headerRow);
  const preColumns = useColumns(preSv, pre?.headerRow ?? null);
  const fields = useMemo(
    () => new Map((importer?.fields ?? []).map((f) => [f.key, f])),
    [importer],
  );
  const links = useMemo(() => {
    const out: { col: number; target: string }[] = [];
    const add = (c: Cols | null, block: string) => {
      for (const k of BLOCK_KEYS) {
        const v = c?.[k];
        if (v !== null && v !== undefined) out.push({ col: v, target: `${block}.${k}` });
      }
    };
    add(a, 'a');
    add(b, 'b');
    if (level !== null) out.push({ col: level, target: 'level' });
    if (semester !== null) out.push({ col: semester, target: 'semester' });
    return out;
  }, [a, b, level, semester]);
  const used = new Set(links.map((l) => l.col));
  const { stage, lines, chipRef, targetRef } = useLines(links, hot, [
    more,
    columns.length,
    sv,
    b === null,
  ]);
  const labelOf = (cs: readonly { i: number; heading: string; samples: string[] }[], i: number) => {
    const c = cs.find((x) => x.i === i);
    return `${columnName(i)} · ${c?.heading || c?.samples[0] || 'no heading'}`;
  };

  const select = (
    target: string,
    key: string,
    title: string,
    value: number | null,
    set: (v: number | null) => void,
    needed = false,
  ) => (
    <div
      key={target}
      className={`bridge__field${value !== null ? ' is-set' : ''}${hot === target ? ' is-hot' : ''}`}
      ref={targetRef(target)}
    >
      <span className="bridge__need">{needed ? 'Needed' : 'Optional'}</span>
      <SelectField
        label={title}
        hint={HINTS[key]}
        value={value === null ? NONE : String(value)}
        onChange={(e) => set(e.target.value === NONE ? null : Number(e.target.value))}
        onFocus={() => setHot(target)}
        onBlur={() => setHot(null)}
      >
        <option value={NONE}>Leave out</option>
        {columns.map((c) => (
          <option key={c.i} value={c.i}>
            {labelOf(columns, c.i)}
          </option>
        ))}
      </SelectField>
    </div>
  );
  const block = (
    which: 'a' | 'b',
    c: Cols | null,
    set: (f: (c: Cols | null) => Cols | null) => void,
  ) =>
    BLOCK_KEYS.map((k) =>
      select(
        `${which}.${k}`,
        k,
        fields.get(k)?.label ?? k,
        c?.[k] ?? null,
        (v) => set((x) => ({ ...(x ?? {}), [k]: v })),
        k === 'code',
      ),
    );

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setProblem(null);
    if (!a || headerRow === null) return;
    if (!programmeId) {
      setProblem({ text: 'Choose the programme whose curriculum this sheet is.' });
      return;
    }
    const badCohort = sessionProblem(cohort);
    if (badCohort) {
      setProblem({ text: badCohort });
      return;
    }
    if (a.code == null || (b && b.code == null)) {
      setProblem({
        text: b
          ? 'Choose the course code column of each block.'
          : 'Choose the column with the course codes.',
      });
      return;
    }
    if (pre && (pre.headerRow === null || pre.code === null || pre.prerequisites === null)) {
      setProblem({
        text: 'Choose the prerequisites sheet’s heading row, its course codes and its prerequisites, or leave it out.',
      });
      return;
    }
    const blockOf = (c: Cols, prev: Block | undefined): Block => {
      const out: Record<string, FieldMap> = {};
      for (const k of BLOCK_KEYS) {
        const v = c[k];
        if (v === null || v === undefined) continue;
        const p = prev?.[k];
        // A value map belongs to its column: kept while the field reads the same column.
        out[k] = p && p.column === v ? p : { column: v };
      }
      return out as Block;
    };
    const kept = (v: number, prev: FieldMap | undefined): FieldMap =>
      prev && prev.column === v ? prev : { column: v };
    const layout: CurriculumLayout = {
      kind: 'curriculum',
      programmeId,
      cohort: cohort.trim(),
      ...(label.trim() ? { label: label.trim() } : {}),
      blocks: b
        ? [blockOf(a, before?.blocks[0]), blockOf(b, before?.blocks[1])]
        : [blockOf(a, before?.blocks[0])],
      ...(level !== null ? { level: kept(level, before?.level) } : {}),
      ...(semester !== null ? { semester: kept(semester, before?.semester) } : {}),
      ...(pre && pre.headerRow !== null && pre.code !== null && pre.prerequisites !== null
        ? {
            prerequisiteSheet: {
              sheet: pre.sheet,
              headerRow: pre.headerRow,
              code: pre.code,
              prerequisites: pre.prerequisites,
            },
          }
        : {}),
      ...(slash === 'ONE_OF' ? { slash } : {}),
      ...(withoutStatus !== 'COMPULSORY' ? { withoutStatus } : {}),
      // The answers given at the check stay while the draft is the same programme's.
      ...(before && before.programmeId === programmeId
        ? {
            ...(before.asterisk ? { asterisk: before.asterisk } : {}),
            ...(before.catalogueUnits ? { catalogueUnits: before.catalogueUnits } : {}),
            ...(before.electives ? { electives: before.electives } : {}),
          }
        : {}),
    };
    setPending(true);
    unwrap(
      client.PUT('/api/v1/imports/{id}/mapping', {
        params: { path: { id: view.id }, header: { 'If-Match': `"v${String(view.version)}"` } },
        body: { sheet, headerRow, layout },
      }),
    )
      .then(onMapped)
      .catch(fail)
      .finally(() => setPending(false));
  };

  const otherSheets = (view.sheets ?? []).filter((s) => s.rows > 0 && s.index !== sheet);
  const ready = sv && a && importer;
  return (
    <form method="post" className="bridge" onSubmit={submit} noValidate>
      <Card className="bridge__controls">
        <SelectField
          label="Programme"
          value={programmeId}
          onChange={(e) => setProgrammeId(e.target.value)}
          hint="The draft is this programme’s. You need to prepare its curricula."
          disabled={!programmes}
        >
          <option value="">Choose the programme</option>
          {(programmes ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.qualification.abbreviation} {p.name}
              {p.code ? ` (${p.code})` : ''}
            </option>
          ))}
        </SelectField>
        <TextField
          label="Students admitted from"
          value={cohort}
          maxLength={9}
          onChange={(e) => setCohort(e.target.value)}
          hint="The first cohort it applies to, such as 2026/2027."
        />
        <TextField
          label="Label (optional)"
          value={label}
          maxLength={20}
          onChange={(e) => setLabel(e.target.value)}
          hint="Left empty: the next free for the cohort’s year, such as 2026.1."
        />
        {sheets.length > 1 ? (
          <SelectField
            label="Sheet"
            value={String(sheet)}
            onChange={(e) => setSheet(Number(e.target.value))}
          >
            {(view.sheets ?? []).map((s) => (
              <option key={s.index} value={s.index} disabled={s.rows === 0}>
                {s.name}
                {s.hidden ? ' (hidden)' : ''} · {rowsWord(s.rows)}
              </option>
            ))}
          </SelectField>
        ) : null}
        <SelectField
          label="Headings are in row"
          value={headerRow === null ? '' : String(headerRow)}
          onChange={(e) => {
            const hr = Number(e.target.value);
            setHeaderRow(hr);
            if (!importer) return;
            const g = guess(importer.fields, sv?.rows.find((r) => r.n === hr)?.cells ?? []);
            setA(g.a);
            setB(g.b);
            setLevel(g.level);
            setSemester(g.semester);
          }}
          disabled={!sv}
          hint="The course columns’ headings. Level and semester headings above them are read too."
        >
          {(sv?.rows ?? []).slice(0, 20).map((r) => (
            <option key={r.n} value={r.n}>
              {r.n} · {r.cells.filter(Boolean).slice(0, 3).join(', ').slice(0, 60) || 'empty'}
            </option>
          ))}
        </SelectField>
      </Card>

      {problem ? <Notice requestId={problem.requestId}>{problem.text}</Notice> : null}

      {!ready ? (
        <Card className="imp-busy">
          <span className="uv-btn__spinner imp-busy__spin" aria-hidden="true" />
          <p role="status">Opening the sheet…</p>
        </Card>
      ) : (
        <div className="bridge__stage" ref={stage}>
          <FileColumns
            columns={columns}
            used={used}
            hot={hot}
            setHot={setHot}
            more={more}
            setMore={setMore}
            chipRef={chipRef}
          />
          <Lines lines={lines} />
          <section className="bridge__fields" aria-labelledby="bridge-fields-title">
            <h2 id="bridge-fields-title" className="bridge__side-title">
              In UniVarse
            </h2>
            <div
              className="bridge__group"
              role="group"
              aria-label={b ? 'Courses, first semester’s block' : 'Courses'}
            >
              <h3 className="bridge__group-title">
                {b ? 'Courses: the left-hand block' : 'Courses'}
              </h3>
              {block('a', a, setA)}
            </div>
            <label className="bridge__check">
              <input
                type="checkbox"
                checked={b !== null}
                onChange={(e) => setB(e.target.checked ? {} : null)}
              />
              Two semesters side by side: a second block of course columns to the right
            </label>
            {b ? (
              <div
                className="bridge__group"
                role="group"
                aria-label="Courses, the right-hand block"
              >
                <h3 className="bridge__group-title">Courses: the right-hand block</h3>
                {block('b', b, setB)}
              </div>
            ) : null}
            <div className="bridge__group" role="group" aria-label="Where each course sits">
              <h3 className="bridge__group-title">Where each course sits</h3>
              {select('level', 'level', 'Level', level, setLevel)}
              {select('semester', 'semester', 'Semester', semester, setSemester)}
            </div>
          </section>
        </div>
      )}

      <Card className="bridge__controls">
        <h2 className="bridge__side-title">How the sheet writes</h2>
        <SelectField
          label="A course with no status is"
          value={withoutStatus}
          onChange={(e) => setWithoutStatus(e.target.value as Kind)}
        >
          {KIND_KEYS.map((k) => (
            <option key={k} value={k}>
              {KINDS[k]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="“/” between two codes means"
          value={slash}
          onChange={(e) => setSlash(e.target.value as 'ALL' | 'ONE_OF')}
          hint="As in “MTH 101/102”."
        >
          <option value="ALL">Both are needed</option>
          <option value="ONE_OF">Either one</option>
        </SelectField>
        {otherSheets.length > 0 ? (
          <>
            <label className="bridge__check">
              <input
                type="checkbox"
                checked={pre !== null}
                onChange={(e) =>
                  setPre(
                    e.target.checked
                      ? {
                          sheet: otherSheets[0]?.index ?? 0,
                          headerRow: null,
                          code: null,
                          prerequisites: null,
                        }
                      : null,
                  )
                }
              />
              Prerequisites are on another sheet
            </label>
            {pre ? (
              <div className="bridge__pre">
                <SelectField
                  label="Prerequisites sheet"
                  value={String(pre.sheet)}
                  onChange={(e) =>
                    setPre({
                      sheet: Number(e.target.value),
                      headerRow: null,
                      code: null,
                      prerequisites: null,
                    })
                  }
                >
                  {otherSheets.map((s) => (
                    <option key={s.index} value={s.index}>
                      {s.name}
                      {s.hidden ? ' (hidden)' : ''}
                    </option>
                  ))}
                </SelectField>
                <SelectField
                  label="Its headings are in row"
                  value={pre.headerRow === null ? '' : String(pre.headerRow)}
                  onChange={(e) =>
                    setPre({
                      ...pre,
                      headerRow: Number(e.target.value),
                      code: null,
                      prerequisites: null,
                    })
                  }
                  disabled={!preSv}
                >
                  {(preSv?.rows ?? []).slice(0, 20).map((r) => (
                    <option key={r.n} value={r.n}>
                      {r.n} ·{' '}
                      {r.cells.filter(Boolean).slice(0, 3).join(', ').slice(0, 60) || 'empty'}
                    </option>
                  ))}
                </SelectField>
                {(['code', 'prerequisites'] as const).map((k) => (
                  <SelectField
                    key={k}
                    label={k === 'code' ? 'Its course codes' : 'Their prerequisites'}
                    value={pre[k] === null ? NONE : String(pre[k])}
                    onChange={(e) =>
                      setPre({
                        ...pre,
                        [k]: e.target.value === NONE ? null : Number(e.target.value),
                      })
                    }
                    disabled={!preSv}
                  >
                    <option value={NONE}>Choose a column</option>
                    {preColumns.map((c) => (
                      <option key={c.i} value={c.i}>
                        {labelOf(preColumns, c.i)}
                      </option>
                    ))}
                  </SelectField>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
      </Card>

      <Card className="bridge__end">
        <div className="bridge__actions">
          <Button type="button" variant="plain" onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button type="submit" pending={pending} disabled={!ready}>
            Check these rows
          </Button>
        </div>
      </Card>
    </form>
  );
}

/** A curriculum row in the check: its courses as they'd be entered (two, side by side), or the heading it is. */
export function CurriculumCells({
  c,
  levels,
}: {
  c: NonNullable<ImportRow['curriculum']>;
  levels: readonly { position: number; label: string }[];
}) {
  if (c.heading && c.entries.length === 0) {
    return (
      <>
        <td role="cell">
          <span className="check__from">A heading</span>
        </td>
        <td role="cell">
          {where(c.heading.level, c.heading.period, levels) || (
            <span className="check__from">Nothing read from it</span>
          )}
        </td>
      </>
    );
  }
  return (
    <>
      <td role="cell">
        {c.entries.map((e) => (
          <span key={e.code} className="check__entry">
            <span className="check__code">{e.code}</span>
            <span className="check__name">{e.title ?? 'No title'}</span>
            {e.asterisk ? <span className="check__from"> marked *</span> : null}
          </span>
        ))}
      </td>
      <td role="cell">
        {c.entries.map((e) => (
          <span key={e.code} className="check__note">
            {[
              where(e.level, e.period, levels) || 'No level or semester',
              e.kind ? KINDS[e.kind] : null,
              e.units === null ? null : `${String(e.units)} ${e.units === 1 ? 'unit' : 'units'}`,
              e.prerequisites.length ? `needs ${e.prerequisites.join(', ')}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        ))}
      </td>
    </>
  );
}

/** The answers the check asks for, sent with the matching and the rows checked again (as a course import's struck rows). */
function useRemap(view: ImportView, onChanged: (v: ImportView) => void) {
  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const layout = view.mapping?.layout.kind === 'curriculum' ? view.mapping.layout : null;
  const send = (what: string, patch: Partial<CurriculumLayout>) => {
    if (!view.mapping || !layout) return;
    setPending(what);
    setProblem(null);
    unwrap(
      client.PUT('/api/v1/imports/{id}/mapping', {
        params: { path: { id: view.id }, header: { 'If-Match': `"v${String(view.version)}"` } },
        body: {
          sheet: view.mapping.sheet,
          headerRow: view.mapping.headerRow,
          layout: { ...layout, ...patch },
        },
      }),
    )
      .then(onChanged)
      .catch((err: unknown) =>
        setProblem(err instanceof ApiError ? err : new ApiError(0, undefined, undefined)),
      )
      .finally(() => setPending(null));
  };
  return { layout, pending, problem, send };
}

const num = (s: string): number | null => (s.trim() === '' ? null : Number(s));
const text = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

/**
 * Spec 0048 Q10, Q24, C6: what holds a curriculum draft until the person answers: what the sheet's asterisk means,
 * accepting the catalogue's units where the sheet's differ, and each level and semester's elective bounds. Each answer
 * goes with the matching, and can be changed until the draft is made.
 */
export function CurriculumQuestions({
  view,
  onChanged,
  levels,
}: {
  view: ImportView;
  onChanged: (v: ImportView) => void;
  levels: readonly { position: number; label: string }[];
}) {
  const { layout, pending, problem, send } = useRemap(view, onChanged);
  const waiting = view.held?.electiveGroups ?? [];
  const given = layout?.electives ?? [];
  // Every group the person bounds here: those still waiting, then those already bounded (to change them).
  const groups = useMemo(
    () => [
      ...waiting.map((g) => ({
        level: g.level,
        period: g.period,
        courses: g.courses,
        units: g.units,
      })),
      ...given
        .filter((x) => !waiting.some((g) => g.level === x.level && samePeriod(g.period, x.period)))
        .map((x) => ({ level: x.level, period: x.period, courses: null, units: null })),
    ],
    [waiting, given],
  );
  const keyOf = (g: { level: number; period: Period }) =>
    `${String(g.level)}-${'special' in g.period ? g.period.special : String(g.period.semester)}`;
  const [draft, setDraft] = useState<
    Record<string, Record<'minCourses' | 'maxCourses' | 'minUnits' | 'maxUnits', string>>
  >({});
  const [boundsProblem, setBoundsProblem] = useState<string | null>(null);
  if (!layout) return null;
  const asterisk = view.held?.asterisk ?? 0;
  const units = view.held?.units ?? 0;
  const valueOf = (
    g: { level: number; period: Period },
    k: 'minCourses' | 'maxCourses' | 'minUnits' | 'maxUnits',
  ) =>
    draft[keyOf(g)]?.[k] ??
    text(given.find((x) => x.level === g.level && samePeriod(x.period, g.period))?.[k]);
  const setValue = (
    g: { level: number; period: Period },
    k: 'minCourses' | 'maxCourses' | 'minUnits' | 'maxUnits',
    v: string,
  ) =>
    setDraft((d) => {
      const key = keyOf(g);
      const cur = d[key] ?? {
        minCourses: valueOf(g, 'minCourses'),
        maxCourses: valueOf(g, 'maxCourses'),
        minUnits: valueOf(g, 'minUnits'),
        maxUnits: valueOf(g, 'maxUnits'),
      };
      return { ...d, [key]: { ...cur, [k]: v } };
    });
  const saveBounds = () => {
    setBoundsProblem(null);
    const out: Bounds[] = [];
    for (const g of groups) {
      const b = {
        minCourses: num(valueOf(g, 'minCourses')),
        maxCourses: num(valueOf(g, 'maxCourses')),
        minUnits: num(valueOf(g, 'minUnits')),
        maxUnits: num(valueOf(g, 'maxUnits')),
      };
      const name = where(g.level, g.period, levels);
      if (Object.values(b).every((x) => x === null)) {
        setBoundsProblem(
          `Give ${name} at least one bound: how many courses or units a student takes.`,
        );
        return;
      }
      if (Object.values(b).some((x) => x !== null && (!Number.isInteger(x) || x < 0))) {
        setBoundsProblem(`${name}: bounds are whole numbers, 0 or more.`);
        return;
      }
      // The contract's limits, said here with the group's name.
      if (
        (b.minCourses ?? 0) > 60 ||
        (b.maxCourses ?? 0) > 60 ||
        (b.minUnits ?? 0) > 600 ||
        (b.maxUnits ?? 0) > 600
      ) {
        setBoundsProblem(`${name}: at most 60 courses and 600 units.`);
        return;
      }
      if (
        (b.minCourses !== null && b.maxCourses !== null && b.minCourses > b.maxCourses) ||
        (b.minUnits !== null && b.maxUnits !== null && b.minUnits > b.maxUnits)
      ) {
        setBoundsProblem(`${name}: the least can’t be more than the most.`);
        return;
      }
      out.push({ level: g.level, period: g.period, ...b });
    }
    send('electives', { electives: out });
  };

  return (
    <>
      {problem ? (
        <Notice requestId={problem.requestId}>
          {problem.code ? messageFor(problem.code) : problem.message}
        </Notice>
      ) : null}
      {asterisk > 0 || layout.asterisk !== undefined ? (
        <Card className="held">
          <h2 className="held__title">Codes marked with an asterisk</h2>
          <p className="held__lede">
            {layout.asterisk === undefined
              ? `${String(asterisk)} ${asterisk === 1 ? 'code is' : 'codes are'} marked with an asterisk. What does the sheet’s footnote say it means? The draft waits for your answer.`
              : `An asterisk means ${KINDS[layout.asterisk].toLowerCase()}.`}
          </p>
          <div className="held__actions">
            {KIND_KEYS.map((k) => (
              <Button
                key={k}
                type="button"
                variant={layout.asterisk === k ? 'quiet' : 'action'}
                pending={pending === `asterisk-${k}`}
                disabled={layout.asterisk === k || pending !== null}
                onClick={() => send(`asterisk-${k}`, { asterisk: k })}
              >
                {layout.asterisk === k ? `${KINDS[k]}, as now` : KINDS[k]}
              </Button>
            ))}
          </div>
        </Card>
      ) : null}
      {units > 0 || layout.catalogueUnits ? (
        <Card className="held">
          <h2 className="held__title">Units that differ from the catalogue’s</h2>
          <p className="held__lede">
            {layout.catalogueUnits
              ? 'The draft takes the catalogue’s units for every course. A course’s units are changed in the catalogue, never in a curriculum.'
              : `${String(units)} ${units === 1 ? 'course has' : 'courses have'} different units in the sheet. A curriculum always takes the catalogue’s units; the rows below show which. The draft waits until you accept that.`}
          </p>
          {layout.catalogueUnits ? null : (
            <div className="held__actions">
              <Button
                type="button"
                pending={pending === 'units'}
                disabled={pending !== null}
                onClick={() => send('units', { catalogueUnits: true })}
              >
                Use the catalogue’s units
              </Button>
            </div>
          )}
        </Card>
      ) : null}
      {(view.held?.electives ?? 0) > 0 && waiting.length === 0 ? (
        // Checked before the groups were listed (an older import): a fresh check lists them.
        <Card className="held">
          <h2 className="held__title">How many electives a student takes</h2>
          <p className="held__lede">
            The draft waits for the electives’ bounds. Check the rows again to list each level and
            semester that has electives.
          </p>
          <div className="held__actions">
            <Button
              type="button"
              pending={pending === 'recheck'}
              disabled={pending !== null}
              onClick={() => send('recheck', {})}
            >
              Check the rows again
            </Button>
          </div>
        </Card>
      ) : null}
      {groups.length > 0 ? (
        <Card className="held">
          <h2 className="held__title">How many electives a student takes</h2>
          <p className="held__lede">
            {waiting.length > 0
              ? `Say it for each level and semester with electives: at least one bound each, in courses or units. The draft waits for ${waiting.length === 1 ? 'this one' : `these ${String(waiting.length)}`}.`
              : 'Each level and semester with electives has its bounds. Change them here until the draft is made.'}
          </p>
          {boundsProblem ? <Notice>{boundsProblem}</Notice> : null}
          <ul className="held__bounds">
            {groups.map((g) => {
              const name = where(g.level, g.period, levels);
              const open = waiting.some(
                (w) => w.level === g.level && samePeriod(w.period, g.period),
              );
              return (
                <li key={keyOf(g)}>
                  <div className="held__group" role="group" aria-label={`${name} electives`}>
                    <p className="held__group-name">
                      {name}
                      {g.courses !== null ? (
                        <span className="check__from">
                          {' '}
                          · {String(g.courses)} {g.courses === 1 ? 'elective' : 'electives'},{' '}
                          {String(g.units)} units in all
                        </span>
                      ) : null}
                      {open ? <span className="held__open"> · waiting</span> : null}
                    </p>
                    <div className="held__group-fields">
                      <TextField
                        label="Fewest courses"
                        inputMode="numeric"
                        value={valueOf(g, 'minCourses')}
                        onChange={(e) => setValue(g, 'minCourses', e.target.value)}
                      />
                      <TextField
                        label="Most courses"
                        inputMode="numeric"
                        value={valueOf(g, 'maxCourses')}
                        onChange={(e) => setValue(g, 'maxCourses', e.target.value)}
                      />
                      <TextField
                        label="Fewest units"
                        inputMode="numeric"
                        value={valueOf(g, 'minUnits')}
                        onChange={(e) => setValue(g, 'minUnits', e.target.value)}
                      />
                      <TextField
                        label="Most units"
                        inputMode="numeric"
                        value={valueOf(g, 'maxUnits')}
                        onChange={(e) => setValue(g, 'maxUnits', e.target.value)}
                      />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="held__actions">
            <Button
              type="button"
              pending={pending === 'electives'}
              disabled={pending !== null}
              onClick={saveBounds}
            >
              Save the bounds
            </Button>
          </div>
        </Card>
      ) : null}
    </>
  );
}
