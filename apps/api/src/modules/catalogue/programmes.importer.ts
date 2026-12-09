// Spec 0047 Q28 (P2-S4 PR C): the programme importer, defined by the module that owns programmes (spec 0043 Q17). It checks
// with the pure plan (packages/domain) and writes through the use case the programme page uses, so every rule, the history
// and the audit are the same. It commits in batches: 2,000 programmes don't fit in one transaction's 10 seconds.
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ProgrammeImportLayout } from '@univarse/contracts';
import {
  planProgrammeImport,
  PROGRAMME_FIELD_LABELS,
  PROGRAMME_STATUS_ENTRIES,
  programmePlanFor,
  STUDY_MODE_ENTRIES,
  type ProgrammeField,
  type ProgrammeLayout,
  type ProgrammePlan,
  type QualificationFamily,
  type SourceRow,
} from '@univarse/domain';
import type { z } from 'zod';
import { ImporterRegistry, type Checked, type CommitOptions, type ImportContext, type Importer, type ImporterTemplate } from '../imports/importer.js';
import type { XlsxSheet } from '../imports/xlsx-write.js';
import { CATALOGUE_AUTHORITY_NOTES, checkedOf, IMPORT_REASON, templateWorkbook, unitChoices, unitsSnapshot, type TemplateColumn } from './catalogue-import.js';
import { ProgrammesService } from './programmes.service.js';

type Layout = z.infer<typeof ProgrammeImportLayout>;

/** The fields, in the template's order, with the headings offices give them. */
const FIELDS: readonly { key: ProgrammeField; required: boolean; width: number; synonyms: readonly string[] }[] = [
  { key: 'name', required: true, width: 34, synonyms: ['programme', 'program', 'programme name', 'program name', 'name of programme', 'programme title', 'course of study'] },
  { key: 'qualification', required: true, width: 16, synonyms: ['qualification', 'award', 'degree', 'degree awarded', 'award in view', 'degree in view'] },
  { key: 'code', required: false, width: 16, synonyms: ['code', 'programme code', 'program code', 'prog code', 'prog id', 'programme id'] },
  { key: 'unit', required: true, width: 22, synonyms: ['department', 'dept', 'department name', 'unit', 'owner', 'domiciled in'] },
  { key: 'unitOtherwise', required: false, width: 22, synonyms: ['faculty', 'school', 'college'] },
  { key: 'studyMode', required: false, width: 16, synonyms: ['study mode', 'mode of study', 'mode'] },
  { key: 'duration', required: true, width: 16, synonyms: ['duration', 'normal duration', 'duration (years)', 'years', 'no of years', 'duration utme'] },
  { key: 'minDuration', required: false, width: 18, synonyms: ['minimum duration', 'min duration'] },
  { key: 'maxDuration', required: false, width: 18, synonyms: ['maximum duration', 'max duration', 'maximum period'] },
  { key: 'entryMode', required: false, width: 26, synonyms: ['entry mode', 'entry modes', 'mode of entry', 'admission mode'] },
  { key: 'directEntryDuration', required: false, width: 22, synonyms: ['direct entry duration', 'duration de', 'de duration', 'duration (de)'] },
  { key: 'graduationUnits', required: false, width: 18, synonyms: ['units to graduate', 'graduation units', 'minimum units', 'min units', 'total units', 'total credit units'] },
  { key: 'firstSession', required: false, width: 14, synonyms: ['first session', 'session started', 'commencement session'] },
  { key: 'status', required: false, width: 14, synonyms: ['status', 'programme status'] },
  { key: 'description', required: false, width: 40, synonyms: ['description', 'about'] },
];
/** One column of units is enough in the template: a faculty that owns a programme is chosen there. */
const TEMPLATE_FIELDS = FIELDS.filter((f) => f.key !== 'unitOtherwise');

@Injectable()
export class ProgrammesImporter implements Importer<Layout, ProgrammePlan>, OnModuleInit {
  readonly key = 'catalogue.programmes';
  readonly title = 'Programmes';
  readonly permission = 'catalogue.programme.manage' as const;
  readonly maxRows = 2000;
  readonly mode = 'batched' as const;
  readonly layouts = ['programmes'] as const;
  readonly layout = ProgrammeImportLayout;
  readonly preview = 'programme' as const;
  readonly authorityNotes = CATALOGUE_AUTHORITY_NOTES;
  readonly fields = FIELDS.map((f) => ({ key: f.key, label: PROGRAMME_FIELD_LABELS[f.key], required: f.required, synonyms: f.synonyms }));

  readonly template: ImporterTemplate<Layout> = {
    layout: Object.fromEntries([['kind', 'programmes'], ...TEMPLATE_FIELDS.map((f, column) => [f.key, { column }])]) as Layout,
    headings: TEMPLATE_FIELDS.map((f) => PROGRAMME_FIELD_LABELS[f.key]),
    workbook: (ctx) => this.workbook(ctx),
  };

