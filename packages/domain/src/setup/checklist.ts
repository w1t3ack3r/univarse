// Spec 0050 Q22, C11, C12: the setup checklist: what an institution still has to set up. Computed from counts its
// modules give, never ticked, and it blocks nothing.

/** In the order to do them. */
export const SETUP_ITEMS = ['structure', 'staff', 'heads', 'programmes', 'curricula', 'session', 'windows', 'colour', 'logo', 'letterhead', 'reply_to'] as const;
export type SetupItem = (typeof SETUP_ITEMS)[number];

export interface SetupCount {
  readonly have: number;
  readonly need: number;
}
/** Null: the check couldn't run. */
export type SetupCounts = ReadonlyMap<SetupItem, SetupCount | null>;

export interface SetupLine {
  readonly item: SetupItem;
  readonly state: 'DONE' | 'TO_DO' | 'UNKNOWN';
  readonly have: number | null;
  readonly need: number | null;
}

/**
 * One line for each item counted; an item nobody counted (its product is off) is left out. An item that needs nothing yet
 * stays to do: "0 of 0 departments have a head" isn't an institution that has appointed its heads.
 */
export function setupChecklist(counts: SetupCounts): { readonly lines: SetupLine[]; readonly complete: boolean } {
  const lines = SETUP_ITEMS.filter((item) => counts.has(item)).map((item): SetupLine => {
    const c = counts.get(item);
    if (!c) return { item, state: 'UNKNOWN', have: null, need: null };
    return { item, state: c.need > 0 && c.have >= c.need ? 'DONE' : 'TO_DO', have: c.have, need: c.need };
  });
  return { lines, complete: lines.length > 0 && lines.every((l) => l.state === 'DONE') };
}
