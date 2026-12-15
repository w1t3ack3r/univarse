'use client';

import { messageFor } from '@univarse/contracts';
import { Button, Card, Notice } from '@univarse/ui';
import { useState } from 'react';
import { ApiError, client, unwrap } from '@/lib/client-api';
import type { BridgeConfig } from './FieldBridge';
import type { Choices } from './HeldValues';
import { COURSE_IMPORTER, rows as rowsWord, type ImportRow, type ImportView } from './words';

/** Spec 0047 Q28: the course importer's bridge, for one sheet. A course's code, title, units and department are needed. */
export const COURSE_BRIDGE: BridgeConfig = {
  importer: COURSE_IMPORTER,
  kind: 'courses',
  groups: [
    { title: 'The course', keys: ['code', 'title', 'creditUnits', 'status', 'description'] },
    { title: 'Who owns it', keys: ['unit', 'unitOtherwise'] },
    { title: 'Where it sits', keys: ['level', 'semester', 'tag'] },
  ],
  hints: {
    code: 'CSC 101, csc101 or CSC-101: all the same code.',
    title: 'The course’s title as the document gives it.',
    creditUnits: '“3” or “3 units”.',
    unit: 'The department’s code or name, or the directorate’s (General Studies).',
    unitOtherwise: 'Read only where the department is empty.',
    level: '100 Level, 100L…: matched to your course levels.',
    semester: 'First, 2nd, Semester 1…',
    tag: 'General Studies, Practical…: several in one cell, separated by commas.',
    status: 'Active unless the file says otherwise.',
  },
  needed: ['code', 'title', 'creditUnits', 'unit'],
  missing: 'Choose the columns for the course’s code, its title, its units and its department.',
  example: 'Course list',
};

/** The course importer's list fields, in words: the values a course import holds. */
export const COURSE_VALUE_FIELDS: Readonly<Record<string, string>> = {
  unit: 'Departments',
  unitOtherwise: 'Faculties',
  level: 'Levels',
  semester: 'Semesters',
  tag: 'Tags',
  status: 'Statuses',
};

/** Each list field's entries, by the name the import maps to (a unit by its code when it has one: names can repeat). */
export async function courseChoices(): Promise<Choices> {
  const [s, u] = await Promise.all([unwrap(client.GET('/api/v1/catalogue/settings')), unwrap(client.GET('/api/v1/org/units'))]);
  const units = u.data.filter((x) => x.parentId !== null && x.state === 'ACTIVE').map((x) => ({ value: x.code ?? x.name, label: x.code ? `${x.name} (${x.code})` : x.name }));
  return {
    unit: units,
    unitOtherwise: units,
    level: s.courseLevels.filter((l) => l.status === 'ACTIVE').map((l) => ({ value: l.name, label: l.name })),
    semester: [
      { value: 'First', label: 'First semester' },
      { value: 'Second', label: 'Second semester' },
      { value: 'Third', label: 'Third semester' },
    ],
    tag: s.courseTags.filter((t) => t.status === 'ACTIVE').map((t) => ({ value: t.name, label: t.name })),
    status: [
      { value: 'Active', label: 'Active' },
      { value: 'Retired', label: 'Retired' },
    ],
  };
}

/** A course row as the course it makes: code and title, struck through when the file strikes it; units, level, owner. */
export function CourseCells({ c }: { c: NonNullable<ImportRow['course']> }) {
  return (
    <>
      <td role="cell">
        <span className="check__code">{c.code}</span>
        <span className="check__name">{c.struck ? <s>{c.title ?? 'No title'}</s> : (c.title ?? 'No title')}</span>
        {c.struck ? <span className="check__from"> struck through in the file</span> : null}
        {c.status === 'RETIRED' ? <span className="check__from"> retired</span> : null}
      </td>
      <td role="cell">
        {c.owner ? c.owner.name : <span className="check__from">No department</span>}
        <span className="check__note">
          {[c.creditUnits === null ? null : `${String(c.creditUnits)} ${c.creditUnits === 1 ? 'unit' : 'units'}`, c.level, c.semester ? `semester ${String(c.semester)}` : null, ...c.tags].filter(Boolean).join(' · ')}
        </span>
      </td>
    </>
  );
}

/**
 * Q28: a sheet with struck-through rows asks once what they mean. The add waits until the person says; the answer goes
 * with the matching (`struckRetired`), and the rows are checked again. It can be changed until the courses are added.
 */
export function StruckQuestion({ view, onChanged }: { view: ImportView; onChanged: (v: ImportView) => void }) {
  const [pending, setPending] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<ApiError | null>(null);
  const layout = view.mapping?.layout;
  if (!view.mapping || layout?.kind !== 'courses') return null;
  const answered = layout.struckRetired;
  const waiting = view.held?.struck ?? 0;
  if (waiting === 0 && answered === undefined) return null;
  const answer = (retired: boolean) => {
    if (!view.mapping) return;
    setPending(retired);
    setProblem(null);
    unwrap(
      client.PUT('/api/v1/imports/{id}/mapping', {
        params: { path: { id: view.id }, header: { 'If-Match': `"v${String(view.version)}"` } },
        body: { sheet: view.mapping.sheet, headerRow: view.mapping.headerRow, layout: { ...layout, struckRetired: retired } },
      }),
    )
      .then(onChanged)
      .catch((err: unknown) => setProblem(err instanceof ApiError ? err : new ApiError(0, undefined, undefined)))
      .finally(() => setPending(null));
  };
  return (
    <Card className="held">
      <h2 className="held__title">Struck-through rows</h2>
      <p className="held__lede">
        {answered === undefined
          ? `${rowsWord(waiting)} ${waiting === 1 ? 'is' : 'are'} struck through in this sheet. Does that mean retired courses? The courses wait for your answer.`
          : answered
            ? 'Struck-through rows are added as retired courses: they keep their codes, and an equivalence can name them.'
            : 'Struck-through rows are added as any other course.'}
      </p>
      {problem ? <Notice requestId={problem.requestId}>{problem.code ? messageFor(problem.code) : problem.message}</Notice> : null}
      <div className="held__actions">
        <Button type="button" variant={answered === true ? 'quiet' : 'action'} pending={pending === true} disabled={answered === true || pending !== null} onClick={() => answer(true)}>
          {answered === true ? 'Added as retired' : 'Yes, retired courses'}
        </Button>
        <Button type="button" variant="quiet" pending={pending === false} disabled={answered === false || pending !== null} onClick={() => answer(false)}>
          {answered === false ? 'Added as any other' : 'No, add them as any other'}
        </Button>
      </div>
    </Card>
  );
}
