import { messageFor } from '@univarse/contracts';
import Link from 'next/link';
import type { ResponseBody } from '@/lib/client-api';
import { Ribbon } from '../Ribbon';
import { count, days, type PeriodView, type WindowBrief } from '../words';

export type Run = ResponseBody<'/api/v1/calendar/rollover/{id}', 'get'>;
type Plan = Run['plan'];
type Report = Plan['structure'];

const STATUS_WORDS: Record<Run['status'], string> = {
  DRY_RUN: 'Dry run',
  CONFIRMED: 'Confirmed',
  RUNNING: 'Running',
  AWAITING_ACTIVATION: 'Waiting for activation',
  DONE: 'Done',
  PARTIAL: 'Stopped part-way',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};
export const runWords = (s: Run['status']) => STATUS_WORDS[s];
export const runChip = (s: Run['status']) =>
  s === 'DONE' ? 'cal-chip--on' : s === 'PARTIAL' || s === 'FAILED' ? 'cal-chip--danger' : s === 'CANCELLED' ? 'cal-chip--done' : s === 'DRY_RUN' ? 'cal-chip--draft' : 'cal-chip--upcoming';

/** Spec 0049 Q15, Q18: the wizard's steps, and where a run is on them. */
export const STEPS = ['Dry run', 'Prepare', 'Review', 'Activate', 'Done'] as const;
export function stepOf(r: Run): number {
  if (r.status === 'DONE') return 4;
  if (r.status === 'AWAITING_ACTIVATION') return 2;
  if (r.status === 'RUNNING' && r.activationAt) return 3;
  if (r.status === 'DRY_RUN' || r.status === 'CANCELLED') return 0;
  return 1;
}

const OPERATION_WORDS: Record<string, string> = { prepare: 'Prepare the new session', check: 'Check the academic structure', activate: 'Activate it' };
export const operationWords = (key: string) => OPERATION_WORDS[key] ?? key;

/** What wasn't copied, in words: "Score Entry (First Semester): it falls outside the new session's days." */
function skippedWords(what: string, code: string, typeName: (k: string) => string): string {
  const [kind = '', key = '', rest = ''] = what.split(':');
  const subject = kind === 'period' ? key : kind === 'window' ? `${typeName(key)}${rest ? ` (${rest})` : ''}` : `${typeName(key)}: the override for ${rest}`;
  return `${subject}: ${messageFor(code)}`;
}

/**
 * Q16 operation 1, Q17: the new session the dry run plans, drawn on the ribbon (bars as text: nothing to choose yet), with
 * what it creates or keeps, and what it leaves out and why.
 */
