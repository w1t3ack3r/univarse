// Spec 0044 Q23–Q26 (P2-S3 PR B): the staff importer, defined by the module that owns staff (spec 0043 Q17). It checks
// with the pure plan (packages/domain) against the institution as it is in the import's transaction, and writes through
// the staff and appointment use cases the staff pages use (StaffService.createWithin, AppointmentsService.makeWithin), so
// every rule, the history and the audit are the same. It commits in batches of whole people (Q24), each re-checked as the
// committer stands then (Q25). Accounts are created PENDING_ACTIVATION and nothing is emailed: invitations follow (Q26).
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { StaffImportLayout } from '@univarse/contracts';
import {
  FIELD_LABELS,
  lagosToday,
  normaliseStaffNumber,
  planStaffImport,
  staffPlanFor,
  SUGGESTED_TITLES,
  cellValue,
  type NameSplit,
  type StaffLayout,
  type StaffPlan,
  type StaffSnapshot,
} from '@univarse/domain';
import type { z } from 'zod';
import { INSTITUTION, orgUnit, PolicyService, scopeRoots } from '../identity/policy.js';
import {
  ImporterRegistry,
  type Checked,
  type CommitOptions,
  type ImportContext,
  type Importer,
  type ImporterTemplate,
  type RowOutcome,
} from '../imports/importer.js';
import { XLSX_STYLE, type XlsxCell, type XlsxSheet } from '../imports/xlsx-write.js';
import { AppointmentsService } from './appointments.service.js';
import { holdSeats } from './staff-support.js';
import { StaffService } from './staff.service.js';

type Layout = z.infer<typeof StaffImportLayout>;
type FieldKey = keyof Omit<Layout, 'kind'>;

const OUTCOME: Record<StaffPlan['rows'][number]['outcome'], RowOutcome> = {
  create: 'CREATE',
  exists: 'EXISTS',
  skipped: 'SKIPPED',
  error: 'ERROR',
};

/** The reason an imported appointment records (Q12 asks one of every appointment). */
export const IMPORT_APPOINTMENT_REASON = 'Recorded from the staff import';

/** Q23: the fields, in the template's order (Full name last: the template asks for the parts). */
const FIELDS: readonly { key: FieldKey; required: boolean; synonyms: readonly string[] }[] = [
  {
    key: 'staffNumber',
    required: true,
    synonyms: [
      'staff no',
      'staff no.',
      'staff id',
      'staff number',
      'file no',
      'file number',
      'personnel number',
      'employee number',
      'ippis number',
      'pf no',
    ],
  },
  { key: 'title', required: false, synonyms: ['title', 'salutation'] },
  { key: 'surname', required: false, synonyms: ['surname', 'last name', 'family name'] },
  { key: 'firstName', required: false, synonyms: ['first name', 'given name', 'forename'] },
  {
    key: 'otherNames',
    required: false,
    synonyms: ['other names', 'other name', 'middle name', 'middle names'],
  },
  {
    key: 'email',
    required: false,
    synonyms: ['email', 'e-mail', 'email address', 'official email'],
  },
  {
    key: 'phone',
    required: false,
    synonyms: ['phone', 'phone number', 'telephone', 'mobile', 'gsm', 'gsm no'],
  },
  {
    key: 'unit',
    required: true,
    synonyms: ['department', 'dept', 'unit', 'directorate', 'centre', 'section'],
  },
  { key: 'category', required: false, synonyms: ['category', 'staff category'] },
  { key: 'cadre', required: false, synonyms: ['cadre'] },
  {
    key: 'rank',
    required: false,
    synonyms: ['rank', 'designation', 'rank / designation', 'rank/designation', 'post'],
  },
  {
    key: 'grade',
    required: false,
    synonyms: ['grade', 'grade level', 'salary grade', 'conuass', 'contiss'],
  },
  {
    key: 'employmentType',
    required: false,
    synonyms: [
      'employment type',
      'type of appointment',
      'nature of appointment',
      'appointment type',
    ],
  },
  { key: 'status', required: false, synonyms: ['status', 'employment status'] },
  {
    key: 'office',
    required: false,
    synonyms: ['office', 'admin role', 'administrative role', 'office held'],
  },
  {
    key: 'appointedFrom',
    required: false,
    synonyms: ['appointed from', 'date of appointment', 'appointment date', 'with effect from'],
  },
  {
    key: 'fullName',
    required: false,
    synonyms: ['name', 'full name', 'names', 'staff name', 'name of staff'],
  },
];
const TEMPLATE_FIELDS = FIELDS.filter((f) => f.key !== 'fullName');

