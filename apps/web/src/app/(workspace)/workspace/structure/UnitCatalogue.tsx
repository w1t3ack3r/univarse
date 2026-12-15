'use client';

import { ArrowRight } from '@univarse/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { client, unwrap, type ResponseBody } from '@/lib/client-api';

type ProgrammeRow = ResponseBody<'/api/v1/programmes', 'get'>['data'][number];
type CourseRow = ResponseBody<'/api/v1/courses', 'get'>['data'][number];

const SHOWN = 8;

/**
 * Spec 0047 PR D2: the unit page's programmes and courses, those it owns or a unit under it does. Reading the catalogue
 * isn't limited by scope (Q24), so anyone who reads programmes or courses sees them; each list links to its page,
 * filtered to this unit. Closed programmes and retired courses are left out, as their lists leave them out.
 */
export function UnitCatalogue({ unitId, programmes, courses }: { unitId: string; programmes: boolean; courses: boolean }) {
  const [ps, setPs] = useState<{ rows: readonly ProgrammeRow[]; more: boolean } | null>(null);
  const [cs, setCs] = useState<{ rows: readonly CourseRow[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.all([
      programmes ? unwrap(client.GET('/api/v1/programmes', { params: { query: { unitId, limit: String(SHOWN) } } })) : null,
      courses ? unwrap(client.GET('/api/v1/courses', { params: { query: { unitId, limit: String(SHOWN) } } })) : null,
    ])
      .then(([p, c]) => {
        if (!live) return;
        if (p) setPs({ rows: p.data, more: p.page.hasMore });
        if (c) setCs({ rows: c.data, more: c.page.hasMore });
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [unitId, programmes, courses]);

  if (failed) return null;
  if ((programmes && !ps) || (courses && !cs)) {
    return (
      <p className="org-people__loading" role="status">
        Loading what it teaches…
      </p>
    );
  }
  return (
    <>
      {ps ? (
        <section className="org-people" aria-labelledby="org-programmes-title">
          <h3 id="org-programmes-title" className="org-people__title">
            Programmes
          </h3>
          <ul className="org-people__list">
            {ps.rows.map((p) => (
              <li key={p.id} className="org-people__row">
                <Link className="org-people__name" href={`/workspace/programmes/${p.id}`}>
                  {p.qualification.abbreviation} {p.name}
                </Link>
                <span className="org-people__meta">{p.code ?? 'No code yet'}</span>
              </li>
            ))}
            {ps.rows.length === 0 ? <li className="org-people__row org-people__none">No programme is owned here or under it.</li> : null}
          </ul>
          {ps.rows.length ? (
            <Link className="org-people__all" href={`/workspace/programmes?unitId=${unitId}`}>
              {ps.more ? 'See them all in Programmes' : 'See them in Programmes'}
              <ArrowRight size={18} />
            </Link>
          ) : null}
        </section>
      ) : null}
      {cs ? (
        <section className="org-people" aria-labelledby="org-courses-title">
          <h3 id="org-courses-title" className="org-people__title">
            Courses
          </h3>
          <ul className="org-people__list">
            {cs.rows.map((c) => (
              <li key={c.id} className="org-people__row">
                <Link className="org-people__name" href={`/workspace/courses/${c.id}`}>
                  {c.code} {c.title}
                </Link>
                <span className="org-people__meta">{`${String(c.creditUnits)} ${c.creditUnits === 1 ? 'unit' : 'units'}`}</span>
              </li>
            ))}
            {cs.rows.length === 0 ? <li className="org-people__row org-people__none">No course is owned here or under it.</li> : null}
          </ul>
          {cs.rows.length ? (
            <Link className="org-people__all" href={`/workspace/courses?unitId=${unitId}`}>
              {cs.more ? 'See them all in Courses' : 'See them in Courses'}
              <ArrowRight size={18} />
            </Link>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
