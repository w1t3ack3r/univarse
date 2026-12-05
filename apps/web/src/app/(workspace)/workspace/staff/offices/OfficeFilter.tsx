'use client';

import { useRouter } from 'next/navigation';
import type { SubmitEvent } from 'react';

interface UnitOption {
  id: string;
  name: string;
  code: string | null;
}

/**
 * Offices' filters, by office and by unit (a unit shows its own offices and those of the units under it): a POST form
 * handled here, never submitted natively (every form is, apps/web/src/forms.spec.ts). Only ids and the chosen view go in
 * the address.
 */
export function OfficeFilter({
  offices,
  units,
  officeId,
  unitId,
  view,
  ending,
}: {
  offices: readonly { id: string; name: string }[];
  units: readonly UnitOption[];
  officeId: string | null;
  unitId: string | null;
  view: 'all' | 'vacant' | 'ending';
  ending: number;
}) {
  const router = useRouter();
  const byName = [...units].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <form
      method="post"
      className="offices__filter"
      onSubmit={(e: SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const p = new URLSearchParams();
        for (const k of ['officeId', 'unitId']) {
          const v = f.get(k);
          if (typeof v === 'string' && v) p.set(k, v);
        }
        if (view === 'vacant') p.set('vacant', '1');
        if (view === 'ending') p.set('ending', String(ending));
        const qs = p.toString();
        router.push(qs ? `/workspace/staff/offices?${qs}` : '/workspace/staff/offices');
      }}
    >
      <span className="offices__field">
        <label className="uv-field__label" htmlFor="office-filter">
          Office
        </label>
        <select id="office-filter" name="officeId" defaultValue={officeId ?? ''} className="uv-field__input uv-field__input--select">
          <option value="">Every office</option>
          {offices.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </span>
      {byName.length ? (
        <span className="offices__field">
          <label className="uv-field__label" htmlFor="unit-filter">
            Unit, with the units under it
          </label>
          <select id="unit-filter" name="unitId" defaultValue={unitId ?? ''} className="uv-field__input uv-field__input--select">
            <option value="">Every unit</option>
            {byName.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
                {u.code ? ` (${u.code})` : ''}
              </option>
            ))}
          </select>
        </span>
      ) : null}
      <button type="submit" className="uv-btn uv-btn--quiet">
        Show
      </button>
    </form>
  );
}
