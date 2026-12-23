import { describe, expect, it } from 'vitest';
import { laneRows } from './lane-rows';

const bar = (id: string, from: string, to: string | null) => ({ id, from, to });
const rowsOf = (bars: Parameters<typeof laneRows>[0]) => {
  const r = laneRows(bars);
  return { rows: r.rows, row: Object.fromEntries(bars.map((b) => [b.id, r.row.get(b.id)])) };
};

describe('a lane’s rows', () => {
  it('one term, or terms one after another, share the first row', () => {
    expect(rowsOf([bar('a', '2026-01-01', '2026-03-03'), bar('b', '2026-03-04', null)])).toEqual({ rows: 1, row: { a: 0, b: 0 } });
    expect(rowsOf([])).toEqual({ rows: 1, row: {} });
  });

  it('terms that overlap each get a row of their own, the earliest first', () => {
    // Three coordinators at once, open-ended: three rows (they once drew on top of each other).
    expect(rowsOf([bar('c', '2026-12-17', null), bar('a', '2026-12-09', null), bar('b', '2026-12-13', null)])).toEqual({ rows: 3, row: { a: 0, b: 1, c: 2 } });
  });

  it('a row is used again once its bar has ended, and the same day is an overlap', () => {
    expect(rowsOf([bar('a', '2026-01-01', '2026-02-01'), bar('b', '2026-01-15', null), bar('c', '2026-02-02', null), bar('d', '2026-02-01', '2026-02-10')])).toEqual({
      rows: 3,
      row: { a: 0, b: 1, d: 2, c: 0 },
    });
  });

  it('an acting cover under the term it covers takes the second row', () => {
    expect(rowsOf([bar('term', '2026-01-01', null), bar('cover', '2026-03-01', '2026-03-31')])).toEqual({ rows: 2, row: { term: 0, cover: 1 } });
  });
});
