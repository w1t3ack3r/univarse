// Spec 0043 Q7–Q10, Q13, Q17: the org tree's importer, defined by the module that owns the tree. It checks with the
// pure plan (packages/domain), against the tree as it is in the import's transaction, and writes through the same
// use case as the Structure page (OrgUnitService.createWithin), so every rule, the history and the audit are the same.
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { OrgImportLayout } from '@univarse/contracts';
import { planOrgImport, type OrgLayout, type OrgPlan, type PlannedUnit, type PlanType, type SourceRow } from '@univarse/domain';
import type { z } from 'zod';
import { ImporterRegistry, MappingProblem, type Checked, type CommitOptions, type ImportContext, type Importer, type RowOutcome } from '../imports/importer.js';
import { orgUnit, PolicyService } from '../identity/policy.js';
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
    const typeIds = layout.kind === 'list' ? [layout.defaultTypeId] : layout.levels.map((l) => l.typeId);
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
