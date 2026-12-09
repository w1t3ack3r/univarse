// Spec 0047 Q28: the programme importer's plan, as a pure function. Given the file's rows, the person's mapping and the
// institution as it is, it decides each row's outcome and the programmes to create. It never changes a programme already
// there: what differs is a warning. The rules are the catalogue's own (catalogue/programme.ts), so a row passes here only if
// the programme page would take it.
import {
  activationProblem,
  CATALOGUE_LIMITS,
  durationProblem,
  entryRoutesProblem,
  levelsNeeded,
  normaliseProgrammeCode,
  ownerProblem,
  programmeCodeProblem,
  sessionProblem,
  suggestedMaximum,
  suggestedRouteDuration,
  type Durations,
  type EntryModeRef,
  type EntryRoute,
  type ProgrammeStatus,
  type StudyMode,
} from '../catalogue/programme.js';
import type { QualificationFamily } from '../platform/profiles.js';
import { collapseSpaces, type SourceRow } from './cells.js';
import {
  countOutcomes,
  groupRows,
  isHeading,
  readEntry,
  readOwner,
  sameText,
  type CatalogueCounts,
  type CatalogueRowOutcome,
  type CatalogueUnit,
  type CatalogueUnits,
} from './catalogue-plan.js';
import { abbreviationOf, compactKey, onlyOne, readCell, splitCell, unitIndex, Values, valuesHeld, wordKey, entryByWord, type EntryRef, type FieldMapping, type PlanNote, type ValueRow } from './plan-support.js';

export interface ProgrammeLayout {
  readonly kind: 'programmes';
  readonly name: FieldMapping;
  readonly qualification: FieldMapping;
  readonly unit: FieldMapping;
  readonly unitOtherwise?: FieldMapping;
  readonly code?: FieldMapping;
  readonly studyMode?: FieldMapping;
  /** The study mode of a row that gives none. Full-time when the person doesn't say. */
  readonly defaultStudyMode?: StudyMode;
  readonly duration: FieldMapping;
  readonly minDuration?: FieldMapping;
  readonly maxDuration?: FieldMapping;
  readonly entryMode?: FieldMapping;
  readonly directEntryDuration?: FieldMapping;
  readonly graduationUnits?: FieldMapping;
  readonly firstSession?: FieldMapping;
  readonly status?: FieldMapping;
  readonly description?: FieldMapping;
}
export type ProgrammeField = keyof Omit<ProgrammeLayout, 'kind' | 'defaultStudyMode'>;

export const PROGRAMME_FIELD_LABELS: Readonly<Record<ProgrammeField, string>> = Object.freeze({
  name: 'Programme',
  qualification: 'Qualification',
  code: 'Code',
  unit: 'Department',
  unitOtherwise: 'Faculty, when there’s no department',
  studyMode: 'Study mode',
  duration: 'Duration',
  minDuration: 'Minimum duration',
  maxDuration: 'Maximum duration',
  entryMode: 'Entry modes',
  directEntryDuration: 'Direct Entry duration',
  graduationUnits: 'Units to graduate',
  firstSession: 'First session',
  status: 'Status',
  description: 'Description',
});

const fixed = <K extends string>(id: K, key: string, name: string) => Object.freeze({ id, key, name, status: 'ACTIVE' as const });
export const STUDY_MODE_ENTRIES: readonly (EntryRef & { readonly id: StudyMode })[] = Object.freeze([
  fixed('FULL_TIME', 'full_time', 'Full-time'),
  fixed('PART_TIME', 'part_time', 'Part-time'),
  fixed('SANDWICH', 'sandwich', 'Sandwich'),
  fixed('DISTANCE', 'distance', 'Distance learning'),
]);
export const PROGRAMME_STATUS_ENTRIES: readonly (EntryRef & { readonly id: ProgrammeStatus })[] = Object.freeze([
  fixed('PLANNED', 'planned', 'Planned'),
  fixed('ACTIVE', 'active', 'Active'),
  fixed('PHASING_OUT', 'phasing_out', 'Phasing out'),
  fixed('CLOSED', 'closed', 'Closed'),
]);

