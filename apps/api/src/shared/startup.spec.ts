import { describe, expect, it, vi } from 'vitest';
import { exitSettled, SETTLE_MS, startOrExit, type ExitDeps } from './startup.js';

class Exited extends Error {}

/** Records what happened, in order; `exit` throws, as the real one never returns. */
function deps() {
  const calls: string[] = [];
  const d: ExitDeps = {
    settle: (ms) => {
      calls.push(`settle ${String(ms)}`);
      return Promise.resolve().then(() => calls.push('settled'));
    },
    exit: (code) => {
      calls.push(`exit ${String(code)}`);
      throw new Exited();
    },
    report: (service, err) => calls.push(`${service}: ${(err as Error).message}`),
  };
  return { calls, d };
}

describe('[spec 0046] a process that can’t start always exits', () => {
  it('[X1] a failed start is reported first, then the process settles, then it exits 1', async () => {
    const { calls, d } = deps();
    await expect(startOrExit('worker', () => Promise.reject(new Error('no relay')), d)).rejects.toBeInstanceOf(Exited);
    expect(calls).toEqual(['worker: no relay', `settle ${String(SETTLE_MS)}`, 'settled', 'exit 1']);
  });

  it('[X1] a start that succeeds gives its value, and ends nothing', async () => {
    const { calls, d } = deps();
    expect(await startOrExit('api', () => Promise.resolve(42), d)).toBe(42);
    expect(calls).toEqual([]);
  });

  it('[X5] a normal stop settles, then exits 0', async () => {
    const { calls, d } = deps();
    await expect(exitSettled(0, d)).rejects.toBeInstanceOf(Exited);
    expect(calls).toEqual([`settle ${String(SETTLE_MS)}`, 'settled', 'exit 0']);
  });

  it('[X1] by default it is process.exit, after the half second', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Exited();
    });
    try {
      const from = performance.now();
      await expect(exitSettled(3)).rejects.toBeInstanceOf(Exited);
      expect(performance.now() - from).toBeGreaterThanOrEqual(SETTLE_MS - 20);
      expect(exit).toHaveBeenCalledExactlyOnceWith(3);
    } finally {
      exit.mockRestore();
    }
  });
});
