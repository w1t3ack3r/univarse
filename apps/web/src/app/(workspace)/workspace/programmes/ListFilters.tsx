'use client';

import { Button, Filter, Search } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';
import { STATUSES, STUDY_MODES } from './words';

export interface ListValues {
  q: string;
  unitId: string;
  qualificationId: string;
  studyMode: string;
  status: string;
  attention: string;
}

/**
 * The list's search and filters. They go in the address, so a filtered list can be kept and the desk's links land here:
 * a programme's name isn't personal, so the search may sit there too (the Staff roll's can't). The form posts, as every
 * form does (forms.spec.ts), and its submit puts the filled fields in the address. On a phone the filters fold behind
 * one button; the search stays out.
 */
export function ListFilters({
  values,
  units,
  qualifications,
}: {
  values: ListValues;
  units: readonly { id: string; name: string; code: string | null }[];
  qualifications: readonly { id: string; abbreviation: string; name: string }[];
}) {
  const set = [values.unitId, values.qualificationId, values.studyMode, values.status].filter(Boolean).length;
  const [open, setOpen] = useState(false);
  const filtered = set > 0 || values.q !== '' || values.attention !== '';
  const router = useRouter();
  const find = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const query = new URLSearchParams();
    for (const [k, v] of new FormData(e.currentTarget)) if (typeof v === 'string' && v.trim() !== '') query.set(k, v.trim());
    const qs = query.toString();
    router.push(qs ? `/workspace/programmes?${qs}` : '/workspace/programmes');
  };
  return (
    <form method="post" className="plist__form" role="search" aria-label="Find programmes" onSubmit={find}>
      {values.attention ? <input type="hidden" name="attention" value={values.attention} /> : null}
      <div className="plist__search">
        <span className="plist__search-icon" aria-hidden="true">
          <Search size={20} />
        </span>
        <TextField label="Name or code" name="q" defaultValue={values.q} maxLength={100} autoComplete="off" enterKeyHint="search" />
      </div>
      <button type="button" className="plist__fold" aria-expanded={open} aria-controls="plist-filters" onClick={() => setOpen((o) => !o)}>
        <Filter size={20} />
        Filters{set ? ` (${String(set)})` : ''}
      </button>
      <div id="plist-filters" className="plist__filters" data-folded={open ? undefined : ''}>
        <SelectField label="Owned by" name="unitId" defaultValue={values.unitId}>
          <option value="">Every unit</option>
          {units.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
              {u.code ? ` (${u.code})` : ''}
            </option>
          ))}
        </SelectField>
        <SelectField label="Qualification" name="qualificationId" defaultValue={values.qualificationId}>
          <option value="">Every qualification</option>
          {qualifications.map((q) => (
            <option key={q.id} value={q.id}>
              {q.abbreviation} ({q.name})
            </option>
          ))}
        </SelectField>
        <SelectField label="Study mode" name="studyMode" defaultValue={values.studyMode}>
          <option value="">Every mode</option>
          {Object.entries(STUDY_MODES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </SelectField>
        <SelectField label="Status" name="status" defaultValue={values.status}>
          <option value="">All but closed</option>
          {Object.entries(STATUSES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="plist__go">
        <Button type="submit" variant="quiet">
          Find
        </Button>
        {filtered ? (
          <Link className="plist__clear" href="/workspace/programmes">
            Clear
          </Link>
        ) : null}
      </div>
    </form>
  );
}
