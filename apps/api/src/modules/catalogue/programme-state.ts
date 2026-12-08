// Spec 0047 Q11: a programme's whole state as plain values: what each change row keeps, and what a view is made from, so a
// programme reads the same today and as at any day. Names are today's; what it was is in the ids.
import type { TenantTx } from '@univarse/db';
import { combinationLabel, levelsNeeded, type ProgrammeStatus, type QualificationFamily, type StudyMode } from '@univarse/domain';
import { by, differenceBy, named } from './state-support.js';

export interface ProgrammeParts {
  readonly participants: readonly string[];
  readonly entryRoutes: readonly { readonly entryModeId: string; readonly entryLevel: number; readonly durationSemesters: number }[];
  readonly options: readonly {
    readonly id: string;
    readonly name: string | null;
    readonly code: string | null;
    readonly firstSubjectId: string | null;
    readonly secondSubjectId: string | null;
    readonly doubleMajor: boolean;
    readonly status: 'ACTIVE' | 'ARCHIVED';
  }[];
  readonly leadsTo: readonly { readonly programmeId: string; readonly conditions: string | null }[];
}

interface ProgrammeScalars {
  readonly code: string | null;
  readonly name: string;
  readonly description: string | null;
  readonly qualificationId: string;
  readonly studyMode: StudyMode;
  readonly ownerId: string;
  readonly normalSemesters: number;
  readonly minSemesters: number;
  readonly maxSemesters: number;
  readonly graduationUnits: number | null;
  readonly firstSession: string | null;
  readonly status: ProgrammeStatus;
}
export type ProgrammeState = ProgrammeScalars & ProgrammeParts;

const SCALARS = {
  code: true,
  name: true,
  description: true,
  qualificationId: true,
  studyMode: true,
  ownerId: true,
  normalSemesters: true,
  minSemesters: true,
  maxSemesters: true,
  graduationUnits: true,
  firstSession: true,
  status: true,
} as const;

export const QUALIFICATION_RULES = { id: true, abbreviation: true, family: true, offered: true, regulators: true, _count: { select: { levels: true } } } as const;

/** A programme with everything its rules, its state and its policy context read. */
export const PROGRAMME_SELECT = {
  id: true,
  ...SCALARS,
  codeLockedAt: true,
  version: true,
  qualification: { select: QUALIFICATION_RULES },
  owner: { select: { id: true, code: true, path: true } },
  participants: { select: { unitId: true } },
  routes: { select: { entryModeId: true, entryLevel: true, durationSemesters: true } },
  options: { orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, code: true, firstSubjectId: true, secondSubjectId: true, doubleMajor: true, status: true } },
  leadsTo: { select: { toProgrammeId: true, conditions: true } },
} as const;

export const loadProgramme = (tx: TenantTx, id: string) => tx.programme.findUnique({ where: { id }, select: PROGRAMME_SELECT });
export type LoadedProgramme = NonNullable<Awaited<ReturnType<typeof loadProgramme>>>;

export const CHANGE_SELECT = { id: true, seq: true, kinds: true, ...SCALARS, parts: true, effectiveFrom: true, createdAt: true, actorId: true, reason: true } as const;

const scalars = (p: ProgrammeScalars): ProgrammeScalars => ({
  code: p.code,
  name: p.name,
  description: p.description,
  qualificationId: p.qualificationId,
  studyMode: p.studyMode,
  ownerId: p.ownerId,
  normalSemesters: p.normalSemesters,
  minSemesters: p.minSemesters,
  maxSemesters: p.maxSemesters,
  graduationUnits: p.graduationUnits,
  firstSession: p.firstSession,
  status: p.status,
});

/** The state of a loaded programme, its parts in a settled order, so two states compare as text. */
export function stateOf(p: LoadedProgramme): ProgrammeState {
  return {
    ...scalars(p),
    participants: p.participants.map((x) => x.unitId).sort(),
    entryRoutes: p.routes
      .map((r) => ({ entryModeId: r.entryModeId, entryLevel: r.entryLevel, durationSemesters: r.durationSemesters }))
      .sort(by((r) => `${r.entryModeId}:${String(r.entryLevel).padStart(2, '0')}`)),
    options: p.options.map((o) => ({ id: o.id, name: o.name, code: o.code, firstSubjectId: o.firstSubjectId, secondSubjectId: o.secondSubjectId, doubleMajor: o.doubleMajor, status: o.status })),
    leadsTo: p.leadsTo.map((l) => ({ programmeId: l.toProgrammeId, conditions: l.conditions })).sort(by((l) => l.programmeId)),
  };
}

const partsOf = (s: ProgrammeParts): ProgrammeParts => ({ participants: s.participants, entryRoutes: s.entryRoutes, options: s.options, leadsTo: s.leadsTo });

/** The state a change row kept. */
export const stateOfChange = (c: ProgrammeScalars & { readonly parts: unknown }): ProgrammeState => ({ ...scalars(c), ...partsOf(c.parts as ProgrammeParts) });

/** What a change row stores: the columns, and the parts as JSON. */
export const changeData = (s: ProgrammeState) => ({ ...scalars(s), parts: JSON.parse(JSON.stringify(partsOf(s))) as object });

