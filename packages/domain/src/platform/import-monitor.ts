/**
 * Spec 0051 Q23: which imports wait for a person at the institution, which are working, and which need UniVarse's
 * attention. Pure, so each edge is tested without a database. Most imports that look stuck are waiting for someone to
 * match columns or confirm a preview, and that is never a fault.
 */

export type ImportStateName = 'READING' | 'MAPPING' | 'VALIDATING' | 'PREVIEW_READY' | 'COMMITTING' | 'DONE' | 'FAILED' | 'CANCELLED' | 'EXPIRED';
export type ImportGroup = 'waiting' | 'working' | 'attention' | 'finished';

/** The states where the next move is a person's at the institution. */
export const IMPORT_WAITING_STATES = ['MAPPING', 'PREVIEW_READY'] as const satisfies readonly ImportStateName[];
/** The states where the next move is the worker's. */
export const IMPORT_WORKING_STATES = ['READING', 'VALIDATING', 'COMMITTING'] as const satisfies readonly ImportStateName[];

/** The institutions whose imports the worker runs (and whose shard is in service: SERVABLE_SHARD_STATUSES). */
export const IMPORT_SERVED_STATUSES = ['ACTIVE', 'ONBOARDING', 'OFFBOARDING'] as const;

/** Working this long with no change is stuck. A commit changes at every batch; the rest take a minute or two. */
export const IMPORT_STUCK_MS = 10 * 60_000;
/** How long a failure stays in the console's inbox. */
export const IMPORT_FAILED_FOR_MS = 7 * 86_400_000;

export interface ImportFacts {
  readonly state: ImportStateName;
  /** When the import itself last changed. */
  readonly changedAt: Date;
  /** The worker serves its institution now: not suspended or closed, and its database in service. */
  readonly served: boolean;
}

/** An import the worker may not touch is paused, not stuck: it moves again when its institution is served. */
export const isImportStuck = (i: ImportFacts, now: Date): boolean =>
  i.served && (IMPORT_WORKING_STATES as readonly string[]).includes(i.state) && i.changedAt.getTime() <= now.getTime() - IMPORT_STUCK_MS;

export function importGroup(i: ImportFacts, now: Date): ImportGroup {
  if (i.state === 'FAILED' || isImportStuck(i, now)) return 'attention';
  if ((IMPORT_WAITING_STATES as readonly string[]).includes(i.state)) return 'waiting';
  if ((IMPORT_WORKING_STATES as readonly string[]).includes(i.state)) return 'working';
  return 'finished';
}
