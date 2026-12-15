'use client';

import { Button, Filter, Search } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';
import { COURSE_STATUSES, SEMESTERS } from './words';

export interface CourseListValues {
  q: string;
  unitId: string;
  levelId: string;
  tagId: string;
  semester: string;
  status: string;
}

type Option = { id: string; name: string };

/**
 * The course list's search and filters, as the programme list's (D5): they go in the address, since a course's code and
 * title aren't personal; the form posts and its submit writes the address. On a phone the filters fold behind a button.
 */
export function CourseFilters({ values, units, levels, tags }: { values: CourseListValues; units: readonly (Option & { code: string | null })[]; levels: readonly Option[]; tags: readonly Option[] }) {
  const set = [values.unitId, values.levelId, values.tagId, values.semester, values.status].filter(Boolean).length;
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const find = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const query = new URLSearchParams();
    for (const [k, v] of new FormData(e.currentTarget)) if (typeof v === 'string' && v.trim() !== '') query.set(k, v.trim());
    const qs = query.toString();
    router.push(qs ? `/workspace/courses?${qs}` : '/workspace/courses');
  };
  return (
    <form method="post" className="plist__form" role="search" aria-label="Find courses" onSubmit={find}>
      <div className="plist__search">
        <span className="plist__search-icon" aria-hidden="true">
          <Search size={20} />
        </span>
        <TextField label="Code or title" name="q" defaultValue={values.q} maxLength={100} autoComplete="off" enterKeyHint="search" />
      </div>
      <button type="button" className="plist__fold" aria-expanded={open} aria-controls="clist-filters" onClick={() => setOpen((o) => !o)}>
        <Filter size={20} />
        Filters{set ? ` (${String(set)})` : ''}
      </button>
      <div id="clist-filters" className="plist__filters" data-folded={open ? undefined : ''}>
        <SelectField label="Owned by" name="unitId" defaultValue={values.unitId}>
          <option value="">Every unit</option>
          {units.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
              {u.code ? ` (${u.code})` : ''}
            </option>
          ))}
        </SelectField>
        <SelectField label="Level" name="levelId" defaultValue={values.levelId}>
          <option value="">Every level</option>
          {levels.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="Usual semester" name="semester" defaultValue={values.semester}>
          <option value="">Any semester</option>
          {Object.entries(SEMESTERS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </SelectField>
        <SelectField label="Tag" name="tagId" defaultValue={values.tagId}>
          <option value="">Any tag</option>
          {tags.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="Status" name="status" defaultValue={values.status}>
          <option value="">Active</option>
          <option value="RETIRED">{COURSE_STATUSES.RETIRED}</option>
        </SelectField>
      </div>
      <div className="plist__go">
        <Button type="submit" variant="quiet">
          Find
        </Button>
        {set > 0 || values.q !== '' ? (
          <Link className="plist__clear" href="/workspace/courses">
            Clear
          </Link>
        ) : null}
      </div>
    </form>
  );
}
