'use client';

import { IMPORTER_LABELS } from '@univarse/contracts';
import { Button } from '@univarse/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, type SubmitEvent } from 'react';
import { useMe } from '../../components/console-shell';
import { ImportsList } from '../../components/imports-list';
import { NothingHere } from '../../components/nothing-here';
import { field } from '../../lib/api';
import { IMPORT_GROUP, IMPORT_STATE, readFilters, writeFilters } from '../../lib/imports';

/**
 * Spec 0051 Q21 (E21): every institution's bulk imports, and whose move each one is. The filters stay in the address,
 * so the inbox can link to what needs attention and a filtered list can be shared. An institution's name is nobody's
 * personal data.
 */
export function ImportsView() {
  const me = useMe();
  const router = useRouter();
  const filters = readFilters(useSearchParams());
  const query = writeFilters(filters);
  const [again, setAgain] = useState(0);

  if (!me.permissions.includes('platform.tenant.read')) return <NothingHere />;

  const show = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const next = writeFilters({ q: field(data, 'q'), importer: field(data, 'importer'), standing: field(data, 'standing') });
    // The same filters again: read the list anew, so this is also how to refresh it.
    if (next === query) setAgain((n) => n + 1);
    else router.push(next ? `/imports?${next}` : '/imports');
  };

  return (
    <section className="pc-section" aria-labelledby="imports-title">
      <div className="pc-section__head">
        <div>
          <h1 id="imports-title" className="pc-section__title">
            Imports
          </h1>
          <p className="pc-section__lead">What institutions are bringing in from their spreadsheets. Counts only: the rows and the files stay with the institution, and so does finishing or cancelling an import.</p>
        </div>
      </div>

      <form key={query} method="get" className="pc-filters" onSubmit={show}>
        <div className="uv-field">
          <label className="uv-field__label" htmlFor="imports-q">
            Institution
          </label>
          <input id="imports-q" name="q" className="uv-field__input" defaultValue={filters.q} placeholder="Name or subdomain" autoComplete="off" spellCheck={false} minLength={2} maxLength={80} />
        </div>
        <div className="uv-field">
          <label className="uv-field__label" htmlFor="imports-what">
            What
          </label>
          <select id="imports-what" name="importer" className="uv-field__input pc-select" defaultValue={filters.importer}>
            <option value="">Everything</option>
            {Object.entries(IMPORTER_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="uv-field">
          <label className="uv-field__label" htmlFor="imports-standing">
            Where it stands
          </label>
          <select id="imports-standing" name="standing" className="uv-field__input pc-select" defaultValue={filters.standing}>
            <option value="">Anywhere</option>
            {Object.entries(IMPORT_GROUP).map(([value, label]) => (
              <option key={value} value={`group:${value}`}>
                {label}
              </option>
            ))}
            <optgroup label="At one step">
              {Object.entries(IMPORT_STATE).map(([value, label]) => (
                <option key={value} value={`state:${value}`}>
                  {label}
                </option>
              ))}
            </optgroup>
          </select>
        </div>
        <div className="pc-filters__go">
          <Button type="submit" variant="quiet">
            Show
          </Button>
        </div>
      </form>

      <ImportsList path="/imports" query={query} again={again} empty={query ? 'No import matches this.' : 'No institution has imported anything yet.'} />
    </section>
  );
}
