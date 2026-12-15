// Spec 0048 Q7: what changed from the version a draft was copied from. Reviewers mostly need the difference.
import { periodKey, type Entry, type Group, type Requirement } from './curriculum.js';
import type { Contents } from './checks.js';
import type { Rule } from './rules.js';

export interface EntryMove {
  readonly courseId: string;
  readonly before: Entry;
  readonly after: Entry;
}

export interface ContentChanges {
  readonly added: readonly Entry[];
  readonly removed: readonly Entry[];
  /** The same course at another level or period, or another kind, group or option limit. */
  readonly moved: readonly EntryMove[];
  readonly groupsAdded: readonly Group[];
  readonly groupsRemoved: readonly Group[];
  readonly groupsChanged: readonly { readonly before: Group; readonly after: Group }[];
  /** The courses whose prerequisite or corequisite rule was added, removed or changed. */
  readonly rulesChanged: readonly { readonly courseId: string; readonly kind: Rule['kind']; readonly before: Rule | null; readonly after: Rule | null }[];
  readonly requirementsChanged: boolean;
  /** Nothing at all changed. */
  readonly none: boolean;
}

const sorted = (ids: readonly string[]) => [...ids].sort().join(',');
const groupShape = (g: Group) => [g.name, g.level, periodKey(g.period), g.minCourses, g.maxCourses, g.minUnits, g.maxUnits, sorted(g.optionIds)].join('|');
/** JSON with keys in order, so two equal conditions read the same. */
const canonical = (x: unknown): string =>
  Array.isArray(x)
    ? `[${x.map(canonical).join(',')}]`
    : x !== null && typeof x === 'object'
      ? `{${Object.keys(x)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical((x as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : JSON.stringify(x);
const requirementShape = (r: Requirement) => canonical(r);

/** A group by its name and place: a copy gives groups new keys, but "Elective Group A" at 200 Level, first semester, is the same group. */
const place = (g: Group) => `${g.name.trim().toLowerCase()}|${String(g.level)}|${periodKey(g.period)}`;

export function contentChanges(before: Contents, after: Contents): ContentChanges {
  const groupOf = (c: Contents) => new Map(c.groups.map((g) => [g.key, place(g)]));
  const [gBefore, gAfter] = [groupOf(before), groupOf(after)];
  const entryShape = (e: Entry, groups: Map<string, string>) => [e.level, periodKey(e.period), e.kind, e.group === null ? '' : (groups.get(e.group) ?? e.group), sorted(e.optionIds)].join('|');
  const was = new Map(before.entries.map((e) => [e.courseId, e]));
  const now = new Map(after.entries.map((e) => [e.courseId, e]));
  const added = after.entries.filter((e) => !was.has(e.courseId));
  const removed = before.entries.filter((e) => !now.has(e.courseId));
  const moved: EntryMove[] = [];
  for (const a of after.entries) {
    const b = was.get(a.courseId);
    if (b && entryShape(b, gBefore) !== entryShape(a, gAfter)) moved.push({ courseId: a.courseId, before: b, after: a });
  }

  const gWas = new Map(before.groups.map((g) => [place(g), g]));
  const gNow = new Map(after.groups.map((g) => [place(g), g]));
  const groupsAdded = after.groups.filter((g) => !gWas.has(place(g)));
  const groupsRemoved = before.groups.filter((g) => !gNow.has(place(g)));
  const groupsChanged = after.groups.flatMap((g) => {
    const b = gWas.get(place(g));
    return b && groupShape(b) !== groupShape(g) ? [{ before: b, after: g }] : [];
  });

  const ruleKey = (r: Rule) => `${r.kind}|${r.courseId}`;
  const rWas = new Map(before.rules.map((r) => [ruleKey(r), r]));
  const rNow = new Map(after.rules.map((r) => [ruleKey(r), r]));
  const rulesChanged = [...new Set([...rWas.keys(), ...rNow.keys()])].sort().flatMap((k) => {
    const b = rWas.get(k) ?? null;
    const a = rNow.get(k) ?? null;
    const r = a ?? b;
    if (r === null || (b && a && canonical(b.condition) === canonical(a.condition))) return [];
    return [{ courseId: r.courseId, kind: r.kind, before: b, after: a }];
  });

  const requirementsChanged = sorted(before.requirements.map(requirementShape)) !== sorted(after.requirements.map(requirementShape));
  const none = added.length + removed.length + moved.length + groupsAdded.length + groupsRemoved.length + groupsChanged.length + rulesChanged.length === 0 && !requirementsChanged;
  return { added, removed, moved, groupsAdded, groupsRemoved, groupsChanged, rulesChanged, requirementsChanged, none };
}
