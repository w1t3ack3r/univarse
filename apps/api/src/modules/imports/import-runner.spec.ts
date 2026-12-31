// Spec 0044 F1: when the worker's next import pass starts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../config/config.js';
import { ImportRunner } from './import-runner.js';

const nothing = { steps: 0, unfinished: 0, expired: 0, purged: 0, mirrored: 0 };
const runnerWith = (IMPORT_INTERVAL_MS: number) => {
  const none = undefined as never;
  return new ImportRunner(none, { IMPORT_INTERVAL_MS } as AppConfig, none, none, none, none, none, none, none);
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('the import worker’s passes', () => {
  it('follow at once while a commit has batches left, and otherwise after the interval', async () => {
    const runner = runnerWith(2000);
    const pass = vi.spyOn(runner, 'pass').mockResolvedValue(nothing).mockResolvedValueOnce({ ...nothing, unfinished: 1 }).mockResolvedValueOnce({ ...nothing, unfinished: 2 });
    runner.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(pass).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1900);
    expect(pass).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(100);
    expect(pass).toHaveBeenCalledTimes(4);
    await runner.stop();
  });

  it('wait the interval after one that failed', async () => {
    const runner = runnerWith(2000);
    const pass = vi.spyOn(runner, 'pass').mockRejectedValue(new Error('an institution failed'));
    runner.start();
    await vi.advanceTimersByTimeAsync(1900);
    expect(pass).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(pass).toHaveBeenCalledTimes(2);
    await runner.stop();
  });

  it('end when the worker stops, with batches left', async () => {
    const runner = runnerWith(2000);
    const pass = vi.spyOn(runner, 'pass').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 50));
      return { ...nothing, unfinished: 1 };
    });
    runner.start();
    await vi.advanceTimersByTimeAsync(10);
    const stopped = runner.stop();
    await vi.advanceTimersByTimeAsync(5000);
    await stopped;
    expect(pass).toHaveBeenCalledTimes(1);
  });
});