export interface PlanQualification {
  readonly id: string;
  readonly key: string;
  readonly abbreviation: string;
  readonly name: string;
  readonly family: QualificationFamily;
  readonly offered: boolean;
  /** Its level labels, in order. */
  readonly levels: readonly string[];
}
export interface PlanEntryMode extends EntryModeRef {
  readonly key: string;
}
export interface KnownProgramme {
  readonly id: string;
  readonly code: string | null;
  readonly name: string;
  readonly qualificationId: string;
  readonly studyMode: StudyMode;
  readonly ownerId: string;
  readonly normalSemesters: number;
  readonly graduationUnits: number | null;
  readonly status: ProgrammeStatus;
}
export interface ProgrammeSnapshot extends CatalogueUnits {
  readonly qualifications: readonly PlanQualification[];
  readonly entryModes: readonly PlanEntryMode[];
  readonly programmes: readonly KnownProgramme[];
  /** Every code ever used, and whose it is (Q6: never another's). */
  readonly codes: ReadonlyMap<string, string>;
}

export interface ProgrammePreview {
  readonly code: string | null;
  readonly name: string;
  readonly qualification: string | null;
  readonly studyMode: StudyMode | null;
  readonly owner: { readonly id: string; readonly name: string } | null;
  readonly normalSemesters: number | null;
  readonly minSemesters: number | null;
  readonly maxSemesters: number | null;
  readonly routes: readonly { readonly mode: string; readonly level: string; readonly durationSemesters: number }[];
  readonly graduationUnits: number | null;
  readonly firstSession: string | null;
  readonly status: ProgrammeStatus | null;
}
export interface ProgrammeRowPlan {
  readonly n: number;
  readonly outcome: CatalogueRowOutcome;
  readonly errors: readonly PlanNote[];
  readonly warnings: readonly PlanNote[];
  readonly preview: ProgrammePreview | null;
}
export interface PlannedProgramme {
  readonly key: string;
  readonly rows: readonly number[];
  readonly code: string | null;
  readonly name: string;
  readonly qualificationId: string;
  readonly studyMode: StudyMode;
  readonly ownerId: string;
  readonly durations: Durations;
  readonly routes: readonly EntryRoute[];
  readonly graduationUnits: number | null;
  readonly firstSession: string | null;
  readonly status: ProgrammeStatus;
  readonly description: string | null;
}
export interface ProgrammePlan {
  readonly rows: readonly ProgrammeRowPlan[];
  readonly creates: readonly PlannedProgramme[];
  readonly counts: CatalogueCounts;
  readonly values: readonly ValueRow<ProgrammeField>[];
  readonly held: { readonly values: number };
}

const MAX_NAME = 160;
const MAX_DESCRIPTION = 2000;

// ─── Reading what offices write

/**
 * A duration in semesters: `4`, `4 years`, `1½ years`, `18 months`, `3 semesters`. A bare number means years. Null when it
 * isn't one, or isn't a whole number of semesters.
 */
export function readDuration(v: string): number | null {
  const m = /^(\d{1,3}) ?(\.0|\.5|½|1\/2)? ?(years?|yrs?|months?|mths?|semesters?|sems?)?\.?$/i.exec(collapseSpaces(v));
  if (!m?.[1]) return null;
  // `11/2` would read as 1½: the half is written apart from the number, or as a decimal.
  if (m[2] === '1/2' && !/^\d{1,3} /.test(collapseSpaces(v))) return null;
  const n = Number(m[1]);
  const half = m[2] !== undefined && m[2] !== '.0';
  const unit = (m[3] ?? 'year')[0]?.toLowerCase();
  const semesters = unit === 'y' ? n * 2 + (half ? 1 : 0) : half ? null : unit === 'm' ? (n % 6 === 0 ? n / 6 : null) : n;
  return semesters !== null && semesters > 0 ? semesters : null;
}

