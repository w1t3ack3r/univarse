// Spec 0047 Q18: a course's whole state as plain values: what each change row keeps, and what a view is made from, so a
// course reads the same today and as at any day. Names are today's; what it was is in the ids.
import type { TenantTx } from '@univarse/db';
import { CONTACT_COMPONENTS, type ContactHours, type CourseStatus } from '@univarse/domain';
import { by, differenceBy, named } from './state-support.js';

interface CourseParts {
  readonly tags: readonly string[];
  readonly contactHours: readonly ContactHours[];
}
interface CourseScalars {
  readonly code: string;
  readonly title: string;
  readonly description: string | null;
  readonly creditUnits: number;
  readonly levelId: string | null;
  readonly usualSemester: number | null;
  readonly ownerId: string;
  readonly status: CourseStatus;
}
export type CourseState = CourseScalars & CourseParts;

const SCALARS = { code: true, title: true, description: true, creditUnits: true, levelId: true, usualSemester: true, ownerId: true, status: true } as const;

/** A course with everything its rules, its state and its policy context read. */
export const COURSE_SELECT = {
  id: true,
  ...SCALARS,
  codeLockedAt: true,
  version: true,
  owner: { select: { path: true } },
  tags: { select: { tagId: true } },
  contactHours: { select: { component: true, hours: true, per: true } },
} as const;
export const loadCourse = (tx: TenantTx, id: string) => tx.course.findUnique({ where: { id }, select: COURSE_SELECT });
export type LoadedCourse = NonNullable<Awaited<ReturnType<typeof loadCourse>>>;

export const COURSE_CHANGE_SELECT = { id: true, seq: true, kinds: true, ...SCALARS, parts: true, effectiveFrom: true, createdAt: true, actorId: true, reason: true } as const;

const scalars = (c: CourseScalars): CourseScalars => ({
  code: c.code,
  title: c.title,
  description: c.description,
  creditUnits: c.creditUnits,
  levelId: c.levelId,
  usualSemester: c.usualSemester,
  ownerId: c.ownerId,
  status: c.status,
});

/** The state of a loaded course, its parts in a settled order, so two states compare as text. */
export const stateOfCourse = (c: LoadedCourse): CourseState => ({
  ...scalars(c),
  tags: c.tags.map((t) => t.tagId).sort(),
  contactHours: c.contactHours
    .map((h) => ({ component: h.component, hours: h.hours.toString(), per: h.per }))
    .sort((a, b) => CONTACT_COMPONENTS.indexOf(a.component) - CONTACT_COMPONENTS.indexOf(b.component)),
});

/** The state a change row kept. */
export function stateOfCourseChange(c: CourseScalars & { readonly parts: unknown }): CourseState {
  const parts = c.parts as CourseParts;
  return { ...scalars(c), tags: parts.tags, contactHours: parts.contactHours };
}

/** What a change row stores: the columns, and the parts as JSON. */
export const courseChangeData = (s: CourseState) => ({ ...scalars(s), parts: JSON.parse(JSON.stringify({ tags: s.tags, contactHours: s.contactHours })) as object });

export type CourseChangeKind =
  | 'CREATED'
  | 'RETITLED'
  | 'DESCRIBED'
  | 'UNITS_CHANGED'
  | 'LEVEL_CHANGED'
  | 'SEMESTER_CHANGED'
  | 'CODE_CORRECTED'
  | 'OWNER_CHANGED'
  | 'TAGS_CHANGED'
  | 'CONTACT_HOURS_CHANGED'
  | 'RETIRED'
  | 'REACTIVATED';

export const courseDifference = (before: CourseState, after: CourseState) =>
  differenceBy<CourseState, CourseChangeKind>(before, after, {
    title: () => 'RETITLED',
    description: () => 'DESCRIBED',
    creditUnits: () => 'UNITS_CHANGED',
    levelId: () => 'LEVEL_CHANGED',
    usualSemester: () => 'SEMESTER_CHANGED',
    code: () => 'CODE_CORRECTED',
    ownerId: () => 'OWNER_CHANGED',
    tags: () => 'TAGS_CHANGED',
    contactHours: () => 'CONTACT_HOURS_CHANGED',
    status: () => (after.status === 'RETIRED' ? 'RETIRED' : 'REACTIVATED'),
  });

/** The states with their ids named, in one query per kind of thing. */
export async function courseFacts(tx: TenantTx, states: readonly CourseState[]) {
  const ids = (pick: (s: CourseState) => readonly (string | null)[]) => ({ id: { in: [...new Set(states.flatMap(pick).filter((x): x is string => x !== null))] } });
  const level = named(await tx.courseLevel.findMany({ where: ids((s) => [s.levelId]), select: { id: true, key: true, name: true } }));
  const unit = named(await tx.orgUnit.findMany({ where: ids((s) => [s.ownerId]), select: { id: true, name: true, code: true } }));
  const tag = named(await tx.courseTag.findMany({ where: ids((s) => s.tags), select: { id: true, key: true, name: true } }));
  return states.map((s) => ({
    code: s.code,
    title: s.title,
    description: s.description,
    creditUnits: s.creditUnits,
    level: s.levelId === null ? null : level(s.levelId),
    usualSemester: s.usualSemester,
    owner: unit(s.ownerId),
    tags: s.tags.map(tag).sort(by((t) => `${t.name}:${t.id}`)),
    contactHours: s.contactHours.map((h) => ({ component: h.component, hours: h.hours, per: h.per })),
    status: s.status,
  }));
}
