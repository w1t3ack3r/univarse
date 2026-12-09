'use client';

import { Button, Notice } from '@univarse/ui';
import { SelectField, TextAreaField, TextField } from '@univarse/ui/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type SubmitEvent } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, text, useAction, words } from '../../task';
import { STUDY_MODES, type Qualification } from '../words';

/**
 * Q5 to Q8: a programme is set up planned, with its award, mode, owner and normal duration; its code, routes and
 * status come after (Q10). The shortest and longest durations are suggested by the API when left empty. One key per
 * attempt: a repeat sends the same one and gets the same programme back.
 */
export function CreateProgramme({ qualifications, units }: { qualifications: readonly Qualification[]; units: readonly { id: string; name: string; code: string | null }[] }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const key = useRef(crypto.randomUUID());
  const [qualificationId, setQualificationId] = useState('');
  const [semesters, setSemesters] = useState('');
  const q = qualifications.find((x) => x.id === qualificationId);
  // Two semesters a level: the programme takes its award's first levels (the domain's levelsNeeded).
  const n = Number(semesters);
  const used = q && Number.isInteger(n) && n >= 1 ? q.levels.slice(0, Math.ceil(n / 2)) : [];
  const levelsHint = !q
    ? 'Two semesters a level.'
    : used.length === 0
      ? `Two semesters a level. ${q.abbreviation} has ${q.levels[0] ?? ''} to ${q.levels.at(-1) ?? ''}.`
      : Math.ceil(n / 2) > q.levels.length
        ? `${q.abbreviation} has only ${String(q.levels.length)} levels: at most ${String(q.levels.length * 2)} semesters.`
        : `${used.length === 1 ? (used[0] ?? '') : `${used[0] ?? ''} to ${used.at(-1) ?? ''}`}.`;
  const go = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const num = (k: string) => (text(f, k) === '' ? undefined : Number(text(f, k)));
    const body = {
      name: text(f, 'name'),
      qualificationId,
      studyMode: text(f, 'studyMode') as keyof typeof STUDY_MODES,
      ownerId: text(f, 'ownerId'),
      code: text(f, 'code') || null,
      description: text(f, 'description') || null,
      normalSemesters: Number(semesters),
      ...(num('minSemesters') === undefined ? {} : { minSemesters: num('minSemesters') as number }),
      ...(num('maxSemesters') === undefined ? {} : { maxSemesters: num('maxSemesters') as number }),
      graduationUnits: num('graduationUnits') ?? null,
      firstSession: text(f, 'firstSession') || null,
      effectiveFrom: text(f, 'effectiveFrom'),
    };
    void run(() => unwrap(client.POST('/api/v1/programmes', { headers: { 'idempotency-key': key.current }, body }))).then((r) => {
      if (r) router.push(`/workspace/programmes/${r.id}`);
      else key.current = crypto.randomUUID();
    });
  };
  return (
    <form method="post" className="uv-card pcard" onSubmit={go} noValidate>
      {error ? <Notice requestId={error.requestId}>{words(error)}</Notice> : null}
      <div className="task__grid">
        <SelectField label="Qualification" value={qualificationId} onChange={(e) => setQualificationId(e.target.value)} required>
          <option value="">Choose one</option>
          {qualifications.map((x) => (
            <option key={x.id} value={x.id}>
              {x.abbreviation} ({x.name})
            </option>
          ))}
        </SelectField>
        <TextField label="Name" name="name" maxLength={160} required hint={q ? `Without the award: “${q.abbreviation}” is shown with it.` : 'Without the award, which is shown with it.'} />
        <SelectField label="Study mode" name="studyMode" defaultValue="FULL_TIME">
          {Object.entries(STUDY_MODES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </SelectField>
        <SelectField label="Owned by" name="ownerId" defaultValue="" required hint="An active academic or research unit.">
          <option value="">Choose a unit</option>
          {units.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
              {u.code ? ` (${u.code})` : ''}
            </option>
          ))}
        </SelectField>
        <TextField label="Normal duration, in semesters" name="normalSemesters" type="number" min={1} max={60} value={semesters} onChange={(e) => setSemesters(e.target.value)} required hint={levelsHint} />
        <TextField label="Shortest, in semesters (optional)" name="minSemesters" type="number" min={1} max={60} hint="The normal duration if empty." />
        <TextField label="Longest, in semesters (optional)" name="maxSemesters" type="number" min={1} max={60} hint="One and a half times the normal, if empty." />
        <TextField label="Code (optional)" name="code" maxLength={20} hint="Suggested from the award and the owner if empty." />
        <TextField label="Units to graduate (optional)" name="graduationUnits" type="number" min={1} max={999} />
        <TextField label="First session (optional)" name="firstSession" maxLength={20} hint="Two years: 2025/2026." />
        <DayField label="Takes effect" name="effectiveFrom" />
      </div>
      <TextAreaField label="Description (optional)" name="description" rows={3} maxLength={2000} />
      <div className="task__actions">
        <Button type="submit" pending={pending} disabled={!qualificationId || !(Number.isInteger(n) && n >= 1)}>
          Add the programme
        </Button>
        <Link className="plist__clear" href="/workspace/programmes">
          Cancel
        </Link>
      </div>
    </form>
  );
}
