// Spec 0047 Q28 (P2-S4 PR C): the course importer, defined by the module that owns courses, as the programme importer is. One
// sheet at a time, in batches, through the use case the course page uses.
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { CourseImportLayout } from '@univarse/contracts';
import {
  COURSE_FIELD_LABELS,
  COURSE_STATUS_ENTRIES,
  coursePlanFor,
  normaliseCourseCode,
  planCourseImport,
  readCell,
  SEMESTER_NAMES,
  type CourseField,
  type CourseLayout,
  type CoursePlan,
  type KnownCourse,
  type SourceRow,
} from '@univarse/domain';
import type { z } from 'zod';
import { ImporterRegistry, type Checked, type CommitOptions, type ImportContext, type Importer, type ImporterTemplate } from '../imports/importer.js';
import type { XlsxSheet } from '../imports/xlsx-write.js';
import { CATALOGUE_AUTHORITY_NOTES, checkedOf, IMPORT_REASON, templateWorkbook, unitChoices, unitsSnapshot, type TemplateColumn } from './catalogue-import.js';
import { CoursesService } from './courses.service.js';

type Layout = z.infer<typeof CourseImportLayout>;

/** The fields, in the template's order, with the headings offices give them. */
const FIELDS: readonly { key: CourseField; required: boolean; width: number; synonyms: readonly string[] }[] = [
  { key: 'code', required: true, width: 14, synonyms: ['course code', 'code', 'course no', 'course number'] },
  { key: 'title', required: true, width: 44, synonyms: ['course title', 'title', 'course name', 'name of course', 'course'] },
  { key: 'creditUnits', required: true, width: 14, synonyms: ['credit units', 'credit unit', 'units', 'unit', 'cu', 'credits', 'credit load', 'credit hours'] },
  { key: 'unit', required: true, width: 22, synonyms: ['department', 'dept', 'owning department', 'offering department', 'owner', 'offered by'] },
  { key: 'unitOtherwise', required: false, width: 22, synonyms: ['faculty', 'school', 'college', 'directorate'] },
  { key: 'level', required: false, width: 14, synonyms: ['level', 'course level', 'year'] },
  { key: 'semester', required: false, width: 14, synonyms: ['semester', 'usual semester', 'sem'] },
  { key: 'tag', required: false, width: 26, synonyms: ['tags', 'tag', 'type', 'course type', 'category'] },
  { key: 'status', required: false, width: 14, synonyms: ['status', 'course status', 'remarks', 'remark'] },
  { key: 'description', required: false, width: 40, synonyms: ['description', 'course description', 'synopsis'] },
];
const TEMPLATE_FIELDS = FIELDS.filter((f) => f.key !== 'unitOtherwise');
/** The file's codes are looked up this many at a time. */
const LOOKUP = 5000;

@Injectable()
export class CoursesImporter implements Importer<Layout, CoursePlan>, OnModuleInit {
  readonly key = 'catalogue.courses';
  readonly title = 'Courses';
  readonly permission = 'catalogue.course.manage' as const;
  readonly maxRows = 20_000;
  readonly mode = 'batched' as const;
  readonly layouts = ['courses'] as const;
  readonly layout = CourseImportLayout;
  readonly preview = 'course' as const;
  readonly authorityNotes = CATALOGUE_AUTHORITY_NOTES;
  readonly fields = FIELDS.map((f) => ({ key: f.key, label: COURSE_FIELD_LABELS[f.key], required: f.required, synonyms: f.synonyms }));

  readonly template: ImporterTemplate<Layout> = {
    layout: Object.fromEntries([['kind', 'courses'], ...TEMPLATE_FIELDS.map((f, column) => [f.key, { column }])]) as Layout,
    headings: TEMPLATE_FIELDS.map((f) => COURSE_FIELD_LABELS[f.key]),
    workbook: (ctx) => this.workbook(ctx),
  };

