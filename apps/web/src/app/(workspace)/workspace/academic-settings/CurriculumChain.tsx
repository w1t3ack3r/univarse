'use client';

import { ArrowLeft, ArrowRight, Button, Close, Notice, Plus } from '@univarse/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition } from 'react';
import { client, unwrap } from '@/lib/client-api';
import type { Chain } from '../curricula/words';
import { useAction, words } from '../task';

type Stage = Chain['stages'][number];
const MAX_STAGES = 8;
const keyOf = (s: Pick<Stage, 'holder'>) => `${s.holder.kind}:${s.holder.key}`;

/**
 * Spec 0048 Q16, B10: the institution's curriculum approval chain, in order. Each stage is an office (decided by its
 * holder nearest the programme) or a governance body (recorded by its chair or secretary), on or off. A change applies to
 * later submissions only; one under way keeps the chain it was submitted with. Saving needs step-up; the API decides.
 */
export function CurriculumChain({ chain }: { chain: Chain }) {
  const router = useRouter();
  const [stages, setStages] = useState<Stage[]>(chain.stages);
  const [adding, setAdding] = useState('');
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { pending: sending, error, run } = useAction();
  // “Saved” shows when the refreshed page is drawn, not before: until then the page would show the old version, and an
  // action sent from it would carry that version's If-Match.
  const [refreshing, startTransition] = useTransition();
  const pending = sending || refreshing;
  // A 412: someone changed the version first. The page is refreshed, so the message's "here are the latest values" is
  // true and a retry carries the version as it is now.
  useEffect(() => {
    if (error?.code === 'precondition.failed') startTransition(() => router.refresh());
  }, [error, router]);
  // The stages follow the chain when a refresh brings a new version (after a save, or a 412 above).
  const [seen, setSeen] = useState(chain.version);
  if (seen !== chain.version) {
    setSeen(chain.version);
    setStages(chain.stages);
  }
  const changed = JSON.stringify(stages.map((s) => [keyOf(s), s.enabled])) !== JSON.stringify(chain.stages.map((s) => [keyOf(s), s.enabled]));
  const choices = [
    ...chain.offices.map((o) => ({ value: `OFFICE:${o.key}`, label: `${o.name} (an office)`, stage: { holder: { kind: 'OFFICE' as const, key: o.key }, enabled: true, name: o.name } })),
    ...chain.bodies.map((b) => ({ value: `BODY:${b.function}`, label: `${b.name} (a body)`, stage: { holder: { kind: 'BODY' as const, key: b.function }, enabled: true, name: b.name } })),
  ].filter((c) => !stages.some((s) => keyOf(s) === c.value));
  /** The stages with the one at `i` moved `by` places. */
  const moved = (all: Stage[], i: number, by: number): Stage[] => {
    const next = [...all];
    const [it] = next.splice(i, 1);
    if (it) next.splice(i + by, 0, it);
    return next;
  };
  const edit = (f: (all: Stage[]) => Stage[]) => {
    setSaved(false);
    setProblem(null);
    setStages(f);
  };

  const save = () => {
    if (!stages.some((s) => s.enabled)) { setProblem('Keep at least one stage on: a curriculum needs someone to approve it.'); return; }
    setProblem(null);
    void run(() =>
      unwrap(
        client.PUT('/api/v1/curriculum/chain', {
          params: { header: { 'If-Match': `"v${String(chain.version)}"` } },
          body: { stages: stages.map((s) => ({ holder: s.holder, enabled: s.enabled })) },
        }),
      ),
    ).then((r) => {
      if (!r) return;
      startTransition(() => {
        setSaved(true);
        router.refresh();
      });
    });
  };

  return (
    <section className="uv-card pcard cchain" aria-labelledby="chain-title">
      <h2 id="chain-title" className="pcard__title">
        Curriculum approval chain
      </h2>
      <p className="cchain__lede">
        The stages a new or changed curriculum goes through, in order. An office’s stage is decided by its holder at the programme’s department or the nearest unit above; a body’s is recorded by its chair or secretary.
        A change applies to curricula submitted after it.
      </p>
      {saved ? (
        <Notice tone="success">
          <span role="status">The chain is saved. Curricula submitted from now on go through it.</span>
        </Notice>
      ) : null}
      {error ? <Notice requestId={error.requestId}>{words(error)}</Notice> : null}
      {problem ? <Notice>{problem}</Notice> : null}
      <ol className="cchain__stages">
        {stages.map((s, i) => (
          <li key={keyOf(s)} className="cchain__stage" data-off={!s.enabled || undefined}>
            <span className="cchain__step" aria-hidden="true">
              {i + 1}
            </span>
            <span className="cchain__main">
              <span className="cchain__name">{s.name}</span>
              <span className="cchain__kind">
                {s.holder.kind === 'OFFICE' ? 'An office' : 'A governance body'}
                {s.enabled ? '' : ' · off: skipped'}
              </span>
            </span>
            {chain.canManage ? (
              <span className="cchain__tools">
                <label className="cchain__on">
                  <input type="checkbox" checked={s.enabled} onChange={(e) => {
                      const on = e.currentTarget.checked; // read now: the updater may run after the event is gone
                      edit((all) => all.map((x, k) => (k === i ? { ...x, enabled: on } : x)));
                    }} />
                  On
                </label>
                <button type="button" className="erow__remove" disabled={i === 0} onClick={() => edit((all) => moved(all, i, -1))} aria-label={`Move ${s.name} earlier`}>
                  <ArrowLeft size={18} aria-hidden="true" className="cchain__up" />
                </button>
                <button type="button" className="erow__remove" disabled={i === stages.length - 1} onClick={() => edit((all) => moved(all, i, 1))} aria-label={`Move ${s.name} later`}>
                  <ArrowRight size={18} aria-hidden="true" className="cchain__down" />
                </button>
                <button type="button" className="erow__remove" disabled={stages.length === 1} onClick={() => edit((all) => all.filter((_, k) => k !== i))} aria-label={`Remove ${s.name}`}>
                  <Close size={18} aria-hidden="true" />
                </button>
              </span>
            ) : (
              <span className="cchain__kind">{s.enabled ? 'On' : 'Off'}</span>
            )}
          </li>
        ))}
      </ol>
      {chain.canManage ? (
        <>
          {choices.length > 0 && stages.length < MAX_STAGES ? (
            <div className="cchain__add">
              <label className="erow__field">
                <span className="erow__label">Add a stage</span>
                <select className="erow__select" value={adding} onChange={(e) => setAdding(e.currentTarget.value)}>
                  <option value="">Choose an office or a body</option>
                  {choices.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                type="button"
                variant="quiet"
                disabled={adding === ''}
                onClick={() => {
                  const c = choices.find((x) => x.value === adding);
                  if (!c) return;
                  edit((all) => [...all, c.stage]);
                  setAdding('');
                }}
              >
                <Plus size={18} aria-hidden="true" />
                Add it last
              </Button>
            </div>
          ) : null}
          <div className="task__actions">
            <Button type="button" pending={pending} disabled={!changed} onClick={save}>
              Save the chain
            </Button>
            {changed ? (
              <Button type="button" variant="quiet" onClick={() => edit(() => chain.stages)}>
                Undo the changes
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
