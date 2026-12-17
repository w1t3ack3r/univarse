// Spec 0048 Q24 (P2-S5 PR C): the curriculum importer, defined by the curriculum module (Academics), run by spec 0043's
// engine. One sheet is one programme's draft: the person names the programme and the cohort in the mapping, the plan
// (packages/domain) reads the sheet, and the commit writes one draft in one transaction. It only ever makes a draft (T49).
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { CurriculumImportLayout } from '@univarse/contracts';
import type { TenantTx } from '@univarse/db';
import {
  cohortProblem,
  contentsProblem,
  curriculumCodes,
  entriesSignature,
  planCurriculumImport,
  versionLabelProblem,
  type CurriculumImportFrame,
  type CurriculumLayout,
  type CurriculumPlan,
  type SourceRow,
} from '@univarse/domain';
import type { z } from 'zod';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { CatalogueDirectory, type CurriculumProgramme } from '../catalogue/programme-directory.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { SessionService } from '../identity/session.service.js';
import { ImporterRegistry, MappingProblem, type Checked, type CommitOptions, type ImportContext, type Importer, type ImporterTemplate, type RowOutcome } from '../imports/importer.js';
import { templateWorkbook } from '../imports/template-workbook.js';
import type { XlsxSheet } from '../imports/xlsx-write.js';
import { InstitutionProfileReader } from '../profiles/profile-reader.js';
import { insertVersion, labelFor, writeContents } from './curriculum-store.js';
import { PREPARE, refuse } from './curriculum-support.js';

type Layout = z.infer<typeof CurriculumImportLayout>;

const OUTCOME: Readonly<Record<CurriculumPlan['rows'][number]['outcome'], RowOutcome>> = { create: 'CREATE', exists: 'EXISTS', skipped: 'SKIPPED', error: 'ERROR' };

/** The template's columns: the long table, which every layout can be copied into (a Word handbook's table goes here). */
const TEMPLATE: readonly { key: string; label: string; width: number; synonyms: readonly string[] }[] = [
  { key: 'level', label: 'Level', width: 14, synonyms: ['level', 'year', 'part', 'class'] },
  { key: 'semester', label: 'Semester', width: 14, synonyms: ['semester', 'sem', 'period', 'term'] },
  { key: 'code', label: 'Course code', width: 14, synonyms: ['course code', 'code', 'course no', 'course number'] },
  { key: 'title', label: 'Course title', width: 44, synonyms: ['course title', 'title', 'course name', 'course'] },
  { key: 'units', label: 'Units', width: 10, synonyms: ['units', 'unit', 'credit units', 'credit unit', 'cu', 'credits', 'credit load'] },
  { key: 'status', label: 'Status', width: 14, synonyms: ['status', 'type', 'category', 'c/e', 'core/elective'] },
  { key: 'prerequisites', label: 'Prerequisites', width: 26, synonyms: ['prerequisites', 'prerequisite', 'pre-requisite', 'pre-req', 'prereq', 'pre requisite'] },
];
const MISSING = 'curriculum.programme_not_found';

@Injectable()
export class CurriculumImporter implements Importer<Layout, CurriculumPlan>, OnModuleInit {
  readonly key = 'curriculum.versions';
  readonly title = 'Curriculum';
  readonly permission = 'curriculum.version.prepare' as const;
  readonly product = 'academics' as const;
  readonly maxRows = 2000;
  /** One draft, written whole with the import's own state: a commit stopped part-way wrote nothing, so there's nothing to resume. */
  readonly mode = 'atomic' as const;
  readonly layouts = ['curriculum'] as const;
  readonly layout = CurriculumImportLayout;
  readonly preview = 'curriculum' as const;
  readonly fields = TEMPLATE.map((f) => ({ key: f.key, label: f.label, required: f.key === 'code', synonyms: f.synonyms }));

  /** No layout of its own: the programme and the cohort are the person's to name, so a filled-in template is still mapped. */
  readonly template: ImporterTemplate<Layout> = {
    headings: TEMPLATE.map((f) => f.label),
    workbook: () => Promise.resolve(this.workbook()),
  };

