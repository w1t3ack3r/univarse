'use client';

import { Button, Notice } from '@univarse/ui';
import { SelectField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { client, unwrap } from '@/lib/client-api';
import { DayField, Frame, ReasonField, text, useAction } from '../../task';
import { CourseFields, factsOf, type Option, type UnitOption } from '../CourseFields';
import type { Course } from '../words';

type Task = 'facts' | 'retire' | 'reactivate' | null;
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * A manager's changes to one course (Q15 to Q18): quiet buttons under the header, each opening one task frame. Only what
 * changed is sent, with the version it was read at (If-Match). A retired course is read, not changed: it can only be
 * brought back, under an active owner. The API decides each one on the course's owner.
 */
export function CourseActions({ c, units, levels, tags }: { c: Course; units: readonly UnitOption[]; levels: readonly Option[]; tags: readonly Option[] }) {
  const router = useRouter();
  const [task, setTask] = useState<Task>(null);
  const [done, setDone] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
  const open = (t: Task) => {
    setError(null);
    setDone(null);
    setTask(t);
  };
  const finish = (m: string) => {
    setTask(null);
    setDone(m);
    router.refresh();
  };
  const params = { path: { id: c.id }, header: { 'If-Match': `"v${String(c.version)}"` } };
  const ownerActive = units.some((u) => u.id === c.owner.id);

  return (
    <div className="pactions">
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      {task === null ? (
        <div className="pactions__menu" role="group" aria-label="Change this course">
          {c.status === 'ACTIVE' ? (
            <>
              <Button type="button" variant="quiet" onClick={() => open('facts')}>
                Edit the facts
              </Button>
              <Button type="button" variant="quiet" onClick={() => open('retire')}>
                Retire it
              </Button>
            </>
          ) : (
            <Button type="button" variant="quiet" onClick={() => open('reactivate')}>
              Bring it back
            </Button>
          )}
        </div>
      ) : null}

      {task === 'facts' ? (
        <Frame
          title="Edit the facts"
          lede="A change takes effect from the day you give, and is kept in the history."
          error={error}
          submit="Save the changes"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const next = factsOf(f);
            const was = { hours: c.contactHours.map((h) => `${h.component}:${h.hours}:${h.per}`) };
            const body = {
              ...(!c.codeLocked && next.code !== '' && next.code !== c.code ? { code: next.code } : {}),
              ...(next.title !== c.title ? { title: next.title } : {}),
              ...(next.description !== c.description ? { description: next.description } : {}),
              ...(next.creditUnits !== c.creditUnits ? { creditUnits: next.creditUnits } : {}),
              ...(next.levelId !== (c.level?.id ?? null) ? { levelId: next.levelId } : {}),
              ...(next.usualSemester !== c.usualSemester ? { usualSemester: next.usualSemester } : {}),
              ...(next.ownerId !== c.owner.id ? { ownerId: next.ownerId } : {}),
              ...(!same(next.tagIds, c.tags.map((t) => t.id)) ? { tagIds: next.tagIds } : {}),
              ...(next.contactHours && !same(next.contactHours.map((h) => `${h.component}:${h.hours}:${h.per}`), was.hours) ? { contactHours: next.contactHours } : {}),
            };
            if (Object.keys(body).length === 0) {
              setTask(null);
              setDone('Nothing changed.');
              return;
            }
            const reason = text(f, 'reason');
            void run(() => unwrap(client.PATCH('/api/v1/courses/{id}', { params, body: { ...body, effectiveFrom: text(f, 'effectiveFrom'), ...(reason ? { reason } : {}) } }))).then((r) => {
              if (r) finish('The course is changed.');
            });
          }}
        >
          <CourseFields course={c} units={units} levels={levels} tags={tags} codeLocked={c.codeLocked} />
          <div className="task__grid">
            <DayField label="Takes effect" name="effectiveFrom" />
          </div>
          <ReasonField required={false} />
        </Frame>
      ) : null}

      {task === 'retire' ? (
        <Frame
          title="Retire this course"
          lede="It stays readable, keeps its code for ever, and an equivalence can still name it. It can be brought back."
          error={error}
          submit="Retire it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            void run(() => unwrap(client.POST('/api/v1/courses/{id}/retire', { params, body: { effectiveFrom: text(f, 'effectiveFrom'), reason: text(f, 'reason') } }))).then((r) => {
              if (r) finish('The course is retired.');
            });
          }}
        >
          <div className="task__grid">
            <DayField label="From" name="effectiveFrom" />
          </div>
          <ReasonField />
        </Frame>
      ) : null}

      {task === 'reactivate' ? (
        <Frame
          title="Bring this course back"
          lede={ownerActive ? `It comes back owned by ${c.owner.name}.` : `${c.owner.name} isn’t active any more: choose the unit that owns it now.`}
          error={error}
          submit="Bring it back"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) => {
            const ownerId = text(f, 'ownerId');
            void run(() =>
              unwrap(client.POST('/api/v1/courses/{id}/reactivate', { params, body: { ...(ownerId && ownerId !== c.owner.id ? { ownerId } : {}), effectiveFrom: text(f, 'effectiveFrom'), reason: text(f, 'reason') } })),
            ).then((r) => {
              if (r) finish('The course is active again.');
            });
          }}
        >
          <div className="task__grid">
            {ownerActive ? null : (
              <SelectField label="Owned by" name="ownerId" defaultValue="" required>
                <option value="">Choose a unit</option>
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                    {u.code ? ` (${u.code})` : ''}
                  </option>
                ))}
              </SelectField>
            )}
            <DayField label="From" name="effectiveFrom" />
          </div>
          <ReasonField />
        </Frame>
      ) : null}
    </div>
  );
}
