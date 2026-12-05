'use client';

import { useRouter } from 'next/navigation';
import type { SubmitEvent } from 'react';

/**
 * Offices' filter by office: a POST form handled here, never submitted natively (every form is, apps/web/src/forms.spec.ts).
 * Only the office's id and the chosen view go in the address.
 */
export function OfficeFilter({ offices, officeId, view, ending }: { offices: readonly { id: string; name: string }[]; officeId: string | null; view: 'all' | 'vacant' | 'ending'; ending: number }) {
  const router = useRouter();
  return (
    <form
      method="post"
      className="offices__filter"
      onSubmit={(e: SubmitEvent<HTMLFormElement>) => {
        e.preventDefault();
        const chosen = new FormData(e.currentTarget).get('officeId');
        const p = new URLSearchParams();
        if (typeof chosen === 'string' && chosen) p.set('officeId', chosen);
        if (view === 'vacant') p.set('vacant', '1');
        if (view === 'ending') p.set('ending', String(ending));
        const qs = p.toString();
        router.push(qs ? `/workspace/staff/offices?${qs}` : '/workspace/staff/offices');
      }}
    >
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
      <button type="submit" className="uv-btn uv-btn--quiet">
        Show
      </button>
    </form>
  );
}
