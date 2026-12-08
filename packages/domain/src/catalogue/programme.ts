// Spec 0047 Q3 to Q13, Q21: a programme's rules, as pure functions. The API checks them before it writes; the database
// holds the ones that outlast a bug here (a code's lock, one open programme per award, name and mode, the history).
import type { QualificationFamily } from '../platform/profiles.js';
import type { UnitState, UnitTypeKind } from '../org/tree.js';

/** A refused change: a stable code (docs/06 §4) and the words for the person who tried. */
export interface CatalogueProblem {
  readonly code: string;
  readonly message: string;
}
export const catalogueProblem = (code: string, message: string): CatalogueProblem => ({ code, message });
const problem = catalogueProblem;

export const STUDY_MODES = Object.freeze(['FULL_TIME', 'PART_TIME', 'SANDWICH', 'DISTANCE'] as const);
export type StudyMode = (typeof STUDY_MODES)[number];
export const PROGRAMME_STATUSES = Object.freeze(['PLANNED', 'ACTIVE', 'PHASING_OUT', 'CLOSED'] as const);
export type ProgrammeStatus = (typeof PROGRAMME_STATUSES)[number];

/** Guards against a runaway catalogue. `[VERIFY]` until the pilot's real files test them. */
export const CATALOGUE_LIMITS = Object.freeze({ maxProgrammes: 2000, maxSemesters: 30, maxLevels: 12, maxOptions: 200, maxRoutes: 30, maxParticipants: 30, maxProgressions: 30 });

// ─── The code (Q6)

const PROGRAMME_CODE = /^[A-Z0-9]+(-[A-Z0-9]+)*$/;

/** A code as typed, trimmed and upper-cased; empty means "no code yet". */
export function normaliseProgrammeCode(raw: string | null | undefined): string | null {
  const code = (raw ?? '').trim().toUpperCase();
  return code === '' ? null : code;
}

/** Q6: 2 to 20 letters, digits and hyphens (a hyphen joins two parts, so it's never first, last or doubled). */
export const programmeCodeProblem = (code: string): CatalogueProblem | null =>
  code.length >= 2 && code.length <= 20 && PROGRAMME_CODE.test(code)
    ? null
    : problem('catalogue.programme.code_invalid', 'A programme code is 2 to 20 letters, digits and hyphens, such as BSC-CSC.');

/** Q6: the suggestion, from the qualification's short form and the owner's code: `B.Sc.` and `CSC` give `BSC-CSC`. */
export function suggestProgrammeCode(abbreviation: string, ownerCode: string | null): string | null {
  const award = abbreviation.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (award === '' || ownerCode === null) return null;
  const code = `${award}-${ownerCode}`;
  return programmeCodeProblem(code) === null ? code : null;
}

// ─── Durations and levels (Q8)

/** The years, or parts of a year, a number of semesters fills: one level label each. */
export const levelsNeeded = (semesters: number): number => Math.ceil(semesters / 2);

/** Q8 `[VERIFY]` (docs/04 §6): 1.5 times the normal duration, rounded up to a whole semester. */
export const suggestedMaximum = (normal: number): number => Math.ceil((normal * 3) / 2);

export interface Durations {
  readonly normal: number;
  readonly minimum: number;
  readonly maximum: number;
}

const whole = (n: number) => Number.isInteger(n) && n >= 1 && n <= CATALOGUE_LIMITS.maxSemesters;

/** Q8: whole semesters in order, and a label for each level the programme has. */
export function durationProblem(d: Durations, labels: number): CatalogueProblem | null {
  if (!whole(d.normal) || !whole(d.minimum) || !whole(d.maximum)) {
    return problem('catalogue.programme.duration_invalid', `Give each duration in whole semesters, from 1 to ${String(CATALOGUE_LIMITS.maxSemesters)}.`);
  }
  if (d.minimum > d.normal || d.normal > d.maximum) {
    return problem('catalogue.programme.duration_order', 'The minimum can’t be longer than the normal duration, nor the normal longer than the maximum.');
  }
  const needed = levelsNeeded(d.normal);
  if (needed > labels) {
    return problem(
      'catalogue.programme.too_few_levels',
      `That duration needs ${String(needed)} levels, and the qualification has ${String(labels)}. Add its levels in Academic settings first.`,
    );
  }
  return null;
}

// ─── Entry routes (Q4, Q9)

export interface EntryModeRef {
  readonly id: string;
  readonly name: string;
  readonly families: readonly string[];
  readonly status: 'ACTIVE' | 'ARCHIVED';
}
export interface EntryRoute {
  readonly entryModeId: string;
  /** 1 for the programme's first level. */
  readonly entryLevel: number;
  readonly durationSemesters: number;
}

