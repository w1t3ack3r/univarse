// Spec 0048: writing a version, shared by the version's page (CurriculaService) and the curriculum importer's commit, which
// runs on the worker without the page's other collaborators.
import type { TenantModels, TenantTx } from '@univarse/db';
import { cohortProblem, suggestLabel, versionLabelProblem, type Contents, type CurriculumPeriod, type CurriculumProblem } from '@univarse/domain';
import { brokenIndex, problem, refuse } from './curriculum-support.js';

const check = (p: CurriculumProblem | null): void => {
  if (p) throw refuse(p);
};
export const labelTaken = (label: string) => problem(409, 'curriculum.label_taken', `This programme already has a version labelled ${label}.`);
export const columns = (p: CurriculumPeriod) => (p.special === undefined ? { semester: p.semester, periodType: null } : { semester: null, periodType: p.special });

export async function labelFor(tx: TenantTx, programmeId: string, cohort: string, given: string | undefined): Promise<string> {
  check(cohortProblem(cohort));
  if (given !== undefined) {
    check(versionLabelProblem(given));
    return given;
  }
  const taken = await tx.curriculumVersion.findMany({ where: { programmeId }, select: { label: true } });
  return suggestLabel(cohort, taken.map((t) => t.label));
}

export async function insertVersion(tx: TenantTx, data: TenantModels.Prisma.CurriculumVersionUncheckedCreateInput): Promise<string> {
  try {
    return (await tx.curriculumVersion.create({ data, select: { id: true } })).id;
  } catch (err) {
    if (brokenIndex(err)?.includes('label')) throw labelTaken(data.label);
    throw err;
  }
}

/** Replaces everything, children first, then parents first: the database checks each link as it goes. */
export async function writeContents(tx: TenantTx, tenantId: string, versionId: string, c: Contents): Promise<void> {
  await tx.curriculumRule.deleteMany({ where: { versionId } });
  await tx.curriculumRequirement.deleteMany({ where: { versionId } });
  await tx.curriculumEntry.deleteMany({ where: { versionId } });
  await tx.curriculumGroup.deleteMany({ where: { versionId } });
  if (c.groups.length > 0) {
    await tx.curriculumGroup.createMany({
      data: c.groups.map((g, i) => ({
        tenantId,
        versionId,
        key: g.key,
        name: g.name,
        level: g.level,
        ...columns(g.period),
        minCourses: g.minCourses,
        maxCourses: g.maxCourses,
        minUnits: g.minUnits,
        maxUnits: g.maxUnits,
        optionIds: [...g.optionIds],
        sortOrder: i,
      })),
    });
  }
  if (c.entries.length > 0) {
    await tx.curriculumEntry.createMany({
      data: c.entries.map((e, i) => ({ tenantId, versionId, courseId: e.courseId, level: e.level, ...columns(e.period), kind: e.kind, groupKey: e.group, optionIds: [...e.optionIds], sortOrder: i })),
    });
  }
  if (c.rules.length > 0) {
    await tx.curriculumRule.createMany({ data: c.rules.map((r) => ({ tenantId, versionId, courseId: r.courseId, kind: r.kind, condition: r.condition })) });
  }
  if (c.requirements.length > 0) {
    await tx.curriculumRequirement.createMany({
      data: c.requirements.map((r, i) => ({
        tenantId,
        versionId,
        kind: r.kind,
        level: r.level,
        ...columns(r.period),
        durationAmount: r.duration?.amount ?? null,
        durationPer: r.duration?.per ?? null,
        courseId: r.courseId,
        conditions: r.conditions,
        sortOrder: i,
      })),
    });
  }
}
