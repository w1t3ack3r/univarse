import { describe, expect, it } from 'vitest';
import { SETUP_ITEMS, setupChecklist, type SetupCount, type SetupItem } from './checklist.js';

const all = (c: SetupCount | null): Map<SetupItem, SetupCount | null> => new Map(SETUP_ITEMS.map((i) => [i, c]));

describe('the setup checklist (spec 0050 Q22)', () => {
  it('an empty institution has everything to do, in order', () => {
    const { lines, complete } = setupChecklist(all({ have: 0, need: 1 }));
    expect([lines.map((l) => l.item), new Set(lines.map((l) => l.state)), complete]).toEqual([[...SETUP_ITEMS], new Set(['TO_DO']), false]);
  });

  it('a half-set one says how many of how many', () => {
    const { lines, complete } = setupChecklist(all({ have: 3, need: 3 }).set('heads', { have: 4, need: 6 }));
    expect(lines.filter((l) => l.state !== 'DONE')).toEqual([{ item: 'heads', state: 'TO_DO', have: 4, need: 6 }]);
    expect(complete).toBe(false);
  });

  it('a complete one is complete, with more than it needs too', () => {
    expect(setupChecklist(all({ have: 9, need: 1 })).complete).toBe(true);
  });

  it('nothing needed yet isn’t done', () => {
    const { lines, complete } = setupChecklist(all({ have: 1, need: 1 }).set('curricula', { have: 0, need: 0 }));
    expect([lines.find((l) => l.item === 'curricula')?.state, complete]).toEqual(['TO_DO', false]);
  });

  it('a check that couldn’t run is unknown, and never complete', () => {
    const { lines, complete } = setupChecklist(all({ have: 1, need: 1 }).set('staff', null));
    expect(lines.find((l) => l.item === 'staff')).toEqual({ item: 'staff', state: 'UNKNOWN', have: null, need: null });
    expect(complete).toBe(false);
  });

  it('an item nobody counted is left out, and the rest can still be complete; no items at all is not', () => {
    const counts = all({ have: 1, need: 1 });
    counts.delete('curricula');
    const { lines, complete } = setupChecklist(counts);
    expect([lines.some((l) => l.item === 'curricula'), lines.length, complete]).toEqual([false, SETUP_ITEMS.length - 1, true]);
    expect(setupChecklist(new Map()).complete).toBe(false);
  });
});