  constructor(
    private readonly registry: ImporterRegistry,
    private readonly programmes: ProgrammesService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async check(ctx: ImportContext, rows: readonly SourceRow[], layout: Layout): Promise<Checked<ProgrammePlan>> {
    const { tx } = ctx;
    const qualifications = await tx.qualification.findMany({
      select: { id: true, key: true, abbreviation: true, name: true, family: true, offered: true, levels: { orderBy: { position: 'asc' }, select: { label: true } } },
    });
    const plan = planProgrammeImport(rows, layout as ProgrammeLayout, {
      ...(await unitsSnapshot(ctx, this.permission)),
      qualifications: qualifications.map((q) => ({ ...q, family: q.family as QualificationFamily, levels: q.levels.map((l) => l.label) })),
      entryModes: await tx.entryMode.findMany({ orderBy: { sortOrder: 'asc' }, select: { id: true, key: true, name: true, families: true, status: true } }),
      programmes: await tx.programme.findMany({
        select: { id: true, code: true, name: true, qualificationId: true, studyMode: true, ownerId: true, normalSemesters: true, graduationUnits: true, status: true },
      }),
      codes: new Map((await tx.programmeCode.findMany({ select: { code: true, programmeId: true } })).map((c) => [c.code, c.programmeId])),
    });
    return checkedOf(plan);
  }

  groups(plan: ProgrammePlan) {
    return plan.creates.map((c) => ({ key: c.key, rows: c.rows }));
  }

  narrow(plan: ProgrammePlan, keys: ReadonlySet<string>): ProgrammePlan {
    return programmePlanFor(plan, keys);
  }

  tally(plan: ProgrammePlan): Record<string, number> {
    return { programmes: plan.creates.length, active: plan.creates.filter((c) => c.status === 'ACTIVE').length };
  }

  async commit(ctx: ImportContext, plan: ProgrammePlan, opts: CommitOptions): Promise<ReadonlyMap<number, readonly string[]>> {
    const created = new Map<number, string[]>();
    for (const c of plan.creates) {
      const id = await this.programmes.createWithin(
        ctx.tx,
        { tenantId: ctx.tenantId },
        ctx.actor,
        {
          name: c.name,
          qualificationId: c.qualificationId,
          studyMode: c.studyMode,
          ownerId: c.ownerId,
          code: c.code,
          description: c.description,
          normalSemesters: c.durations.normal,
          minSemesters: c.durations.minimum,
          maxSemesters: c.durations.maximum,
          graduationUnits: c.graduationUnits,
          firstSession: c.firstSession,
          effectiveFrom: opts.takesEffect,
          reason: IMPORT_REASON,
        },
        { creationKey: null, meta: opts.meta, now: ctx.now, importId: opts.importId, start: { status: c.status, routes: c.routes } },
      );
      created.set(c.rows[0] ?? 0, [id]);
    }
    return created;
  }

  private async workbook(ctx: Omit<ImportContext, 'now'>): Promise<XlsxSheet[]> {
    const { tx } = ctx;
    const qualifications = await tx.qualification.findMany({ where: { offered: true }, orderBy: [{ sortOrder: 'asc' }, { abbreviation: 'asc' }], select: { abbreviation: true } });
    const modes = await tx.entryMode.findMany({ where: { status: 'ACTIVE' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { name: true } });
    const lists: Partial<Record<ProgrammeField, Omit<TemplateColumn, 'heading' | 'width'>>> = {
      qualification: { choices: qualifications.map((q) => q.abbreviation), prompt: 'Choose the qualification the programme awards.' },
      unit: { choices: await unitChoices(ctx, this.permission, ['ACADEMIC', 'RESEARCH']), prompt: 'Choose the department or other unit that owns it, or type its code.' },
      studyMode: { choices: STUDY_MODE_ENTRIES.map((m) => m.name), prompt: 'Choose how it’s studied. Empty means full-time.' },
      entryMode: { choices: modes.map((m) => m.name), prompt: 'Choose one, or type several separated by commas.', orType: true },
      status: { choices: PROGRAMME_STATUS_ENTRIES.map((s) => s.name), prompt: 'Choose its status. Empty means planned.' },
    };
    return templateWorkbook(
      'Programmes',
      this.maxRows,
      TEMPLATE_FIELDS.map((f) => ({ heading: PROGRAMME_FIELD_LABELS[f.key], width: f.width, ...lists[f.key] })),
      [
        'One row for each programme. Keep the heading row as it is: it’s how UniVarse recognises this file. A programme already in UniVarse is left as it is.',
        'Programme (needed): its name without the qualification, for example Computer Science.',
        'Qualification (needed) and Department (needed): choose them from the lists. A faculty that owns a programme itself goes under Department.',
        'Code: 2 to 20 letters, digits and hyphens, for example BSC-CSC. An active programme needs one.',
        'Duration (needed): 4 years, 18 months or 3 semesters. A number alone means years. The minimum and maximum are optional: UniVarse suggests them.',
        'Entry modes: for example UTME, Direct Entry. An active programme needs at least one. Direct Entry duration: how long the programme takes for those students, which says the level they enter at.',
        'Units to graduate, First session (for example 2025/2026), Status and Description are optional.',
        'Then upload the file on the Imports page. UniVarse checks every row and shows what it would add before anything changes.',
      ],
    );
  }
}
