/**
 * A lane's bars, each in its own row where their dates overlap: an office held by several people at once (a Programme
 * Coordinator for each programme), or an acting cover under the term it covers. Greedy, by start day: a bar takes the
 * first row whose last bar has ended before it starts. Days are whole and inclusive (a term ending on the 3rd and one
 * starting on the 4th share a row); `to: null` is open-ended.
 */
export function laneRows(bars: readonly { id: string; from: string; to: string | null }[]): { row: ReadonlyMap<string, number>; rows: number } {
  const order = [...bars].sort((a, b) => (a.from === b.from ? (a.to ?? '9999-12-31').localeCompare(b.to ?? '9999-12-31') : a.from.localeCompare(b.from)));
  // Each row's last day; null when a bar in it never ends.
  const ends: (string | null)[] = [];
  const row = new Map<string, number>();
  for (const b of order) {
    const free = ends.findIndex((end) => end !== null && end < b.from);
    const r = free === -1 ? ends.length : free;
    ends[r] = b.to;
    row.set(b.id, r);
  }
  return { row, rows: Math.max(1, ends.length) };
}