const STAFF_AUTHORITY_NOTES: ReadonlySet<string> = new Set([
  'import.staff.out_of_scope',
  'import.staff.office_not_permitted',
]);

@Injectable()
export class StaffImporter implements Importer<Layout, StaffPlan>, OnModuleInit {
  readonly key = 'staff.profiles';
  readonly title = 'Staff';
  /** Q23: offices need `staff.appointment.manage` too, row by row. */
  readonly permission = 'staff.profile.manage' as const;
  /** Q24: the row limit for staff. */
  readonly maxRows = 50_000;
  /** Q24: batches of whole people, each a transaction. */
  readonly mode = 'batched' as const;
  readonly layouts = ['staff'] as const;
  readonly layout = StaffImportLayout;
  readonly preview = 'staff' as const;
  readonly authorityNotes = STAFF_AUTHORITY_NOTES;
  readonly confirmNote = 'import.staff.name_to_confirm';
  readonly fields = FIELDS.map((f) => ({
    key: f.key,
    label: FIELD_LABELS[f.key],
    required: f.required,
    synonyms: f.synonyms,
  }));

  /** Q23: UniVarse's own template, its lists the institution's ranks, units, types, statuses and offices. */
  readonly template: ImporterTemplate<Layout> = {
    layout: Object.fromEntries([
      ['kind', 'staff'],
      ...TEMPLATE_FIELDS.map((f, column) => [f.key, { column, cleanups: ['collapse_spaces'] }]),
    ]) as Layout,
    headings: TEMPLATE_FIELDS.map((f) => FIELD_LABELS[f.key]),
    workbook: (ctx) => this.workbook(ctx),
  };

