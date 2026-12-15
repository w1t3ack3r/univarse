'use client';

import { SelectField, TextAreaField, TextField } from '@univarse/ui/client';
import { text } from '../task';
import { COMPONENTS, PER, SEMESTERS, type Component, type Course } from './words';

export type Option = { id: string; name: string };
export type UnitOption = Option & { code: string | null };

/** The facts a course is added or changed with, as the form holds them. */
export interface CourseFacts {
  code: string;
  title: string;
  description: string | null;
  creditUnits: number;
  levelId: string | null;
  usualSemester: number | null;
  ownerId: string;
  tagIds: string[];
  contactHours?: { component: Component; hours: string; per: 'WEEK' | 'SEMESTER' }[];
}

/**
 * Q17: hours are stated per week or per semester as the institution's document states them, and never converted. The
 * form states every component in one period; a course whose hours mix the two keeps them as they are (`mixed`).
 */
const periodOf = (c: Course | undefined) => {
  const pers = new Set((c?.contactHours ?? []).map((h) => h.per));
  return pers.size > 1 ? 'mixed' : ([...pers][0] ?? 'WEEK');
};

/** A course's fields: code and title, units, level and semester, owner, tags, contact hours and description. */
export function CourseFields({ course, units, levels, tags, codeLocked }: { course?: Course; units: readonly UnitOption[]; levels: readonly Option[]; tags: readonly Option[]; codeLocked?: boolean }) {
  const period = periodOf(course);
  const hoursOf = (k: Component) => course?.contactHours.find((h) => h.component === k)?.hours ?? '';
  const chosenTags = new Set((course?.tags ?? []).map((t) => t.id));
  // An archived level or tag the course already has stays listed, so saving doesn't drop it.
  const levelList = course?.level && !levels.some((l) => l.id === course.level?.id) ? [...levels, course.level] : levels;
  const tagList = [...tags, ...(course?.tags ?? []).filter((t) => !tags.some((x) => x.id === t.id))];
  return (
    <>
      <div className="task__grid">
        <TextField
          label="Code"
          name="code"
          defaultValue={course?.code ?? ''}
          maxLength={40}
          required
          disabled={codeLocked}
          hint={codeLocked ? 'A record depends on it now, so it can’t change. A renumbered course is a new course, with an equivalence.' : 'Letters, then digits: CSC 101. However it’s typed, it’s kept in that one form.'}
        />
        <TextField label="Title" name="title" defaultValue={course?.title ?? ''} maxLength={200} required />
        <TextField label="Credit units" name="creditUnits" type="number" min={0} max={60} defaultValue={course ? String(course.creditUnits) : ''} required hint="A whole number, 0 to 60." />
        <SelectField label="Owned by" name="ownerId" defaultValue={course?.owner.id ?? ''} required hint="Any active unit: a department, or a directorate such as General Studies.">
          <option value="">Choose a unit</option>
          {units.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
              {u.code ? ` (${u.code})` : ''}
            </option>
          ))}
        </SelectField>
        <SelectField label="Level (optional)" name="levelId" defaultValue={course?.level?.id ?? ''}>
          <option value="">No level</option>
          {levelList.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="Usual semester (optional)" name="usualSemester" defaultValue={course?.usualSemester ? String(course.usualSemester) : ''}>
          <option value="">Not stated</option>
          {Object.entries(SEMESTERS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </SelectField>
      </div>

      {tagList.length > 0 ? (
        <fieldset className="cfields__set">
          <legend className="cfields__legend">Tags</legend>
          <p className="cfields__hint">What kind of course it is. Whether it’s core or elective is each programme’s to say.</p>
          <div className="pactions__checks">
            {tagList.map((t) => (
              <label key={t.id} className="pactions__check">
                <input type="checkbox" name="tagIds" value={t.id} defaultChecked={chosenTags.has(t.id)} />
                {t.name}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      {period === 'mixed' ? (
        <p className="cfields__hint">Its contact hours are stated partly a week and partly a semester, so they’re kept as they are here.</p>
      ) : (
        <fieldset className="cfields__set">
          <legend className="cfields__legend">Contact hours (optional)</legend>
          <p className="cfields__hint">As your document states them. Leave a component empty if it has none.</p>
          <SelectField label="Stated" name="per" defaultValue={period}>
            {Object.entries(PER).map(([k, v]) => (
              <option key={k} value={k}>
                Hours {v}
              </option>
            ))}
          </SelectField>
          <div className="cfields__hours">
            {(Object.keys(COMPONENTS) as Component[]).map((k) => (
              <TextField key={k} label={COMPONENTS[k]} name={`hours.${k}`} inputMode="decimal" maxLength={6} defaultValue={hoursOf(k)} />
            ))}
          </div>
        </fieldset>
      )}

      <TextAreaField label="Description (optional)" name="description" rows={3} maxLength={4000} defaultValue={course?.description ?? ''} />
    </>
  );
}

/** The submitted form as a course's facts. Contact hours are left out when the form didn't show them. */
export function factsOf(f: FormData): CourseFacts {
  const per = text(f, 'per');
  const hours = (Object.keys(COMPONENTS) as Component[])
    .map((k) => ({ component: k, hours: text(f, `hours.${k}`), per: per === 'SEMESTER' ? ('SEMESTER' as const) : ('WEEK' as const) }))
    .filter((h) => h.hours !== '');
  const semester = text(f, 'usualSemester');
  return {
    code: text(f, 'code'),
    title: text(f, 'title'),
    description: text(f, 'description') || null,
    creditUnits: Number(text(f, 'creditUnits')),
    levelId: text(f, 'levelId') || null,
    usualSemester: semester === '' ? null : Number(semester),
    ownerId: text(f, 'ownerId'),
    tagIds: f.getAll('tagIds').filter((v): v is string => typeof v === 'string'),
    ...(per === '' ? {} : { contactHours: hours }),
  };
}
