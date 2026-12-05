'use client';

import { Button, Filter, Search } from '@univarse/ui';
import { SelectField, TextField } from '@univarse/ui/client';
import { useState, type SubmitEvent } from 'react';
import type { Catalogues, Unit } from './words';

export interface Values {
  q: string;
  unitId: string;
  categoryId: string;
  rankId: string;
  serviceState: string;
  statusId: string;
  invitable: boolean;
}

/** The form's values, as the roll reads them. */
export function valuesOf(f: FormData): Values {
  const s = (k: string) => (typeof f.get(k) === 'string' ? (f.get(k) as string) : '');
  return { q: s('q').trim().slice(0, 100), unitId: s('unitId'), categoryId: s('categoryId'), rankId: s('rankId'), serviceState: s('serviceState'), statusId: s('statusId'), invitable: f.get('invitable') === 'true' };
}

/**
 * The roll's search and filters. A POST form handled in the page (`onApply`), never submitted natively: a search is a
 * person's name, and a name never goes in the address (no PII in URLs). The roll keeps only the ids of its filters in
 * the address. Q20: a viewer's filters are the fields they see; a manager adds the exact status and the invitation. On a
 * phone the filters fold behind one button; the search stays out.
 */
export function Filters({
  values,
  catalogues,
  units,
  manager,
  filtered,
  onApply,
}: {
  values: Values;
  catalogues: Catalogues | null;
  units: readonly Unit[];
  manager: boolean;
  filtered: boolean;
  onApply: (v: Values) => void;
}) {
  const set = [values.unitId, values.categoryId, values.rankId, values.serviceState, values.statusId].filter(Boolean).length + (values.invitable ? 1 : 0);
  const [open, setOpen] = useState(false);
  const ranks = (catalogues?.cadres ?? []).flatMap((c) => c.ranks.filter((r) => r.status === 'ACTIVE').map((r) => ({ ...r, cadre: c.name })));
  const byName = <T extends { name: string }>(xs: readonly T[]) => [...xs].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <form
      method="post"
      className="roll__form"
      role="search"
      aria-label="Find staff"
      onSubmit={(e: SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        onApply(valuesOf(new FormData(e.currentTarget)));
      }}
    >
      <div className="roll__search">
        <span className="roll__search-icon" aria-hidden="true">
          <Search size={20} />
        </span>
        <TextField label="Name or staff number" name="q" defaultValue={values.q} maxLength={100} autoComplete="off" enterKeyHint="search" />
      </div>
      <button type="button" className="roll__fold" aria-expanded={open} aria-controls="roll-filters" onClick={() => setOpen((o) => !o)}>
        <Filter size={20} />
        Filters{set ? ` (${String(set)})` : ''}
      </button>
      <div id="roll-filters" className="roll__filters" data-folded={open ? undefined : ''}>
        {units.length > 0 ? (
          <SelectField label="Unit" name="unitId" defaultValue={values.unitId}>
            <option value="">Every unit</option>
            {byName(units).map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
                {u.code ? ` (${u.code})` : ''}
              </option>
            ))}
          </SelectField>
        ) : null}
        {catalogues && catalogues.categories.length ? (
          <SelectField label="Category" name="categoryId" defaultValue={values.categoryId}>
            <option value="">Every category</option>
            {catalogues.categories
              .filter((c) => c.status === 'ACTIVE')
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </SelectField>
        ) : null}
        {ranks.length ? (
          <SelectField label="Rank" name="rankId" defaultValue={values.rankId}>
            <option value="">Every rank</option>
            {ranks.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.cadre})
              </option>
            ))}
          </SelectField>
        ) : null}
        <SelectField label="Service" name="serviceState" defaultValue={values.serviceState}>
          <option value="">Everyone</option>
          <option value="IN_SERVICE">In service</option>
          <option value="AWAY">Away</option>
          <option value="SEPARATED">Separated</option>
        </SelectField>
        {manager && catalogues ? (
          <SelectField label="Exact status" name="statusId" defaultValue={values.statusId}>
            <option value="">Any status</option>
            {catalogues.employmentStatuses
              .filter((s) => s.status === 'ACTIVE')
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </SelectField>
        ) : null}
        {manager ? (
          <label className="roll__check">
            <input type="checkbox" name="invitable" value="true" defaultChecked={values.invitable} />
            Not invited yet
          </label>
        ) : null}
      </div>
      <div className="roll__go">
        <Button type="submit" variant="quiet">
          Show
        </Button>
        {filtered ? (
          <button
            type="button"
            className="uv-link roll__clear"
            onClick={() => onApply({ q: '', unitId: '', categoryId: '', rankId: '', serviceState: '', statusId: '', invitable: false })}
          >
            Clear
          </button>
        ) : null}
      </div>
    </form>
  );
}