  constructor(
    private readonly registry: ImporterRegistry,
    private readonly policy: PolicyService,
    private readonly staff: StaffService,
    private readonly appointments: AppointmentsService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async check(
    ctx: ImportContext,
    rows: readonly { n: number; cells: readonly string[] }[],
    layout: Layout,
  ): Promise<Checked<StaffPlan>> {
    const { tx, actor } = ctx;
    const today = lagosToday(ctx.now);
    // The file's staff numbers and emails, looked up in UniVarse in chunks (a file holds up to 50,000).
    const numbers = new Set<string>();
    const emails = new Set<string>();
    for (const r of rows) {
      const n = cellValue(r.cells[layout.staffNumber.column]);
      if (n !== null) numbers.add(normaliseStaffNumber(n));
      if (layout.email) {
        const e = cellValue(r.cells[layout.email.column]);
        if (e !== null) emails.add(e.trim().toLowerCase());
      }
    }
    const chunks = <T>(xs: readonly T[]) =>
      Array.from({ length: Math.ceil(xs.length / 5000) }, (_, i) =>
        xs.slice(i * 5000, i * 5000 + 5000),
      );
    const known: StaffSnapshot['numbers'] extends ReadonlyMap<string, infer V>
      ? Map<string, V>
      : never = new Map();
    for (const part of chunks([...numbers])) {
      const found = await tx.staffNumber.findMany({
        where: { number: { in: part } },
        select: {
          number: true,
          staffId: true,
          staff: {
            select: {
              staffNumber: true,
              title: true,
              surname: true,
              firstName: true,
              otherNames: true,
              rankId: true,
              primaryUnitId: true,
              user: { select: { email: true } },
            },
          },
        },
      });
      for (const f of found) {
        known.set(f.number, {
          staffId: f.staffId,
          current: f.staff.staffNumber === f.number,
          profile: {
            title: f.staff.title,
            surname: f.staff.surname,
            firstName: f.staff.firstName,
            otherNames: f.staff.otherNames,
            rankId: f.staff.rankId,
            primaryUnitId: f.staff.primaryUnitId ?? '',
            email: f.staff.user.email,
          },
        });
      }
    }
    const taken = new Map<string, string>();
    for (const part of chunks([...emails])) {
      for (const u of await tx.userAccount.findMany({
        where: { email: { in: part } },
        select: { id: true, email: true },
      }))
        if (u.email) taken.set(u.email, u.id);
    }
    const [
      units,
      codes,
      categories,
      cadres,
      ranks,
      grades,
      employmentTypes,
      statuses,
      offices,
      appointments,
    ] = await Promise.all([
      tx.orgUnit.findMany({
        select: {
          id: true,
          parentId: true,
          path: true,
          name: true,
          code: true,
          typeId: true,
          state: true,
        },
      }),
      tx.orgUnitCode.findMany({ select: { code: true, unitId: true } }),
      tx.staffCategory.findMany({ select: { id: true, key: true, name: true, status: true } }),
      tx.staffCadre.findMany({
        select: { id: true, key: true, name: true, status: true, categoryId: true },
      }),
      tx.staffRank.findMany({
        select: { id: true, key: true, name: true, status: true, cadreId: true, otherTitles: true },
      }),
      tx.staffGrade.findMany({ select: { id: true, key: true, name: true, status: true } }),
      tx.employmentType.findMany({ select: { id: true, key: true, name: true, status: true } }),
      tx.employmentStatus.findMany({
        select: { id: true, key: true, name: true, status: true, statusClass: true },
      }),
      // Spec 0047 Q26: an office held on a programme isn't in a staff roll, which names no programme.
      tx.office.findMany({
        where: { onProgramme: false },
        select: {
          id: true,
          key: true,
          name: true,
          status: true,
          scope: true,
          onProgramme: true,
          singleHolder: true,
          unitTypes: { select: { unitTypeId: true } },
        },
      }),
      tx.appointment.findMany({
        where: {
          cancelledAt: null,
          OR: [{ endsOn: null }, { endsOn: { gte: new Date(`${today}T00:00:00Z`) } }],
        },
        select: {
          id: true,
          officeId: true,
          unitId: true,
          startsOn: true,
          endsOn: true,
          acting: true,
          coversAppointmentId: true,
          endedAt: true,
        },
      }),
    ]);
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const byId = new Map(units.map((u) => [u.id, u]));
    const snap: StaffSnapshot = {
      units,
      codes: new Map(codes.map((c) => [c.code, c.unitId])),
      categories,
      cadres,
      ranks,
      grades,
      employmentTypes,
      statuses,
      offices: offices.map((o) => ({ ...o, unitTypeIds: o.unitTypes.map((t) => t.unitTypeId) })),
      numbers: known,
      emails: taken,
      appointments: appointments.map((a) => ({
        id: a.id,
        officeId: a.officeId,
        unitId: a.unitId,
        startsOn: day(a.startsOn),
        endsOn: a.endsOn ? day(a.endsOn) : null,
        acting: a.acting,
        coversAppointmentId: a.coversAppointmentId,
        cancelled: false,
      })),
      defaultStatusId: statuses.find((s) => s.key === 'active')?.id ?? null,
    };
    const covers =
      (perm: 'staff.profile.manage' | 'staff.appointment.manage') => (unitId: string | null) => {
        if (unitId === null) return this.policy.holds(actor, perm, INSTITUTION);
        const u = byId.get(unitId);
        return u !== undefined && this.policy.holds(actor, perm, orgUnit(u));
      };
    const mayManage = covers('staff.profile.manage');
    const confirmed = ctx.confirmed ?? new Map<number, unknown>();
    const plan = planStaffImport(rows, layout as StaffLayout, snap, {
      mayManage: (id) => mayManage(id),
      mayAppoint: covers('staff.appointment.manage'),
      startsOn: ctx.takesEffect ?? today,
      today,
      confirmed: (n) => (confirmed.get(n) as NameSplit | undefined) ?? null,
    });
    return {
      rows: plan.rows.map((r) => ({
        n: r.n,
        outcome: OUTCOME[r.outcome],
        errors: r.errors,
        warnings: r.warnings,
        preview: r.preview,
        proposal: r.proposal,
      })),
      counts: {
        rows: plan.counts.rows,
        toCreate: plan.counts.create,
        existing: plan.counts.exists,
        skipped: plan.counts.skipped,
        errors: plan.counts.errors,
      },
      plan,
      held: plan.held,
      values: plan.values,
    };
  }

  groups(plan: StaffPlan) {
    return plan.creates.map((c) => ({ key: c.key, rows: c.rows }));
  }

  narrow(plan: StaffPlan, keys: ReadonlySet<string>): StaffPlan {
    return staffPlanFor(plan, keys);
  }

  /** Q26: what a plan creates: staff, their accounts (one each), and appointments. */
  tally(plan: StaffPlan): Record<string, number> {
    return {
      staff: plan.creates.length,
      accounts: plan.creates.length,
      appointments: plan.creates.reduce((a, c) => a + c.appointments.length, 0),
    };
  }

  /**
   * Each person through the staff use case (their account PENDING_ACTIVATION, nothing emailed), their units with them,
   * then their appointments through the appointment use case, starting on "appointed from" or the import's day.
   */
  async commit(
    ctx: ImportContext,
    plan: StaffPlan,
    opts: CommitOptions,
  ): Promise<ReadonlyMap<number, readonly string[]>> {
    const created = new Map<number, string[]>();
    const add = (n: number, id: string) => created.set(n, [...(created.get(n) ?? []), id]);
    // Every seat this batch fills, in one order, so two imports never wait for each other.
    await holdSeats(ctx.tx, ctx.tenantId, plan.creates.flatMap((c) => c.appointments.map((a) => ({ officeId: a.officeId, unitId: a.unitId, programmeId: null }))));
    for (const c of plan.creates) {
      const staffId = await this.staff.createWithin(
        ctx.tx,
        { tenantId: ctx.tenantId },
        ctx.actor,
        {
          staffNumber: c.staffNumber,
          title: c.title,
          surname: c.surname,
          firstName: c.firstName,
          otherNames: c.otherNames,
          email: c.email,
          phone: c.phone,
          primaryUnitId: c.primaryUnitId,
          jointUnitIds: c.jointUnitIds,
          categoryId: c.categoryId,
          cadreId: c.cadreId,
          rankId: c.rankId,
          gradeId: c.gradeId,
          employmentTypeId: c.employmentTypeId,
          ...(c.statusId ? { statusId: c.statusId } : {}),
          effectiveOn: opts.takesEffect,
        },
        { creationKey: null, meta: opts.meta, now: ctx.now, importId: opts.importId },
      );
      const first = c.rows[0];
      if (first !== undefined) add(first, staffId);
      for (const a of c.appointments) {
        const id = await this.appointments.makeWithin(
          ctx.tx,
          { tenantId: ctx.tenantId, shortName: ctx.shortName ?? '' },
          ctx.actor,
          {
            officeId: a.officeId,
            staffId,
            unitId: a.unitId,
            startsOn: a.startsOn ?? opts.takesEffect,
            reason: IMPORT_APPOINTMENT_REASON,
          },
          { creationKey: null, meta: opts.meta, now: ctx.now, importId: opts.importId },
        );
        add(a.row, id);
      }
    }
    return created;
  }

  /**
   * Q23: the template for this institution: the Staff sheet to fill in (its lists the institution's own entries), how to
   * fill it in, and the lists themselves, with the units the person may add staff to.
   */
  private async workbook(ctx: Omit<ImportContext, 'now'>): Promise<XlsxSheet[]> {
    const { tx, actor } = ctx;
    const roots = scopeRoots(actor, 'staff.profile.manage');
    const active = { where: { status: 'ACTIVE' as const } };
    const [units, categories, cadres, ranks, grades, types, statuses, offices] = await Promise.all([
      tx.orgUnit.findMany({
        where: {
          state: 'ACTIVE',
          parentId: { not: null },
          ...(roots === 'all' ? {} : { OR: roots.map((r) => ({ path: { contains: `/${r}/` } })) }),
        },
        orderBy: { path: 'asc' },
        take: 5000,
        select: { code: true, name: true },
      }),
      tx.staffCategory.findMany({
        ...active,
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { name: true },
      }),
      tx.staffCadre.findMany({
        ...active,
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { name: true },
      }),
      tx.staffRank.findMany({
        ...active,
        orderBy: [{ cadreId: 'asc' }, { position: 'asc' }],
        select: { name: true },
      }),
      tx.staffGrade.findMany({
        ...active,
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { name: true },
      }),
      tx.employmentType.findMany({
        ...active,
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { name: true },
      }),
      tx.employmentStatus.findMany({
        ...active,
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { name: true },
      }),
      tx.office.findMany({
        where: { ...active.where, onProgramme: false },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { name: true },
      }),
    ]);
    const LISTS = 'Lists';
    const columns: [string, string[]][] = [
      ['Unit (code or name)', units.map((u) => u.code ?? u.name)],
      ['Title', [...SUGGESTED_TITLES]],
      ['Category', categories.map((x) => x.name)],
      ['Cadre', cadres.map((x) => x.name)],
      ['Rank', ranks.map((x) => x.name)],
      ['Grade', grades.map((x) => x.name)],
      ['Employment type', types.map((x) => x.name)],
      ['Status', statuses.map((x) => x.name)],
      ['Office', offices.map((x) => x.name)],
    ];
    const longest = Math.max(...columns.map(([, v]) => v.length));
    const listRows = Array.from({ length: longest }, (_, i) => columns.map(([, v]) => v[i] ?? ''));
    const at = (k: FieldKey) => TEMPLATE_FIELDS.findIndex((f) => f.key === k);
    const lastRow = this.maxRows + 1;
    const list = (field: FieldKey, listColumn: number, prompt: string, orType = false) => {
      const n = columns[listColumn]?.[1].length ?? 0;
      return n
        ? [
            {
              column: at(field),
              lastRow,
              source: { sheet: LISTS, column: listColumn, from: 2, to: n + 1 },
              prompt,
              orType,
            },
          ]
        : [];
    };
    const h = (v: string): XlsxCell => ({ v, s: XLSX_STYLE.heading });
    const w = (v: string): XlsxCell => ({ v, s: XLSX_STYLE.wrap });
    return [
      {
        name: 'Staff',
        widths: [16, 10, 20, 20, 20, 30, 18, 24, 18, 22, 22, 14, 20, 18, 26, 14],
        freezeFirstRow: true,
        rows: [TEMPLATE_FIELDS.map((f) => h(FIELD_LABELS[f.key]))],
        lists: [
          ...list('unit', 0, 'Choose the unit, or type its code.'),
          ...list('title', 1, 'Choose a title, or type another.', true),
          ...list('category', 2, 'Choose the staff category.'),
          ...list('cadre', 3, 'Choose the cadre.'),
          ...list('rank', 4, 'Choose the rank: its cadre and category follow from it.'),
          ...list('grade', 5, 'Choose the grade.'),
          ...list('employmentType', 6, 'Choose the employment type.'),
          ...list('status', 7, 'Choose the employment status.'),
          ...list('office', 8, 'Choose an office held, if any. Type two separated by “/”.', true),
        ],
      },
      {
        name: 'How to fill this in',
        widths: [110],
        rows: [
          [{ v: 'How to fill in the Staff sheet', s: XLSX_STYLE.title }],
          [
            w(
              'One row for each staff member. Keep the heading row as it is: it’s how UniVarse recognises this file. A person in two units (a joint appointment) has a row for each unit, the primary unit first.',
            ),
          ],
          [
            w(
              'Staff number (needed): as HR writes it, for example PU/AC/0001. It becomes the person’s username. A staff number already in UniVarse is left as it is.',
            ),
          ],
          [
            w(
              'Title, Surname, First name and Other names: the person’s name. Surname and First name are needed.',
            ),
          ],
          [
            w(
              'Email and Phone: where UniVarse will invite them later. Nobody is emailed by the import: invitations are sent from the Staff page.',
            ),
          ],
          [
            w(
              'Unit (needed): choose it from the list, or type its code. “Lists” shows the units you may add staff to.',
            ),
          ],
          [
            w(
              'Rank: choose it from the list; its cadre and category follow from it. Category, Cadre, Grade, Employment type and Status are optional.',
            ),
          ],
          [
            w(
              'Office: an office the person holds, such as Head of Department, at their unit; a Dean listed in a department is Dean of its faculty. Two offices are separated by “/”. Appointed from: the day it started, as YYYY-MM-DD; empty means the day the import takes effect.',
            ),
          ],
          [
            w(
              'Then upload the file on the Imports page. UniVarse checks every row and shows what it would add before anything changes.',
            ),
          ],
        ],
      },
      {
        name: LISTS,
        widths: [28, 12, 22, 24, 26, 14, 24, 20, 30],
        freezeFirstRow: true,
        rows: [columns.map(([title]) => h(title)), ...listRows],
      },
    ];
  }
}