  constructor(
    private readonly registry: ImporterRegistry,
    private readonly catalogue: CatalogueDirectory,
    private readonly profile: InstitutionProfileReader,
    private readonly audit: AuditWriter,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async check(ctx: ImportContext, rows: readonly SourceRow[], layout: Layout): Promise<Checked<CurriculumPlan>> {
    const { tx } = ctx;
    const p = await this.programme(tx, ctx.actor, layout.programmeId);
    if (cohortProblem(layout.cohort)) throw new MappingProblem('cohort');
    if (layout.label !== undefined && versionLabelProblem(layout.label)) throw new MappingProblem('label');
    const source = ctx.source;
    // The headings above the header row (the first level and semester), and the other sheet's prerequisites.
    const above = source ? (await source.rows(source.sheet)).filter((r) => r.n <= source.headerRow) : [];
    const other = layout.prerequisiteSheet;
    const prerequisiteRows = other && source ? (await source.rows(other.sheet)).filter((r) => r.n > other.headerRow) : [];
    const plan = planCurriculumImport(rows, layout as CurriculumLayout, await this.frame(tx, p, layout, rows, above, prerequisiteRows));
    if (plan.draft && layout.label !== undefined && (await tx.curriculumVersion.findFirst({ where: { programmeId: p.id, label: layout.label }, select: { id: true } }))) {
      throw new MappingProblem('label taken');
    }
    const n = (o: RowOutcome) => plan.rows.filter((r) => OUTCOME[r.outcome] === o).length;
    return {
      rows: plan.rows.map((r) => ({ n: r.n, outcome: OUTCOME[r.outcome], errors: r.errors, warnings: r.warnings, preview: r.preview })),
      counts: { rows: plan.rows.length, toCreate: n('CREATE'), existing: n('EXISTS'), skipped: n('SKIPPED'), errors: n('ERROR') },
      plan,
      // Q24: the groups still without bounds, by level and period, so the screen asks for each.
      held: {
        ...plan.held,
        electiveGroups: plan.electiveGroups
          .filter((g) => !g.bounded)
          .map((g) => ({ level: g.level, period: g.period.special !== undefined ? { special: g.period.special } : { semester: g.period.semester }, courses: g.courses, units: g.units }))
          // In the curriculum's order: by level, then semester, special periods after.
          .sort((a, b) => a.level - b.level || ('semester' in a.period ? a.period.semester : 9) - ('semester' in b.period ? b.period.semester : 9)),
      },
    };
  }

  async commit(ctx: ImportContext, plan: CurriculumPlan, opts: CommitOptions): Promise<ReadonlyMap<number, readonly string[]>> {
    const d = plan.draft;
    if (!d) return new Map();
    const { tx, tenantId, actor } = ctx;
    const p = await this.programme(tx, actor, d.programmeId);
    const problem = contentsProblem(d.contents, { levels: p.levels.length, periodTypes: (await this.profile.specialPeriodTypes(tx)).map((t) => t.key), optionIds: new Set(p.options.map((o) => o.id)) });
    if (problem) throw refuse(problem);
    const label = await labelFor(tx, p.id, d.cohort, d.label);
    // The import's own id keys its draft: the database holds one draft per import.
    const id = await insertVersion(tx, { tenantId, programmeId: p.id, label, cohort: d.cohort, edition: null, notes: null, createdById: actor.userId, creationKey: opts.importId });
    await writeContents(tx, tenantId, id, d.contents);
    await this.audit.write(tx, tenantId, {
      actorType: 'USER',
      actorId: actor.userId,
      action: 'curriculum.version.created',
      entityType: 'curriculum_version',
      entityId: id,
      after: {
        programmeId: p.id,
        label,
        cohort: d.cohort,
        importId: opts.importId,
        entries: d.contents.entries.length,
        groups: d.contents.groups.length,
        rules: d.contents.rules.length,
      },
      reason: 'Recorded from an import',
      ...SessionService.auditMeta(opts.meta),
    });
    return new Map(d.rows.map((n) => [n, [id]]));
  }

  /** The programme, if the person may prepare its curricula and it takes new ones; otherwise the mapping doesn't fit. */
  private async programme(tx: TenantTx, actor: Actor, id: string): Promise<CurriculumProgramme> {
    try {
      const p = await this.catalogue.programme(tx, id, MISSING);
      enforceOn(actor, PREPARE, p.context, MISSING);
      if (p.status === 'CLOSED') throw new MappingProblem('programme closed');
      return p;
    } catch (err) {
      if (err instanceof ProblemError) throw new MappingProblem('programme');
      throw err;
    }
  }

  private async frame(
    tx: TenantTx,
    p: CurriculumProgramme,
    layout: Layout,
    rows: readonly SourceRow[],
    above: readonly SourceRow[],
    prerequisiteRows: readonly SourceRow[],
  ): Promise<CurriculumImportFrame> {
    const courses = await this.catalogue.coursesByCode(tx, curriculumCodes(rows, layout as CurriculumLayout, prerequisiteRows));
    const versions = await tx.curriculumVersion.findMany({
      where: { programmeId: p.id, cohort: layout.cohort },
      select: { entries: { select: { courseId: true, level: true, semester: true, periodType: true, kind: true } } },
    });
    const existing = new Set(
      versions.map((v) =>
        entriesSignature(v.entries.map((e) => ({ courseId: e.courseId, level: e.level, period: e.periodType === null ? { semester: e.semester ?? 1 } : { special: e.periodType }, kind: e.kind }))),
      ),
    );
    return {
      levels: p.levels,
      periodTypes: (await this.profile.specialPeriodTypes(tx)).map((t) => ({ key: t.key, name: t.name })),
      optionIds: new Set(p.options.map((o) => o.id)),
      courses,
      above,
      prerequisiteRows,
      existing,
    };
  }

  private workbook(): XlsxSheet[] {
    return templateWorkbook(
      'Curriculum',
      this.maxRows,
      TEMPLATE.map((f) => ({
        heading: f.label,
        width: f.width,
        ...(f.key === 'semester' ? { choices: ['First', 'Second', 'Third'], prompt: 'Choose the semester, or type a special period’s name (SIWES).', orType: true } : {}),
        ...(f.key === 'status' ? { choices: ['Compulsory', 'Required', 'Elective'], prompt: 'Choose what the course is in this curriculum.' } : {}),
      })),
      [
        'One sheet is one programme’s curriculum. One row for each course. Keep the heading row as it is.',
        'Level: as the programme’s qualification writes it (100 Level, ND I) or as a number (100, 200).',
        'Semester: First, Second or Third, or a special period’s name such as SIWES.',
        'Course code (needed): a course already in the course catalogue, such as CSC 101. A course not there is shown, and not imported.',
        'Course title and Units: for checking. The curriculum always takes the catalogue’s title and units; where they differ, you’re asked to accept the catalogue’s.',
        'Status: Compulsory, Required (General Studies and the like) or Elective. Empty means compulsory.',
        'Prerequisites: course codes joined by & (all of them) or written “or” (one of them). Empty, Nil or - means none.',
        'Then upload the file on the Imports page and choose the programme and the cohort. UniVarse shows the draft it would make before anything changes, and you say how many electives a student takes in each level and semester.',
        'An import only ever makes a draft: it still goes through the institution’s approval chain.',
      ],
    );
  }
}