  constructor(
    private readonly registry: ImporterRegistry,
    private readonly courses: CoursesService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async check(ctx: ImportContext, rows: readonly SourceRow[], layout: Layout): Promise<Checked<CoursePlan>> {
    const { tx } = ctx;
    const { code } = layout as CourseLayout;
    // Read as the plan reads them, so a code it finds is one looked up here.
    const codes = [...new Set(rows.flatMap((r) => normaliseCourseCode(readCell(r, code).value ?? '') ?? []))];
    const known = new Map<string, KnownCourse>();
    for (let i = 0; i < codes.length; i += LOOKUP) {
      const found = await tx.course.findMany({
        where: { code: { in: codes.slice(i, i + LOOKUP) } },
        select: { id: true, code: true, title: true, creditUnits: true, levelId: true, usualSemester: true, ownerId: true, status: true },
      });
      for (const c of found) known.set(c.code, c);
    }
    const entry = { select: { id: true, key: true, name: true, status: true } } as const;
    const plan = planCourseImport(rows, layout as CourseLayout, {
      ...(await unitsSnapshot(ctx, this.permission)),
      levels: await tx.courseLevel.findMany(entry),
      tags: await tx.courseTag.findMany(entry),
      courses: known,
      total: await tx.course.count(),
    });
    return checkedOf(plan);
  }

  groups(plan: CoursePlan) {
    return plan.creates.map((c) => ({ key: c.key, rows: c.rows }));
  }

  narrow(plan: CoursePlan, keys: ReadonlySet<string>): CoursePlan {
    return coursePlanFor(plan, keys);
  }

  tally(plan: CoursePlan): Record<string, number> {
    return { courses: plan.creates.length, retired: plan.creates.filter((c) => c.status === 'RETIRED').length };
  }

  async commit(ctx: ImportContext, plan: CoursePlan, opts: CommitOptions): Promise<ReadonlyMap<number, readonly string[]>> {
    const created = new Map<number, string[]>();
    for (const c of plan.creates) {
      const id = await this.courses.createWithin(
        ctx.tx,
        { tenantId: ctx.tenantId },
        ctx.actor,
        {
          code: c.code,
          title: c.title,
          description: c.description,
          creditUnits: c.creditUnits,
          levelId: c.levelId,
          usualSemester: c.usualSemester,
          ownerId: c.ownerId,
          tagIds: [...c.tagIds],
          effectiveFrom: opts.takesEffect,
          reason: IMPORT_REASON,
        },
        { creationKey: null, meta: opts.meta, now: ctx.now, importId: opts.importId, status: c.status },
      );
      created.set(c.rows[0] ?? 0, [id]);
    }
    return created;
  }

  private async workbook(ctx: Omit<ImportContext, 'now'>): Promise<XlsxSheet[]> {
    const active = { where: { status: 'ACTIVE' as const }, orderBy: [{ sortOrder: 'asc' as const }, { name: 'asc' as const }], select: { name: true } };
    const levels = await ctx.tx.courseLevel.findMany(active);
    const tags = await ctx.tx.courseTag.findMany(active);
    const lists: Partial<Record<CourseField, Omit<TemplateColumn, 'heading' | 'width'>>> = {
      unit: { choices: await unitChoices(ctx, this.permission), prompt: 'Choose the department or other unit that owns it, or type its code.' },
      level: { choices: levels.map((l) => l.name), prompt: 'Choose the course’s level.' },
      semester: { choices: SEMESTER_NAMES, prompt: 'Choose the semester it’s usually taught in.' },
      tag: { choices: tags.map((t) => t.name), prompt: 'Choose one, or type several separated by commas.', orType: true },
      status: { choices: COURSE_STATUS_ENTRIES.map((s) => s.name), prompt: 'Choose its status. Empty means active.' },
    };
    return templateWorkbook(
      'Courses',
      this.maxRows,
      TEMPLATE_FIELDS.map((f) => ({ heading: COURSE_FIELD_LABELS[f.key], width: f.width, ...lists[f.key] })),
      [
        'One row for each course. Keep the heading row as it is: it’s how UniVarse recognises this file. A course already in UniVarse is left as it is.',
        'Course code (needed): letters, then digits, for example CSC 101. A code belongs to one course for ever.',
        'Course title (needed) and Credit units (needed): the units are a whole number from 0 to 60.',
        'Department (needed): the unit that owns the course. Choose it from the list, or type its code. “Lists” shows the units you may add courses to.',
        'Level, Semester, Tags and Description are optional. Core and elective aren’t tags: a curriculum says which a course is.',
        'Status: Retired for a course no longer offered. Empty means active.',
        'Then upload the file on the Imports page. UniVarse checks every row and shows what it would add before anything changes.',
      ],
    );
  }
}
