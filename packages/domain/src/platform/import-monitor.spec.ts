import { describe, expect, it } from 'vitest';
import { IMPORT_STUCK_MS, importGroup, isImportStuck, type ImportStateName } from './import-monitor.js';

const now = new Date('2027-01-04T09:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);
const at = (state: ImportStateName, ms = 0, served = true) => importGroup({ state, changedAt: ago(ms), served }, now);

describe('an import’s group (spec 0051 Q23)', () => {
  it('puts each state that just moved in its group', () => {
    expect(['READING', 'VALIDATING', 'COMMITTING', 'MAPPING', 'PREVIEW_READY', 'FAILED', 'DONE', 'CANCELLED', 'EXPIRED'].map((s) => at(s as ImportStateName))).toEqual([
      'working', 'working', 'working', 'waiting', 'waiting', 'attention', 'finished', 'finished', 'finished',
    ]);
  });

  it('calls a working import stuck at 10 minutes without a change, not a moment before', () => {
    for (const s of ['READING', 'VALIDATING', 'COMMITTING'] as const) {
      expect(at(s, IMPORT_STUCK_MS - 1)).toBe('working');
      expect(at(s, IMPORT_STUCK_MS)).toBe('attention');
    }
  });

  it('never calls one waiting for a person stuck, however long it waits', () => {
    for (const s of ['MAPPING', 'PREVIEW_READY'] as const) expect(at(s, 7 * 86_400_000)).toBe('waiting');
    for (const s of ['DONE', 'CANCELLED', 'EXPIRED'] as const) expect(at(s, 400 * 86_400_000)).toBe('finished');
  });

  it('an import the worker may not touch is paused, not stuck; a failed one still failed', () => {
    expect(at('COMMITTING', 30 * 86_400_000, false)).toBe('working');
    expect(at('FAILED', 30 * 86_400_000, false)).toBe('attention');
  });

  it('a failure isn’t "stuck": the two are told apart', () => {
    expect(isImportStuck({ state: 'FAILED', changedAt: ago(IMPORT_STUCK_MS * 2), served: true }, now)).toBe(false);
  });
});
