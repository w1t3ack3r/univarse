'use client';

import { ArrowRight } from '@univarse/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { client, unwrap, type ResponseBody } from '@/lib/client-api';

type Appointment = ResponseBody<'/api/v1/appointments', 'get'>['data'][number];
type Vacancy = ResponseBody<'/api/v1/offices/vacancies', 'get'>['data'][number];
type StaffRow = ResponseBody<'/api/v1/staff', 'get'>['data'][number];

const SHOWN = 8;
const name = (s: StaffRow) => [s.title, s.firstName, s.surname].filter(Boolean).join(' ');

/**
 * Spec 0044 Q20, PR C: the unit page's Leadership and Staff. They need staff.profile.view over the unit (the API
 * scopes both lists): org.unit.view alone never shows a person. The Structure page stays the tree; the Staff page is
 * where the whole list lives.
 */
export function UnitPeople({ unitId }: { unitId: string }) {
  const [lead, setLead] = useState<readonly Appointment[] | null>(null);
  const [vacant, setVacant] = useState<readonly Vacancy[]>([]);
  const [staff, setStaff] = useState<{ rows: readonly StaffRow[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.all([
      unwrap(client.GET('/api/v1/appointments', { params: { query: { unitId, limit: '50' } } })),
      unwrap(client.GET('/api/v1/offices/vacancies')),
      unwrap(client.GET('/api/v1/staff', { params: { query: { unitId, limit: String(SHOWN) } } })),
    ])
      .then(([a, v, s]) => {
        if (!live) return;
        setLead(a.data);
        setVacant(v.data.filter((x) => x.unit?.id === unitId));
        setStaff({ rows: s.data, more: s.page.hasMore });
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [unitId]);

  if (failed) return null;
  if (!lead || !staff) {
    return (
      <p className="org-people__loading" role="status">
        Loading who leads it…
      </p>
    );
  }
  const holders = [...lead].sort((a, b) => a.office.name.localeCompare(b.office.name));
  return (
    <>
      <section className="org-people" aria-labelledby="org-lead-title">
        <h3 id="org-lead-title" className="org-people__title">
          Leadership
        </h3>
        <ul className="org-people__list">
          {holders.map((a) => (
            <li key={a.id} className="org-people__row">
              <span className="org-people__office">
                {a.acting ? 'Acting ' : ''}
                {a.office.name}
              </span>
              <Link className="org-people__name" href={`/workspace/staff/${a.staff.id}`}>
                {a.staff.name}
              </Link>
            </li>
          ))}
          {vacant
            .filter((v) => !v.acting)
            .map((v) => (
              <li key={v.office.id} className="org-people__row">
                <span className="org-people__office">{v.office.name}</span>
                <span className="org-people__vacant">Vacant</span>
              </li>
            ))}
          {holders.length === 0 && vacant.length === 0 ? <li className="org-people__row org-people__none">No office is held here.</li> : null}
        </ul>
      </section>
      <section className="org-people" aria-labelledby="org-staff-title">
        <h3 id="org-staff-title" className="org-people__title">
          Staff
        </h3>
        <ul className="org-people__list">
          {staff.rows.map((s) => (
            <li key={s.id} className="org-people__row">
              <Link className="org-people__name" href={`/workspace/staff/${s.id}`}>
                {name(s)}
              </Link>
              <span className="org-people__meta">{s.rank?.name ?? s.staffNumber}</span>
            </li>
          ))}
          {staff.rows.length === 0 ? <li className="org-people__row org-people__none">No staff in this unit or under it.</li> : null}
        </ul>
        {staff.rows.length ? (
          <Link className="org-people__all" href={`/workspace/staff?unitId=${unitId}`}>
            {staff.more ? 'See them all in Staff' : 'See them in Staff'}
            <ArrowRight size={18} />
          </Link>
        ) : null}
      </section>
    </>
  );
}
