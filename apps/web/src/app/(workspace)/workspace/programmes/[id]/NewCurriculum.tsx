'use client';

import { Button, buttonClass, Notice, Plus, Upload } from '@univarse/ui';
import Link from 'next/link';
import { TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { admittingNow, sessionProblem, type VersionRow } from '../../curricula/words';
import { currentSession, NO_SESSIONS, type InstitutionSessions } from '../../calendar/sessions';
import { Frame, text, useAction } from '../../task';

/**
 * Spec 0048 Q3, Q7: a new curriculum for a cohort, empty (the programme's levels, ready to fill) or made from one of its
 * versions. Either way it's a draft; the API decides who may.
 */
export function NewCurriculum({ programmeId, versions, own = NO_SESSIONS }: { programmeId: string; versions: readonly VersionRow[]; own?: InstitutionSessions }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
  const key = useRef(crypto.randomUUID());
  const latest = versions[0];
  if (!open) {
    return (
      <div className="pactions">
        <div className="pactions__menu">
          <Button
            type="button"
            variant="quiet"
            onClick={() => {
              setError(null);
              setOpen(true);
            }}
          >
            <Plus size={18} aria-hidden="true" />
            Start a curriculum
          </Button>
          {/* Spec 0048 PR D2b: or from the department's spreadsheet, as a draft checked before it's made. */}
          <Link className={buttonClass('quiet')} href={`/workspace/imports/new?importer=curriculum.versions&programme=${programmeId}`}>
            <Upload size={18} aria-hidden="true" />
            Import from a spreadsheet
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="pactions">
      {problem ? (
        <Notice>{problem}</Notice>
      ) : null}
      <Frame
        title="Start a curriculum"
        lede="It starts as a draft that only you and the programme’s other preparers see, until it’s submitted for review."
        error={error}
        submit="Start the draft"
        pending={pending}
        onCancel={() => setOpen(false)}
        onSubmit={(f) => {
          const cohort = text(f, 'cohort');
          const bad = sessionProblem(cohort);
          if (bad) { setProblem(bad); return; }
          setProblem(null);
          const label = text(f, 'label');
          const from = text(f, 'from');
          const extra = label ? { label } : {};
          const headers = { 'idempotency-key': key.current };
          void run(() =>
            from === ''
              ? unwrap(client.POST('/api/v1/curricula', { headers, body: { programmeId, cohort, ...extra } }))
              : unwrap(client.POST('/api/v1/curricula/{id}/copy', { params: { path: { id: from } }, headers, body: { cohort, ...extra } })),
          ).then((r) => {
            if (r) router.push(`/workspace/curricula/${r.id}`);
            else key.current = crypto.randomUUID();
          });
        }}
      >
        <div className="task__grid">
          <TextField label="First cohort" name="cohort" defaultValue={currentSession(own, admittingNow())} maxLength={9} required hint="It applies to the students admitted in this session, and after, until a newer one." />
          <TextField label="Label (optional)" name="label" maxLength={20} hint="Left empty, the next free one for that year, such as 2025.1." />
        </div>
        <fieldset className="pactions__checks">
          <legend className="uv-field__label">Start from</legend>
          <label className="pactions__radio">
            <input type="radio" name="from" value="" defaultChecked={latest === undefined} />
            <span>
              Nothing: the programme’s levels, ready to fill
            </span>
          </label>
          {versions.map((v) => (
            <label key={v.id} className="pactions__radio">
              <input type="radio" name="from" value={v.id} defaultChecked={v.id === latest?.id} />
              <span>
                A copy of version {v.label} ({v.cohort})
              </span>
            </label>
          ))}
        </fieldset>
      </Frame>
    </div>
  );
}
