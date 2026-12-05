'use client';

import { Search } from '@univarse/ui';
import { TextField } from '@univarse/ui/client';
import { useEffect, useId, useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { rollName, type StaffRow } from './words';

/**
 * Find a staff member by name or number (the roll's own search, in the caller's scope) and choose one: a findable radio
 * list, as the Structure page's move form does. The chosen id goes with the form as `staffId`.
 */
export function StaffPicker({ label = 'Staff member', initial }: { label?: string; initial?: { id: string; name: string } | undefined }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<readonly StaffRow[]>([]);
  const [chosen, setChosen] = useState<{ id: string; name: string } | null>(initial ?? null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setFound([]);
      return;
    }
    let live = true;
    setBusy(true);
    const t = setTimeout(() => {
      unwrap(client.GET('/api/v1/staff', { params: { query: { q: term, limit: '8', serviceState: 'IN_SERVICE' } } }))
        .then((r) => {
          if (live) setFound(r.data);
        })
        .catch(() => {
          if (live) setFound([]);
        })
        .finally(() => {
          if (live) setBusy(false);
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  return (
    <fieldset className="picker">
      <legend className="uv-field__label">{label}</legend>
      {chosen ? <input type="hidden" name="staffId" value={chosen.id} /> : null}
      <div className="roll__search">
        <span className="roll__search-icon" aria-hidden="true">
          <Search size={20} />
        </span>
        <TextField label="Find by name or staff number" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" aria-controls={`${id}-list`} />
      </div>
      <ul id={`${id}-list`} className="picker__list" aria-busy={busy || undefined}>
        {chosen && !found.some((s) => s.id === chosen.id) ? (
          <li>
            <label className="picker__option">
              <input type="radio" name={`${id}-who`} checked readOnly />
              {chosen.name}
            </label>
          </li>
        ) : null}
        {found.map((s) => (
          <li key={s.id}>
            <label className="picker__option">
              <input type="radio" name={`${id}-who`} checked={chosen?.id === s.id} onChange={() => setChosen({ id: s.id, name: rollName(s) })} />
              <span>
                {rollName(s)}
                <span className="picker__meta">
                  {s.staffNumber}
                  {s.primaryUnit ? ` · ${s.primaryUnit.name}` : ''}
                </span>
              </span>
            </label>
          </li>
        ))}
        {q.trim().length >= 2 && !busy && found.length === 0 ? <li className="picker__none">No one in service matches.</li> : null}
      </ul>
    </fieldset>
  );
}