/** Q9: what's left of the normal duration from the level entered: 200 Level of four years leaves three. */
export const suggestedRouteDuration = (normal: number, entryLevel: number): number => Math.max(1, normal - 2 * (entryLevel - 1));

/**
 * Q4, Q9: a programme's entry routes, all together. `kept` holds the modes the programme already uses: an archived mode
 * stays where it is and is added nowhere.
 */
export function entryRoutesProblem(i: {
  readonly routes: readonly EntryRoute[];
  readonly modes: ReadonlyMap<string, EntryModeRef>;
  readonly kept: ReadonlySet<string>;
  readonly family: QualificationFamily;
  readonly normal: number;
  readonly status: ProgrammeStatus;
}): CatalogueProblem | null {
  if (i.routes.length === 0 && i.status === 'ACTIVE') return problem('catalogue.programme.needs_route', 'An active programme keeps at least one entry route.');
  const levels = levelsNeeded(i.normal);
  const seen = new Set<string>();
  for (const r of i.routes) {
    const mode = i.modes.get(r.entryModeId);
    if (!mode) return problem('catalogue.programme.entry_mode_unknown', 'One of those entry modes doesn’t exist.');
    if (mode.status !== 'ACTIVE' && !i.kept.has(mode.id)) return problem('catalogue.programme.entry_mode_archived', `${mode.name} is archived. Choose another entry mode.`);
    if (!mode.families.includes(i.family)) return problem('catalogue.programme.entry_mode_family', `${mode.name} isn’t an entry mode for this qualification.`);
    if (!Number.isInteger(r.entryLevel) || r.entryLevel < 1 || r.entryLevel > levels) {
      return problem('catalogue.programme.entry_level_invalid', `${mode.name} enters at one of the programme’s ${String(levels)} level${levels === 1 ? '' : 's'}.`);
    }
    if (!whole(r.durationSemesters) || r.durationSemesters > i.normal) {
      return problem('catalogue.programme.route_duration_invalid', `${mode.name} takes from 1 semester to the programme’s normal duration.`);
    }
    const key = `${r.entryModeId}:${String(r.entryLevel)}`;
    if (seen.has(key)) return problem('catalogue.programme.route_repeated', `${mode.name} is listed twice at the same level.`);
    seen.add(key);
  }
  return null;
}

/** Q4: the two modes that must never stand in for each other, whoever edits them. */
export function entryModeFamiliesProblem(key: string, families: readonly string[]): CatalogueProblem | null {
  if (families.length === 0) return problem('catalogue.settings.families_required', 'Choose at least one kind of qualification the entry mode is for.');
  if (key === 'hnd_admission' && (families.length !== 1 || families[0] !== 'hnd')) {
    return problem('catalogue.settings.hnd_admission_fixed', 'HND Admission is for HND programmes only.');
  }
  if (key === 'direct_entry' && families.includes('hnd')) {
    return problem('catalogue.settings.direct_entry_hnd', 'Direct Entry never admits into an HND. Use HND Admission.');
  }
  return null;
}

// ─── Owners and participants (Q7)

export interface AcademicUnitRef {
  readonly id: string;
  readonly state: UnitState;
  /** Null for the root, which has no type. */
  readonly kind: UnitTypeKind | null;
}

const academic = (u: AcademicUnitRef) => u.kind === 'ACADEMIC' || u.kind === 'RESEARCH';

/** Q7: an active academic or research unit. The root and an administrative unit own no programme. */
export function ownerProblem(u: AcademicUnitRef): CatalogueProblem | null {
  if (!academic(u)) return problem('catalogue.programme.owner_kind', 'A programme belongs to an academic or research unit, usually a department.');
  if (u.state !== 'ACTIVE') return problem('catalogue.programme.owner_inactive', 'That unit isn’t active.');
  return null;
}

/** Q7: `kept` holds the units that already take part: one made inactive since stays, and takes part in nothing new. */
export function participantsProblem(ownerId: string, units: readonly AcademicUnitRef[], kept: ReadonlySet<string>): CatalogueProblem | null {
  for (const u of units) {
    if (u.id === ownerId) return problem('catalogue.programme.participant_is_owner', 'The unit that owns the programme isn’t also a participant.');
    if (!academic(u)) return problem('catalogue.programme.participant_kind', 'Only academic and research units take part in a programme.');
    if (u.state !== 'ACTIVE' && !kept.has(u.id)) return problem('catalogue.programme.participant_inactive', 'One of those units isn’t active.');
  }
  return null;
}

// ─── Statuses (Q10)

const MOVES: Readonly<Record<ProgrammeStatus, readonly ProgrammeStatus[]>> = Object.freeze({
  PLANNED: ['ACTIVE', 'CLOSED'],
  ACTIVE: ['PHASING_OUT'],
  PHASING_OUT: ['ACTIVE', 'CLOSED'],
  CLOSED: ['PLANNED'],
});
/** Q10: the statuses a programme may move to. */
export const programmeMoves = (from: ProgrammeStatus): readonly ProgrammeStatus[] => MOVES[from];

