/**
 * Spec 0046: how the API, the worker and the platform API end when they can't start.
 *
 * `process.exit` makes the main thread join V8's background threads. One that is compiling and needs a garbage collection
 * waits for the main thread, so neither moves and the process never exits (nodejs/node issue 54918, open). A process that
 * has just started compiles the most, and Docker restarts only a container that exits. Idling first lets the main thread
 * run that collection and the compiling end. Remove this once the Node we run has the fix.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { EntryService } from './observability/entrypoint.js';
import { createLogger } from './observability/logger.js';

/** How long the main thread idles before the exit. */
export const SETTLE_MS = 500;

export interface ExitDeps {
  readonly settle: (ms: number) => Promise<unknown>;
  readonly exit: (code: number) => never;
  readonly report: (service: EntryService, err: unknown) => void;
}

const real: ExitDeps = {
  settle: (ms) => sleep(ms),
  exit: (code) => process.exit(code),
  // A logger of its own: the configuration the process's logger needs may be what failed.
  report: (service, err) => {
    createLogger({ service, env: process.env.NODE_ENV ?? 'development', version: process.env.UNIVARSE_VERSION ?? 'dev' }).fatal({ event: 'startup.failed', err }, 'Could not start');
  },
};

/** Ends the process with `code`, once V8 has had time to settle. */
export async function exitSettled(code: number, deps: Pick<ExitDeps, 'settle' | 'exit'> = real): Promise<never> {
  await deps.settle(SETTLE_MS);
  return deps.exit(code);
}

/** Runs a process's start; if it fails, logs why and exits 1. */
export async function startOrExit<T>(service: EntryService, start: () => Promise<T>, deps: ExitDeps = real): Promise<T> {
  try {
    return await start();
  } catch (err) {
    deps.report(service, err);
    return await exitSettled(1, deps);
  }
}
