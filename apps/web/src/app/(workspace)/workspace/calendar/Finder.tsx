'use client';

import { TextField } from '@univarse/ui/client';
import { useEffect, useId, useRef, useState } from 'react';
import { client, unwrap } from '@/lib/client-api';

export interface Found {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
  /** Shown muted after the name: a programme's award, a unit's type. */
  readonly sub?: string | undefined;
}

/** What the finder searches: programmes, or units of the structure (not archived). */
export type FinderKind = 'programme' | 'unit';

async function search(kind: FinderKind, q: string): Promise<Found[]> {
  if (kind === 'programme') {
    const page = await unwrap(client.GET('/api/v1/programmes', { params: { query: { q, limit: '8' } } }));
    return page.data.map((p) => ({ id: p.id, name: p.name, code: p.code, sub: p.qualification.abbreviation }));
  }
  const tree = await unwrap(client.GET('/api/v1/org/units', { params: { query: { q } } }));
  // Spec 0049 A8: an override is for a unit that isn't archived (the list leaves archived ones out).
  return tree.data.slice(0, 8).map((u) => ({ id: u.id, name: u.name, code: u.code }));
}

/**
 * Find one programme or unit by name or code, and choose it. Results come as the person types (after two characters, a
 * moment after they stop); each is a 44px button that says whether it's chosen. Nothing is chosen until one is pressed.
 */
export function Finder({ kind, label, chosen, onChoose, hint }: { kind: FinderKind; label: string; chosen: Found | null; onChoose: (f: Found) => void; hint?: string }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Found[] | null>(null);
  const [failed, setFailed] = useState(false);
  const turn = useRef(0);
  const listId = useId();
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setFound(null);
      return;
    }
    const mine = ++turn.current;
    const t = setTimeout(() => {
      search(kind, term)
        .then((r) => {
          if (mine === turn.current) {
            setFailed(false);
            setFound(r);
          }
        })
        .catch(() => {
          if (mine === turn.current) setFailed(true);
        });
    }, 250);
    return () => clearTimeout(t);
  }, [q, kind]);
  return (
    <div className="cal-finder">
      <TextField
        label={label}
        name={`find-${kind}`}
        type="search"
        autoComplete="off"
        value={q}
        onChange={(e) => setQ(e.currentTarget.value)}
        hint={hint ?? (kind === 'programme' ? 'Type part of its name or code.' : 'Type part of the unit’s name or code.')}
        aria-controls={listId}
      />
      <div id={listId} aria-live="polite">
        {failed ? <p className="cal__note">Searching didn’t work just now. Try again in a moment.</p> : null}
        {found && found.length === 0 ? <p className="cal__note">Nothing matches “{q.trim()}”.</p> : null}
        {found && found.length > 0 ? (
          <ul className="cal-results" aria-label={kind === 'programme' ? 'Programmes found' : 'Units found'}>
            {found.map((f) => (
              <li key={f.id}>
                <button type="button" aria-pressed={chosen?.id === f.id} onClick={() => onChoose(f)}>
                  <span className="cal-row__name">{f.sub ? `${f.sub} ${f.name}` : f.name}</span>
                  {f.code ? <span className="cal-row__sub"> · {f.code}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