export interface ActivationFacts {
  readonly code: string | null;
  readonly qualificationOffered: boolean;
  readonly owner: AcademicUnitRef;
  readonly routes: number;
}

/** Q10: what an active programme needs. All of it, so the person fixes it in one go. */
export function activationProblem(f: ActivationFacts): CatalogueProblem | null {
  const missing = [
    ...(f.code === null ? ['a code'] : []),
    ...(f.qualificationOffered ? [] : ['a qualification the institution offers']),
    ...(ownerProblem(f.owner) === null ? [] : ['an active academic or research unit as its owner']),
    ...(f.routes > 0 ? [] : ['an entry route']),
  ];
  return missing.length === 0 ? null : problem('catalogue.programme.not_ready', `To become active, the programme needs ${listOf(missing)}.`);
}

const listOf = (items: readonly string[]): string => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`);

export function statusMoveProblem(from: ProgrammeStatus, to: ProgrammeStatus, facts: ActivationFacts): CatalogueProblem | null {
  if (from === to) return problem('catalogue.programme.same_status', 'The programme already has that status.');
  if (!MOVES[from].includes(to)) return problem('catalogue.programme.status_move', STATUS_MOVE_WORDS[from]);
  return to === 'ACTIVE' ? activationProblem(facts) : null;
}

const STATUS_MOVE_WORDS: Readonly<Record<ProgrammeStatus, string>> = Object.freeze({
  PLANNED: 'A planned programme becomes active, or is closed.',
  ACTIVE: 'An active programme is phased out before it’s closed.',
  PHASING_OUT: 'A programme being phased out becomes active again, or is closed.',
  CLOSED: 'A closed programme is planned again before anything else.',
});

// ─── Options and NCE combinations (Q12)

export interface OptionInput {
  readonly name: string | null;
  readonly firstSubjectId: string | null;
  readonly secondSubjectId: string | null;
  readonly doubleMajor: boolean;
}

/** Q12: the NCE family takes subject combinations; every other family takes plain options. */
export const takesCombinations = (family: QualificationFamily): boolean => family === 'nce';

export function optionProblem(family: QualificationFamily, o: OptionInput): CatalogueProblem | null {
  const combination = o.firstSubjectId !== null || o.secondSubjectId !== null || o.doubleMajor;
  if (!takesCombinations(family)) {
    if (combination) return problem('catalogue.programme.option_not_combination', 'Only an NCE programme has subject combinations. Give this one an option’s name.');
    return o.name === null ? problem('catalogue.programme.option_name_required', 'Give the option a name.') : null;
  }
  if (o.name !== null || o.firstSubjectId === null) {
    return problem('catalogue.programme.combination_required', 'An NCE programme’s options are subject combinations: choose the subjects.');
  }
  if (o.doubleMajor === (o.secondSubjectId !== null)) {
    return problem('catalogue.programme.combination_shape', 'A combination has a first and a second subject, or one subject as a double major.');
  }
  return o.firstSubjectId === o.secondSubjectId
    ? problem('catalogue.programme.combination_same', 'The two subjects are the same. Make it a double major instead.')
    : null;
}

/** What names a combination or an option: two with the same identity in one programme are the same one. */
export const optionIdentity = (o: OptionInput): string =>
  o.firstSubjectId === null ? `n:${(o.name ?? '').toLowerCase()}` : `s:${o.firstSubjectId}:${o.doubleMajor ? 'double' : (o.secondSubjectId ?? '')}`;

/** Q12: "Mathematics/Physics", "Mathematics (Double Major)"; the order counts. */
export const combinationLabel = (first: string, second: string | null): string => (second === null ? `${first} (Double Major)` : `${first}/${second}`);

// ─── ND → HND (Q13)

export function progressionProblem(from: { readonly id: string; readonly family: string }, to: { readonly id: string; readonly family: string }): CatalogueProblem | null {
  return from.family === 'nd' && to.family === 'hnd'
    ? null
    : problem('catalogue.programme.progression_family', 'Only a National Diploma programme leads to a Higher National Diploma programme.');
}

// ─── Sessions until S6 (Q21)

const SESSION = /^(\d{4})\/(\d{4})$/;

/** Q21: `2025/2026`, two consecutive years. */
export function isSessionName(s: string): boolean {
  const m = SESSION.exec(s);
  return m !== null && Number(m[2]) === Number(m[1]) + 1 && Number(m[1]) >= 1900;
}
export const sessionProblem = (s: string): CatalogueProblem | null =>
  isSessionName(s) ? null : problem('catalogue.session_invalid', 'Write a session as two years in a row, such as 2025/2026.');