/** How many of a name's leading words are one of these awards, the longest that fits; 0 when none is. */
function awardWords(words: readonly string[], awards: ReadonlySet<string>): number {
  for (let k = Math.min(words.length - 1, 8); k > 0; k--) if (awards.has(compactKey(words.slice(0, k).join(' ')))) return k;
  return 0;
}
const wordsOf = (name: string) => collapseSpaces(name.replace(/\(/g, ' (')).split(' ');

/** Q28: `B.Sc. (Software Engineering)` is Software Engineering, only when the award in front is the row's own. */
export function dropAward(name: string, awards: readonly string[]): string {
  const words = wordsOf(name);
  const k = awardWords(words, new Set(awards.map(compactKey).filter(Boolean)));
  if (k === 0) return name;
  const rest = words.slice(k).join(' ').replace(/^in /i, '');
  return /^\(([^()]+)\)$/.exec(rest)?.[1]?.trim() ?? rest;
}

/** The level a mode enters at when the file doesn't say `[VERIFY]`: the second for Direct Entry and a transfer. */
const usualLevel = (mode: PlanEntryMode): number => (mode.key === 'direct_entry' || mode.key === 'transfer' ? 2 : 1);

// ─── The plan

interface Parsed {
  readonly n: number;
  readonly errors: PlanNote[];
  readonly warnings: PlanNote[];
  readonly code: string | null;
  readonly name: string;
  readonly qualification: PlanQualification | null;
  readonly studyMode: StudyMode | null;
  readonly owner: CatalogueUnit | null;
  readonly durations: Durations | null;
  readonly routes: readonly (EntryRoute & { readonly mode: string; readonly level: string })[];
  readonly graduationUnits: number | null;
  readonly firstSession: string | null;
  /** Null when the file gives none: planned. */
  readonly status: ProgrammeStatus | null;
  readonly description: string | null;
}

const identity = (p: { readonly qualificationId: string; readonly name: string; readonly studyMode: StudyMode }) => `${p.qualificationId}|${p.studyMode}|${wordKey(p.name)}`;

export function planProgrammeImport(rows: readonly SourceRow[], layout: ProgrammeLayout, snap: ProgrammeSnapshot): ProgrammePlan {
  const index = unitIndex(snap.units, snap.unitCodes);
  const values = new Values<ProgrammeField>();
  const qualifications = snap.qualifications.map((q) => ({ ...q, status: 'ACTIVE' as const }));
  const modes = new Map(snap.entryModes.map((m) => [m.id, m]));
  const out = new Map<number, ProgrammeRowPlan>();
  const parsed: Parsed[] = [];
  const { kind: _kind, defaultStudyMode, ...fields } = layout;

  for (const row of rows) {
    const named = readCell(row, layout.name);
    if (named.value === null || isHeading(row, layout.name, Object.values(fields))) {
      out.set(row.n, { n: row.n, outcome: 'skipped', errors: [], warnings: [{ code: 'import.programme.no_name' }], preview: null });
      continue;
    }
    const errors: PlanNote[] = [];
    const warnings: PlanNote[] = [];
    const at = { row, errors };
    const text = (f: FieldMapping | undefined) => readCell(row, f).value;

    // The qualification: its short form, its name, or the same letters written another way (`BSc` is B.Sc.).
    const award = readCell(row, layout.qualification);
    const sameLetters = (v: string) => onlyOne(qualifications.filter((q) => compactKey(q.abbreviation) === compactKey(v) || compactKey(q.name) === compactKey(v)));
    const qualification = readEntry(errors, values, 'qualification', PROGRAMME_FIELD_LABELS.qualification, award, qualifications, { titles: (q) => [q.abbreviation], suggest: sameLetters });
    if (award.value === null) errors.push({ code: 'import.programme.no_qualification' });
    const likely = qualification ?? (award.value === null ? null : sameLetters(award.value));
    const name = likely ? dropAward(named.value, [likely.abbreviation, likely.name, award.raw ?? '']) : named.value;
    if (name.length > MAX_NAME) errors.push({ code: 'import.programme.name_long' });
    const others = qualifications.filter((q) => q.id !== likely?.id && awardWords(wordsOf(name), new Set([compactKey(q.abbreviation)])) > 0);
    if (likely && others[0]) warnings.push({ code: 'import.programme.award_differs', detail: others[0].abbreviation });

    const code = normaliseProgrammeCode(text(layout.code));
    if (code !== null && programmeCodeProblem(code)) errors.push({ code: 'catalogue.programme.code_invalid' });
    const owner = readOwner(at, layout, index, values);
    if (owner) {
      const p = ownerProblem(owner);
      if (p) errors.push({ code: p.code });
      else if (!snap.mayManage(owner.id)) errors.push({ code: 'import.catalogue.out_of_scope' });
    }
    const modeCell = readCell(row, layout.studyMode);
    const given = readEntry(errors, values, 'studyMode', PROGRAMME_FIELD_LABELS.studyMode, modeCell, STUDY_MODE_ENTRIES);
    const studyMode = given?.id ?? (modeCell.value === null ? (defaultStudyMode ?? 'FULL_TIME') : null);
    const status = readEntry(errors, values, 'status', PROGRAMME_FIELD_LABELS.status, readCell(row, layout.status), PROGRAMME_STATUS_ENTRIES)?.id ?? null;

    // Q8: the durations, the minimum and the maximum as the programme page would suggest them.
    const semesters = (f: 'duration' | 'minDuration' | 'maxDuration' | 'directEntryDuration'): number | null => {
      const v = text(layout[f]);
      const n = v === null ? null : readDuration(v);
      if (v !== null && n === null) errors.push({ code: 'import.programme.duration_unread', detail: PROGRAMME_FIELD_LABELS[f] });
      return n;
    };
    const normal = semesters('duration');
    const minimum = semesters('minDuration');
    const maximum = semesters('maxDuration');
    const directEntry = semesters('directEntryDuration');
    if (text(layout.duration) === null) errors.push({ code: 'import.programme.no_duration' });
    let durations: Durations | null = null;
    if (normal !== null) {
      durations = { normal, minimum: minimum ?? normal, maximum: maximum ?? Math.min(suggestedMaximum(normal), CATALOGUE_LIMITS.maxSemesters) };
      const p = durationProblem(durations, qualification?.levels.length ?? CATALOGUE_LIMITS.maxLevels);
      if (p) {
        errors.push({ code: p.code, ...(p.code === 'catalogue.programme.too_few_levels' ? { detail: p.message } : {}) });
        durations = null;
      }
    }

    // Q9: each entry mode, where it enters and how long is left from there.
    const listed = splitCell(readCell(row, layout.entryMode), layout.entryMode, /[,;/]/, (v) => entryByWord(snap.entryModes, v) !== null);
    const chosen = new Map<string, PlanEntryMode>();
    for (const c of listed) {
      const m = readEntry(errors, values, 'entryMode', PROGRAMME_FIELD_LABELS.entryMode, c, snap.entryModes, {
        suggest: (v) => onlyOne(snap.entryModes.filter((x) => x.status === 'ACTIVE' && (compactKey(x.name) === compactKey(v) || abbreviationOf(v, x.name)))),
      });
      if (m) chosen.set(m.id, m);
    }
    const routes: Parsed['routes'][number][] = [];
    if (durations && qualification) {
      const levels = levelsNeeded(durations.normal);
      for (const m of chosen.values()) {
        const stated = m.key === 'direct_entry' ? directEntry : null;
        // Three years left of four enters at the second level, whatever the labels are.
        const entryLevel = stated === null ? Math.min(usualLevel(m), levels) : Math.max(1, Math.floor((durations.normal - stated) / 2) + 1);
        const level = qualification.levels[entryLevel - 1] ?? '';
        if (stated === null && entryLevel > 1) warnings.push({ code: 'import.programme.entry_level_assumed', detail: `${m.name}: ${level}` });
        routes.push({ entryModeId: m.id, entryLevel, durationSemesters: stated ?? suggestedRouteDuration(durations.normal, entryLevel), mode: m.name, level });
      }
      const p = entryRoutesProblem({ routes, modes, kept: new Set(chosen.keys()), family: qualification.family, normal: durations.normal, status: 'PLANNED' });
      if (p) errors.push({ code: p.code, detail: p.message });
    }

    const unitsCell = text(layout.graduationUnits);
    const graduationUnits = unitsCell !== null && /^\d{1,3}$/.test(unitsCell) && Number(unitsCell) > 0 ? Number(unitsCell) : null;
    if (unitsCell !== null && graduationUnits === null) errors.push({ code: 'import.programme.units_invalid' });
    const firstSession = text(layout.firstSession);
    if (firstSession !== null && sessionProblem(firstSession)) errors.push({ code: 'catalogue.session_invalid' });
    const description = text(layout.description);
    if ((description ?? '').length > MAX_DESCRIPTION) errors.push({ code: 'import.catalogue.description_long' });

    // Q10: an imported programme may start in any status; an active one needs what any active one needs.
    if (status === 'ACTIVE' && errors.length === 0 && owner && qualification) {
      const p = activationProblem({ code, qualificationOffered: qualification.offered, owner, routes: routes.length });
      if (p) errors.push({ code: p.code, detail: p.message });
    }
    parsed.push({ n: row.n, errors, warnings, code, name, qualification, studyMode, owner, durations, routes, graduationUnits, firstSession, status, description });
  }

  // Q28: one already there is matched by its code, and otherwise by its qualification, name and study mode.
  const byId = new Map(snap.programmes.map((p) => [p.id, p]));
  const byIdentity = new Map<string, KnownProgramme>();
  // One still open before a closed one of the same name: two can share it only when all but one are closed.
  for (const p of [...snap.programmes].sort((a, b) => Number(a.status !== 'CLOSED') - Number(b.status !== 'CLOSED'))) byIdentity.set(identity(p), p);
  const identityOf = (p: Parsed) => (p.qualification && p.studyMode ? identity({ qualificationId: p.qualification.id, name: p.name, studyMode: p.studyMode }) : null);

  const row = (p: Parsed, outcome: CatalogueRowOutcome, errors: readonly PlanNote[] = p.errors, warnings: readonly PlanNote[] = p.warnings) => out.set(p.n, { n: p.n, outcome, errors, warnings, preview: previewOf(p) });
  const fresh: Parsed[] = [];
  for (const p of parsed) {
    const holder = p.code === null ? undefined : byId.get(snap.codes.get(p.code) ?? '');
    const id = identityOf(p);
    const known = holder ?? (id === null ? undefined : byIdentity.get(id));
    if (holder && holder.code !== p.code) row(p, 'error', [...p.errors, { code: 'import.programme.code_used' }]);
    else if (known) {
      const differs = differences(p, known);
      row(p, 'exists', [], [differs.length > 0 ? { code: 'import.programme.exists_differs', detail: differs.join(', ') } : { code: 'import.programme.exists' }]);
    } else fresh.push(p);
  }

  const creates: PlannedProgramme[] = [];
  let room = CATALOGUE_LIMITS.maxProgrammes - snap.programmes.length;
  for (const group of groupRows(fresh, (p) => [...(p.code === null ? [] : [`code:${p.code}`]), ...(identityOf(p) === null ? [] : [`id:${identityOf(p) ?? ''}`]), `n:${String(p.n)}`])) {
    const [first, ...again] = group;
    if (!first) continue;
    if (again.some((p) => facts(p) !== facts(first))) {
      for (const p of group) row(p, 'error', [...p.errors, { code: 'import.catalogue.listed_differs' }]);
      continue;
    }
    const { qualification, studyMode, owner, durations } = first;
    if (first.errors.length > 0 || !qualification || !studyMode || !owner || !durations) {
      for (const p of group) row(p, 'error');
      continue;
    }
    if (room-- <= 0) {
      for (const p of group) row(p, 'error', [{ code: 'catalogue.programme.limit_reached' }]);
      continue;
    }
    group.forEach((p, i) => row(p, 'create', [], i === 0 ? p.warnings : [...p.warnings, { code: 'import.catalogue.listed_twice' }]));
    creates.push({
      key: String(first.n),
      rows: group.map((p) => p.n),
      code: first.code,
      name: first.name,
      qualificationId: qualification.id,
      studyMode,
      ownerId: owner.id,
      durations,
      routes: first.routes.map(({ entryModeId, entryLevel, durationSemesters }) => ({ entryModeId, entryLevel, durationSemesters })),
      graduationUnits: first.graduationUnits,
      firstSession: first.firstSession,
      status: first.status ?? 'PLANNED',
      description: first.description,
    });
  }

  const all = rows.flatMap((r) => out.get(r.n) ?? []);
  const valueRows = values.rows();
  return { rows: all, creates, counts: countOutcomes(all), values: valueRows, held: { values: valuesHeld(valueRows) } };
}

/** What two rows for one programme must agree on. */
const facts = (p: Parsed): string =>
  JSON.stringify([p.code, wordKey(p.name), p.qualification?.id, p.studyMode, p.owner?.id, p.durations, p.routes, p.graduationUnits, p.firstSession, p.status, p.description, p.errors]);

/** What the file says differently about a programme already there, by field. A field the file leaves out says nothing. */
function differences(p: Parsed, known: KnownProgramme): string[] {
  const differs: readonly (readonly [ProgrammeField, boolean])[] = [
    ['name', !sameText(p.name, known.name)],
    ['qualification', p.qualification !== null && p.qualification.id !== known.qualificationId],
    ['code', p.code !== null && p.code !== known.code],
    ['unit', p.owner !== null && p.owner.id !== known.ownerId],
    ['studyMode', p.studyMode !== null && p.studyMode !== known.studyMode],
    ['duration', p.durations !== null && p.durations.normal !== known.normalSemesters],
    ['graduationUnits', p.graduationUnits !== null && p.graduationUnits !== known.graduationUnits],
    ['status', p.status !== null && p.status !== known.status],
  ];
  return differs.flatMap(([field, d]) => (d ? [PROGRAMME_FIELD_LABELS[field]] : []));
}

const previewOf = (p: Parsed): ProgrammePreview => ({
  code: p.code,
  name: p.name,
  qualification: p.qualification?.abbreviation ?? null,
  studyMode: p.studyMode,
  owner: p.owner ? { id: p.owner.id, name: p.owner.name } : null,
  normalSemesters: p.durations?.normal ?? null,
  minSemesters: p.durations?.minimum ?? null,
  maxSemesters: p.durations?.maximum ?? null,
  routes: p.routes.map((r) => ({ mode: r.mode, level: r.level, durationSemesters: r.durationSemesters })),
  graduationUnits: p.graduationUnits,
  firstSession: p.firstSession,
  status: p.status ?? 'PLANNED',
});

/** The plan narrowed to some of its programmes (a batch), with every row of each. */
export function programmePlanFor(plan: ProgrammePlan, keys: ReadonlySet<string>): ProgrammePlan {
  const creates = plan.creates.filter((c) => keys.has(c.key));
  const kept = new Set(creates.flatMap((c) => c.rows));
  return { ...plan, creates, rows: plan.rows.filter((r) => kept.has(r.n)) };
}