export type ProgrammeChangeKind =
  | 'CREATED'
  | 'RENAMED'
  | 'DESCRIBED'
  | 'AWARD_CORRECTED'
  | 'DURATIONS_CHANGED'
  | 'GRADUATION_UNITS_CHANGED'
  | 'FIRST_SESSION_CHANGED'
  | 'CODE_CORRECTED'
  | 'CODE_CHANGED'
  | 'OWNER_CHANGED'
  | 'PARTICIPANTS_CHANGED'
  | 'ENTRY_ROUTES_CHANGED'
  | 'OPTIONS_CHANGED'
  | 'PROGRESSIONS_CHANGED'
  | 'ACTIVATED'
  | 'PHASED_OUT'
  | 'CLOSED'
  | 'REOPENED';

const STATUS_KIND: Readonly<Record<ProgrammeStatus, ProgrammeChangeKind>> = { ACTIVE: 'ACTIVATED', PHASING_OUT: 'PHASED_OUT', CLOSED: 'CLOSED', PLANNED: 'REOPENED' };
const kindsOf = (after: ProgrammeState, codeLocked: boolean): Readonly<Record<keyof ProgrammeState, () => ProgrammeChangeKind>> => ({
  name: () => 'RENAMED',
  description: () => 'DESCRIBED',
  qualificationId: () => 'AWARD_CORRECTED',
  studyMode: () => 'AWARD_CORRECTED',
  normalSemesters: () => 'DURATIONS_CHANGED',
  minSemesters: () => 'DURATIONS_CHANGED',
  maxSemesters: () => 'DURATIONS_CHANGED',
  graduationUnits: () => 'GRADUATION_UNITS_CHANGED',
  firstSession: () => 'FIRST_SESSION_CHANGED',
  code: () => (codeLocked ? 'CODE_CHANGED' : 'CODE_CORRECTED'),
  ownerId: () => 'OWNER_CHANGED',
  participants: () => 'PARTICIPANTS_CHANGED',
  entryRoutes: () => 'ENTRY_ROUTES_CHANGED',
  options: () => 'OPTIONS_CHANGED',
  leadsTo: () => 'PROGRESSIONS_CHANGED',
  status: () => STATUS_KIND[after.status],
});

/** What differs between two states: the kinds of change, and the changed values before and after for the audit. */
export const difference = (before: ProgrammeState, after: ProgrammeState, codeLocked: boolean) => differenceBy(before, after, kindsOf(after, codeLocked));

// ─── Views

/** The states with their ids named, in one query per kind of thing. */
export async function factsOf(tx: TenantTx, states: readonly ProgrammeState[]) {
  const ids = (pick: (s: ProgrammeState) => readonly (string | null)[]) => ({ id: { in: [...new Set(states.flatMap(pick).filter((x): x is string => x !== null))] } });
  const qualification = named(
    await tx.qualification.findMany({
      where: ids((s) => [s.qualificationId]),
      select: { id: true, key: true, abbreviation: true, name: true, family: true, levels: { orderBy: { position: 'asc' }, select: { label: true } } },
    }),
  );
  const unit = named(await tx.orgUnit.findMany({ where: ids((s) => [s.ownerId, ...s.participants]), select: { id: true, name: true, code: true } }));
  const mode = named(await tx.entryMode.findMany({ where: ids((s) => s.entryRoutes.map((r) => r.entryModeId)), select: { id: true, key: true, name: true, sortOrder: true } }));
  const subject = named(await tx.teachingSubject.findMany({ where: ids((s) => s.options.flatMap((o) => [o.firstSubjectId, o.secondSubjectId])), select: { id: true, key: true, name: true } }));
  const other = named(await tx.programme.findMany({ where: ids((s) => s.leadsTo.map((l) => l.programmeId)), select: { id: true, code: true, name: true } }));
  return states.map((s) => {
    const { levels, family, ...q } = qualification(s.qualificationId);
    const labels = levels.map((l) => l.label);
    return {
      code: s.code,
      name: s.name,
      description: s.description,
      qualification: { ...q, family: family as QualificationFamily },
      studyMode: s.studyMode,
      owner: unit(s.ownerId),
      participants: s.participants.map(unit).sort(by((x) => `${x.name}:${x.id}`)),
      normalSemesters: s.normalSemesters,
      minSemesters: s.minSemesters,
      maxSemesters: s.maxSemesters,
      levels: labels.slice(0, levelsNeeded(s.normalSemesters)),
      graduationUnits: s.graduationUnits,
      firstSession: s.firstSession,
      status: s.status,
      entryRoutes: s.entryRoutes
        .map((r) => ({ ...r, mode: mode(r.entryModeId) }))
        .sort((a, b) => a.mode.sortOrder - b.mode.sortOrder || a.entryLevel - b.entryLevel)
        .map((r) => ({
          entryMode: { id: r.mode.id, key: r.mode.key, name: r.mode.name },
          entryLevel: r.entryLevel,
          entryLevelLabel: labels[r.entryLevel - 1] ?? null,
          durationSemesters: r.durationSemesters,
        })),
      options: s.options.map((o) => {
        const firstSubject = o.firstSubjectId === null ? null : subject(o.firstSubjectId);
        const secondSubject = o.secondSubjectId === null ? null : subject(o.secondSubjectId);
        return {
          id: o.id,
          label: firstSubject === null ? (o.name ?? '') : combinationLabel(firstSubject.name, secondSubject?.name ?? null),
          name: o.name,
          code: o.code,
          firstSubject,
          secondSubject,
          doubleMajor: o.doubleMajor,
          status: o.status,
        };
      }),
      leadsTo: s.leadsTo.map((l) => ({ programme: other(l.programmeId), conditions: l.conditions })),
    };
  });
}
