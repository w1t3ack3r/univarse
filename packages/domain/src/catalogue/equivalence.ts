// Spec 0047 Q19, Q20: an equivalence says two sides stand for the same learning. Nothing is inferred: what counts comes
// from one approved decision at a time, never from two joined together.
import { catalogueProblem as problem, isSessionName, sessionProblem, type CatalogueProblem } from './programme.js';

export const EQUIVALENCE_LIMITS = Object.freeze({ maxCourses: 10, maxProgrammes: 200 });

export interface EquivalenceTerms {
  readonly passed: readonly string[];
  readonly countsAs: readonly string[];
  /** Only `passed` counts as `countsAs`. Otherwise each side counts as the other. */
  readonly oneWay: boolean;
  readonly appliesFrom: string;
  /** The first session it no longer applies in, once it's been ended. */
  readonly endsFrom: string | null;
  /** Empty: every programme. */
  readonly programmeIds: readonly string[];
}

/** Q19: one to one, one to several, or several to one; never several to several, and no course on both sides or twice. */
export function equivalenceProblem(t: Pick<EquivalenceTerms, 'passed' | 'countsAs' | 'appliesFrom'>): CatalogueProblem | null {
  if (t.passed.length === 0 || t.countsAs.length === 0) return problem('catalogue.equivalence.side_empty', 'Choose at least one course for each side.');
  if (t.passed.length > 1 && t.countsAs.length > 1) {
    return problem('catalogue.equivalence.several_to_several', 'One side must be a single course. Propose a separate equivalence for each pair.');
  }
  const all = [...t.passed, ...t.countsAs];
  if (new Set(all).size !== all.length) return problem('catalogue.equivalence.course_repeated', 'A course is listed twice. Each can be on one side only.');
  return sessionProblem(t.appliesFrom);
}

/** Q20: from the session it applies from, when it should never have applied, or a later one. */
export function endSessionProblem(appliesFrom: string, endsFrom: string): CatalogueProblem | null {
  const invalid = sessionProblem(endsFrom);
  if (invalid) return invalid;
  return endsFrom >= appliesFrom ? null : problem('catalogue.equivalence.end_before_start', `It applies from ${appliesFrom}, so it can’t end before then.`);
}

/** Each way an equivalence counts, as the courses that must all be passed and those they count as. */
const ways = (t: Pick<EquivalenceTerms, 'passed' | 'countsAs' | 'oneWay'>) => [
  { needs: t.passed, gives: t.countsAs },
  ...(t.oneWay ? [] : [{ needs: t.countsAs, gives: t.passed }]),
];

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Whether two equivalences say the same thing about the same people: the same courses the same way, in a session and a
 * programme both cover. One way, then the other way, aren't the same thing.
 */
export function sameEquivalence(a: EquivalenceTerms, b: EquivalenceTerms): boolean {
  const meet = (x: EquivalenceTerms, y: EquivalenceTerms) => x.endsFrom === null || y.appliesFrom < x.endsFrom;
  const everApplies = (x: EquivalenceTerms) => x.endsFrom === null || x.appliesFrom < x.endsFrom;
  const programmes = a.programmeIds.length === 0 || b.programmeIds.length === 0 || a.programmeIds.some((p) => b.programmeIds.includes(p));
  return everApplies(a) && everApplies(b) && meet(a, b) && meet(b, a) && programmes && ways(a).some((x) => ways(b).some((y) => sameSet(x.needs, y.needs) && sameSet(x.gives, y.gives)));
}

export interface PassedRecord {
  /** The courses passed themselves. One that only counts by an equivalence isn't passed, so it never leads to another. */
  readonly passed: ReadonlySet<string>;
  /** The session the question is asked for, not the one a course was passed in: an old pass counts once this applies. */
  readonly session: string;
  readonly programmeId: string;
}

/**
 * Q19: the approved equivalence by which `courseId` counts as passed, or null. Every course on the other side must have
 * been passed, the session and the programme must be covered, and a one-way decision counts one way.
 */
export function countsByEquivalence<T extends EquivalenceTerms>(courseId: string, record: PassedRecord, approved: readonly T[]): T | null {
  if (!isSessionName(record.session)) throw new Error(`not a session: ${record.session}`);
  return (
    approved.find(
      (e) =>
        e.appliesFrom <= record.session &&
        (e.endsFrom === null || record.session < e.endsFrom) &&
        (e.programmeIds.length === 0 || e.programmeIds.includes(record.programmeId)) &&
        ways(e).some((w) => w.gives.includes(courseId) && w.needs.length > 0 && w.needs.every((c) => record.passed.has(c))),
    ) ?? null
  );
}
