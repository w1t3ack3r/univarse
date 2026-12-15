'use client';

import { Button, Notice } from '@univarse/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, type SubmitEvent } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, text, useAction, words } from '../../task';
import { CourseFields, factsOf, type Option, type UnitOption } from '../CourseFields';

/**
 * Q15 to Q17: a course is added with its code, title, units and owner; the rest is optional. The API keeps the code in
 * its one form and refuses one another course has, retired ones included. One key per attempt: a repeat sends the same
 * one and gets the same course back.
 */
export function CreateCourse({ units, levels, tags }: { units: readonly UnitOption[]; levels: readonly Option[]; tags: readonly Option[] }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const key = useRef(crypto.randomUUID());
  const go = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { ...factsOf(f), effectiveFrom: text(f, 'effectiveFrom') };
    void run(() => unwrap(client.POST('/api/v1/courses', { headers: { 'idempotency-key': key.current }, body }))).then((r) => {
      if (r) router.push(`/workspace/courses/${r.id}`);
      else key.current = crypto.randomUUID();
    });
  };
  return (
    <form method="post" className="uv-card pcard" onSubmit={go} noValidate>
      {error ? <Notice requestId={error.requestId}>{words(error)}</Notice> : null}
      <CourseFields units={units} levels={levels} tags={tags} />
      <div className="task__grid">
        <DayField label="Takes effect" name="effectiveFrom" />
      </div>
      <div className="task__actions">
        <Button type="submit" pending={pending}>
          Add the course
        </Button>
        <Link className="plist__clear" href="/workspace/courses">
          Cancel
        </Link>
      </div>
    </form>
  );
}
