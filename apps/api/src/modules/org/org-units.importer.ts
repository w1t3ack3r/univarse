// Spec 0043 Q7–Q10, Q13, Q17: the org tree's importer, defined by the module that owns the tree. It checks with the
// pure plan (packages/domain), against the tree as it is in the import's transaction, and writes through the same
// use case as the Structure page (OrgUnitService.createWithin), so every rule, the history and the audit are the same.
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { OrgImportLayout } from '@univarse/contracts';
import { planOrgImport, type OrgLayout, type OrgPlan, type PlannedUnit, type PlanType, type SourceRow } from '@univarse/domain';
import type { z } from 'zod';
import { ImporterRegistry, MappingProblem, type Checked, type CommitOptions, type ImportContext, type Importer, type ImporterTemplate, type RowOutcome } from '../imports/importer.js';
import { XLSX_STYLE, type XlsxCell, type XlsxSheet } from '../imports/xlsx-write.js';
import { orgUnit, PolicyService, scopeRoots } from '../identity/policy.js';
import { OrgUnitService } from './org-units.service.js';

type Layout = z.infer<typeof OrgImportLayout>;

const OUTCOME: Record<OrgPlan['rows'][number]['outcome'], RowOutcome> = { create: 'CREATE', exists: 'EXISTS', skipped: 'SKIPPED', error: 'ERROR' };

@Injectable()
export class OrgUnitsImporter implements Importer<Layout, OrgPlan>, OnModuleInit {
  readonly key = 'org.units';
  readonly title = 'Units of the structure';
  readonly permission = 'org.unit.manage' as const;
  /** Q2: the institution's own limit of units (spec 0042 Q3). */
  readonly maxRows = 5000;
  /** Q11: a half-built tree is worse than none. */
  readonly mode = 'atomic' as const;
  readonly layouts = ['list', 'levels'] as const;
  readonly layout = OrgImportLayout;
  readonly fields = [
    { key: 'name', label: 'Name', required: true, synonyms: ['unit', 'unit name', 'department', 'faculty', 'school', 'college', 'title'] },
    { key: 'code', label: 'Code', required: false, synonyms: ['unit code', 'dept code', 'abbreviation', 'short code'] },
    { key: 'parent', label: 'Sits under', required: false, synonyms: ['parent', 'parent unit', 'parent code', 'under', 'faculty', 'school'] },
    { key: 'type', label: 'Type', required: false, synonyms: ['unit type', 'kind', 'category'] },
    { key: 'description', label: 'Description', required: false, synonyms: ['remarks', 'notes', 'comment'] },
  ] as const;

  /**
   * Q-B1, Q-B2: UniVarse's own template. Filled in, it's read as a list: each row's type from its Type column (or its
   * name), never a default, so a row with no type says so instead of silently becoming one.
   */
  readonly template: ImporterTemplate<Layout> = {
    layout: {
      kind: 'list',
      name: { column: 0, cleanups: ['collapse_spaces'] },
      code: { column: 1, cleanups: ['tidy_code'] },
      parent: { column: 2, cleanups: ['collapse_spaces'] },
      type: { column: 3, cleanups: ['collapse_spaces'] },
      description: { column: 4 },
    },
    workbook: (ctx) => this.workbook(ctx),
  };

