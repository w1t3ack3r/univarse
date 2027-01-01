'use client';

import { ImportsList } from '../../../components/imports-list';

/** Spec 0051 Q21: what this institution has imported, newest first. The Imports page shows every institution's. */
export function ImportsSection({ tenantId }: { tenantId: string }) {
  return (
    <section className="pc-section" aria-labelledby="t-imports">
      <h2 id="t-imports" className="pc-section__title">
        Imports
      </h2>
      <p className="pc-section__lead">What it has brought in from spreadsheets. Counts only: the rows and the files stay with the institution.</p>
      <ImportsList path={`/tenants/${tenantId}/imports`} query="limit=5" one empty="Nothing imported yet." />
    </section>
  );
}
