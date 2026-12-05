/** A unit and every unit under it, from the tree's parent links (Offices' unit filter, spec 0044 C13). */
export function underOf(rootId: string, units: readonly { id: string; parentId: string | null }[]): Set<string> {
  const children = new Map<string, string[]>();
  for (const u of units) if (u.parentId) children.set(u.parentId, [...(children.get(u.parentId) ?? []), u.id]);
  const out = new Set<string>([rootId]);
  const todo = [rootId];
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    for (const c of children.get(id) ?? []) {
      if (!out.has(c)) {
        out.add(c);
        todo.push(c);
      }
    }
  }
  return out;
}