export function PlannedSession({ plan, today, typeName, bare = false }: { plan: Plan; today: string; typeName: (key: string) => string; bare?: boolean }) {
  const p = plan.prepare;
  const periods = p.periods.items.map(
    (x, i) => ({ id: `p${String(i)}`, sessionId: '', typeKey: x.kind, typeName: x.kind, special: x.kind !== 'SEMESTER', number: x.number, name: x.name, startDay: x.startDay, endDay: x.endDay, status: 'SCHEDULED', startedAt: null, version: 0 }) as unknown as PeriodView,
  );
  const same = (a: { kind: string; number: number | null; name: string }, b: { kind: string; number: number | null; name: string }) => a.kind === b.kind && (a.kind === 'SEMESTER' ? a.number === b.number : a.name === b.name);
  const windows = p.windows.items.map(
    (w, i) =>
      ({
        id: `w${String(i)}`,
        sessionId: '',
        periodId: w.period ? (periods[p.periods.items.findIndex((x) => same(x, w.period as NonNullable<typeof w.period>))]?.id ?? null) : null,
        typeKey: w.typeKey,
        typeName: typeName(w.typeKey),
        opensAt: w.opensAt,
        closesAt: w.closesAt,
        state: 'UPCOMING',
        overrides: w.overrides.length,
        version: 0,
      }) as unknown as WindowBrief,
  );
  const overrides = p.windows.items.reduce((n, w) => n + w.overrides.length, 0);
  const sessionWords = { CREATE: `A new session, ${p.session.name}, is created and scheduled.`, SCHEDULE: `${p.session.name}, a draft, is scheduled.`, KEEP: `${p.session.name} is kept as it is.` }[p.session.action];
  const periodWords = { COPY: `${count(p.periods.items.length, 'period')} copied from this session, a year on.`, KEEP: 'Its own periods are kept: nothing is copied over them.', NONE: 'No periods to copy: add them on the session’s page.' }[p.periods.action];
  const windowWords = {
    COPY: `${count(p.windows.items.length, 'window')}${overrides ? ` and ${count(overrides, 'override')}` : ''} copied, a year on, at the same Lagos times.`,
    KEEP: 'Its own windows are kept: nothing is copied over them.',
    NONE: 'No windows to copy: add them on the session’s page.',
  }[p.windows.action];
  const skipped = [...p.periods.skipped, ...p.windows.skipped];
  return (
    <section className={bare ? 'cal-run__plain' : 'uv-card cal-run__card'} aria-labelledby="run-plan">
      <h2 className="cal-panel__title" id="run-plan">
        {p.session.name}, as it will be prepared
      </h2>
      <ul className="cal-run__facts">
        <li>
          {sessionWords} {days(p.session.startDay, p.session.endDay)}.
        </li>
        <li>{periodWords}</li>
        <li>{windowWords}</li>
      </ul>
      <Ribbon session={{ name: p.session.name, startDay: p.session.startDay, endDay: p.session.endDay }} periods={periods} windows={windows} today={today} hrefFor={() => '#'} still />
      {skipped.length ? (
        <div className="cal-run__skipped">
          <h3>Not copied: add {skipped.length === 1 ? 'it' : 'them'} by hand if needed</h3>
          <ul>
            {skipped.map((x) => (
              <li key={`${x.what}-${x.code}`}>{skippedWords(x.what, x.code, typeName)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/** Q16 operation 2: the academic structure, a report that warns and never changes anything. */
export function StructureReport({ report, title, targetName }: { report: Report; title: string; targetName: string }) {
  return (
    <section className="uv-card cal-run__card" aria-labelledby="run-structure">
      <h2 className="cal-panel__title" id="run-structure">
        {title}
      </h2>
      <ul className="cal-checks">
        <li data-ok={report.semesters > 0 ? '' : undefined}>
          <span className="cal-checks__mark" aria-hidden="true" />
          {report.semesters > 0 ? `${count(report.semesters, 'semester')}.` : 'No semester yet: it can’t be made active without one.'}
        </li>
        {report.curricula ? (
          <li data-ok={report.curricula.without.length === 0 ? '' : undefined}>
            <span className="cal-checks__mark" aria-hidden="true" />
            {report.curricula.without.length === 0
              ? `Every active programme (${String(report.curricula.programmes)}) has a published curriculum for ${targetName}.`
              : `${count(report.curricula.without.length, 'active programme')} of ${String(report.curricula.programmes)} without a published curriculum for ${targetName}:`}
            {report.curricula.without.length ? (
              <ul className="cal-checks__list">
                {report.curricula.without.map((p) => (
                  <li key={p.id}>
                    <Link href={`/workspace/programmes/${p.id}`}>{p.name}</Link>
                    {p.code ? ` · ${p.code}` : ''}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ) : (
          <li>
            <span className="cal-checks__mark" aria-hidden="true" />
            Curricula weren’t checked: Academics is off for the institution.
          </li>
        )}
        {report.curricula && report.curricula.inReview > 0 ? (
          <li>
            <span className="cal-checks__mark" aria-hidden="true" />
            {count(report.curricula.inReview, 'curriculum', 'curricula')} in review or approved, not yet published.
          </li>
        ) : null}
        {report.windowTypesWithoutPeriod.map((t) => (
          <li key={t.typeKey}>
            <span className="cal-checks__mark" aria-hidden="true" />
            No {t.needs} period, so no {t.name} window can be set.
          </li>
        ))}
      </ul>
      <p className="cal__note">This is a report: only a missing semester stops the activation.</p>
    </section>
  );
}

/** Q6, Q18: what activating does. */
export function ActivationFacts({ plan }: { plan: Plan['activation'] }) {
  return (
    <ul className="cal-run__facts">
      {plan.completes ? <li>{plan.completes} is completed, with its running semester.</li> : <li>No session is active now.</li>}
      <li>
        {plan.activates} becomes the active session{plan.firstSemester ? `, with its ${plan.firstSemester} running` : ''}.
      </li>
      {plan.problem ? <li className="cal-run__problem">{messageFor(plan.problem)}</li> : null}
    </ul>
  );
}

/** Q19: the operations, in order, each with what it did or why it stopped. */
export function Operations({ run }: { run: Run }) {
  return (
    <ol className="cal-ops">
      {run.operations.map((o) => {
        const r = o.result as Record<string, unknown> | null;
        return (
          <li key={o.key} data-status={o.status.toLowerCase()}>
            <span className="cal-ops__mark" aria-hidden="true" />
            <span className="cal-row__main">
              <span className="cal-row__name">{operationWords(o.key)}</span>
              <span className="cal-row__sub">
                {o.status === 'DONE'
                  ? o.key === 'prepare' && r
                    ? `Done: ${count(Number(r.periods ?? 0), 'period')}, ${count(Number(r.windows ?? 0), 'window')} and ${count(Number(r.overrides ?? 0), 'override')} made.`
                    : 'Done.'
                  : o.status === 'FAILED'
                    ? `Stopped: ${messageFor(o.failure ?? undefined)}`
                    : o.key === 'activate' && !run.activationAt
                      ? 'Waits for its own confirmation.'
                      : 'Not yet.'}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