  constructor(
    private readonly registry: ImporterRegistry,
    private readonly units: OrgUnitService,
    private readonly policy: PolicyService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async check(ctx: ImportContext, rows: readonly SourceRow[], layout: Layout): Promise<Checked<OrgPlan>> {
    const { tx, actor } = ctx;
    const [units, codes, types, rules] = await Promise.all([
      tx.orgUnit.findMany({ select: { id: true, parentId: true, path: true, name: true, code: true, typeId: true, state: true } }),
      tx.orgUnitCode.findMany({ select: { code: true, unitId: true } }),
      tx.unitType.findMany({ select: { id: true, key: true, name: true, kind: true, status: true } }),
      tx.unitTypeRule.findMany({ select: { parentTypeId: true, childTypeId: true } }),
    ]);
    const planTypes: PlanType[] = types.map((t) => ({
      id: t.id,
      key: t.key,
      name: t.name,
      kind: t.kind,
      status: t.status,
      mayContain: rules.filter((r) => r.parentTypeId === t.id).map((r) => r.childTypeId),
    }));
    // A mapping naming a type the institution doesn't have doesn't fit it.
    const known = new Set(types.map((t) => t.id));
    const typeIds = layout.kind === 'list' ? (layout.defaultTypeId === undefined ? [] : [layout.defaultTypeId]) : layout.levels.map((l) => l.typeId);
    if (typeIds.some((id) => !known.has(id))) throw new MappingProblem('a type the institution doesn’t have');
    const byId = new Map(units.map((u) => [u.id, u]));
    const plan = planOrgImport(rows, layout as OrgLayout, { units, codes: new Map(codes.map((c) => [c.code, c.unitId])), types: planTypes }, {
      // Q13: the person may add units under this one (by their grants; MFA and step-up are the commit's).
      inScope: (unitId) => {
        const u = byId.get(unitId);
        return u !== undefined && this.policy.holds(actor, 'org.unit.manage', orgUnit(u));
      },
    });
    return {
      rows: plan.rows.map((r) => ({ n: r.n, outcome: OUTCOME[r.outcome], errors: r.errors, warnings: r.warnings, preview: r.unit })),
      counts: { rows: plan.counts.rows, toCreate: plan.counts.create, existing: plan.counts.exists, skipped: plan.counts.skipped, errors: plan.counts.errors },
      plan,
    };
  }

  /**
   * The template for this institution: the Units sheet to fill in (its Type column a list of the institution's own
   * types), how to fill it in with an example in those types, the types and what each may contain, and the units
   * already in UniVarse the person may see (spec 0042 Q13), for "Sits under".
   */
  private async workbook(ctx: Omit<ImportContext, 'now'>): Promise<XlsxSheet[]> {
    const { tx, actor } = ctx;
    const roots = scopeRoots(actor, 'org.unit.view');
    const [types, rules, units] = await Promise.all([
      tx.unitType.findMany({ where: { status: 'ACTIVE' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true } }),
      tx.unitTypeRule.findMany({ select: { parentTypeId: true, childTypeId: true } }),
      tx.orgUnit.findMany({
        where: { state: { not: 'ARCHIVED' }, ...(roots === 'all' ? {} : { OR: roots.map((r) => ({ path: { contains: `/${r}/` } })) }) },
        orderBy: { path: 'asc' },
        take: this.maxRows + 1,
        select: { id: true, parentId: true, code: true, name: true, typeId: true },
      }),
    ]);
    const typeName = new Map(types.map((t) => [t.id, t.name]));
    // A type no rule lets sit under another (the institution's own) is no choice for a row.
    const placeable = types.filter((t) => rules.some((r) => r.childTypeId === t.id));
    const listed = placeable.length ? placeable : types;
    const contains = (id: string) =>
      rules
        .filter((r) => r.parentTypeId === id)
        .map((r) => typeName.get(r.childTypeId))
        .filter((n): n is string => n !== undefined);
    const byId = new Map(units.map((u) => [u.id, u]));

    // The example, in the institution's own types: one that sits under the institution, and one it may contain.
    const root = units.find((u) => u.parentId === null);
    const top = listed.find((t) => rules.some((r) => r.childTypeId === t.id && r.parentTypeId === root?.typeId)) ?? listed[0];
    const child = top ? listed.find((t) => rules.some((r) => r.parentTypeId === top.id && r.childTypeId === t.id)) : undefined;
    const example: string[][] = [];
    if (top) example.push([`${top.name} of Science`, 'SCI', '', top.name, '']);
    if (top && child) example.push([`${child.name} of Physics`, 'PHY', 'SCI', child.name, ''], [`${child.name} of Chemistry`, 'CHM', 'SCI', child.name, 'Formerly part of Physical Sciences']);

    const h = (v: string): XlsxCell => ({ v, s: XLSX_STYLE.heading });
    const w = (v: string): XlsxCell => ({ v, s: XLSX_STYLE.wrap });
    const TYPES = 'Unit types';
    return [
      {
        name: 'Units',
        widths: [40, 12, 28, 24, 44],
        freezeFirstRow: true,
        rows: [this.fields.map((f) => h(f.label))],
        lists: listed.length ? [{ column: 3, lastRow: this.maxRows + 1, source: { sheet: TYPES, column: 0, from: 2, to: listed.length + 1 }, prompt: 'Choose the unit’s type from the list.' }] : [],
      },
      {
        name: 'How to fill this in',
        widths: [110],
        rows: [
          [{ v: 'How to fill in the Units sheet', s: XLSX_STYLE.title }],
          [w('One row for each unit: a faculty, a school, a department, a directorate, an office or a centre. Keep the heading row as it is: it’s how UniVarse recognises this file.')],
          [w('Name (needed): the unit’s full name as it should appear, for example “Department of Physics”.')],
          [w('Code: 2 to 12 letters and digits, starting with a letter, for example PHY. Every unit’s code is different; other rows use it in “Sits under”.')],
          [w('Sits under: the code, or the exact name, of the unit it belongs to, from the Units sheet or from “Units already in UniVarse”. Leave it empty for a unit directly under the institution. A unit may come after the units under it.')],
          [w('Type: choose one from the list. They are the institution’s own unit types; “Unit types” shows what each one may contain.')],
          [w('Description: anything worth noting about the unit. It may be left empty.')],
          [w('Then upload the file on the Imports page. UniVarse checks every row and shows what it would add before anything changes. Units already in UniVarse stay as they are.')],
          [''],
          [{ v: 'An example (fill in the Units sheet, not this one)', s: XLSX_STYLE.title }],
          [{ v: example.length ? 'Name  ·  Code  ·  Sits under  ·  Type  ·  Description' : 'The institution has no unit types yet: add them on the Structure page first.', s: XLSX_STYLE.hint }],
          ...example.map((r) => [w(r.map((c) => c || '—').join('  ·  '))]),
        ],
      },
      {
        name: TYPES,
        widths: [28, 70],
        freezeFirstRow: true,
        rows: [[h('Type'), h('May contain')], ...listed.map((t) => [t.name, contains(t.id).join(', ')])],
      },
      {
        name: 'Units already in UniVarse',
        widths: [12, 44, 24, 28],
        freezeFirstRow: true,
        rows: [
          [h('Code'), h('Name'), h('Type'), h('Sits under')],
          ...units
            .filter((u) => u.parentId !== null)
            .slice(0, this.maxRows)
            .map((u) => {
              const p = u.parentId ? byId.get(u.parentId) : undefined;
              const under = !p || p.parentId === null ? '' : (p.code ?? p.name);
              return [u.code ?? '', u.name, (u.typeId ? typeName.get(u.typeId) : undefined) ?? '', under];
            }),
        ],
      },
    ];
  }

  async commit(ctx: ImportContext, plan: OrgPlan, opts: CommitOptions): Promise<ReadonlyMap<number, readonly string[]>> {
    const ids = new Map<string, string>();
    const parentOf = (c: PlannedUnit): string => {
      if ('unitId' in c.parent) return c.parent.unitId;
      const id = ids.get(c.parent.ref);
      // Parents come first (the plan's order); a missing one is a bug, never data.
      if (!id) throw new Error('an import’s unit came before its parent');
      return id;
    };
    for (const c of plan.creates) {
      const id = await this.units.createWithin(
        ctx.tx,
        { tenantId: ctx.tenantId },
        ctx.actor,
        { parentId: parentOf(c), typeId: c.typeId, name: c.name, code: c.code, description: c.description, effectiveFrom: opts.takesEffect },
        { creationKey: null, meta: opts.meta, now: ctx.now, importId: opts.importId },
      );
      ids.set(c.ref, id);
    }
    const created = new Map<number, string[]>();
    for (const r of plan.rows) {
      const own = r.creates.map((ref) => ids.get(ref)).filter((id): id is string => id !== undefined);
      if (own.length) created.set(r.n, own);
    }
    return created;
  }
}
