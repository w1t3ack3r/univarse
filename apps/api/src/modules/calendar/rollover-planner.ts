// Spec 0049 Q16–Q18 (PR B): what the rollover reads, and its plan. The rules are packages/domain's (calendar/rollover.ts);
// this loads their inputs: the source and target calendars, the institution's types, its active programmes and, while
// Academics is on, their curricula (through the curriculum module's directory, ADR-020). The plan kept with a run is the
// report the Registrar approves, with its digest: confirming compares a fresh plan's digest with it (Q17).
import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import {
  activationPlan,
  preparedSessionProblem,
  preparePlan,
  rolloverTargetProblem,
  sessionOverlapProblem,
  SEMESTER_TYPE,
  structureReport,
  type ActivationPlan,
  type CalendarSnapshot,
  type InstitutionTypes,
  type PeriodKey,
  type PreparePlan,
  type SessionStatus,
  type StructureReport,
} from '@univarse/domain';
import { ProgrammeDirectory } from '../catalogue/programme-directory.js';
import { CurriculumDirectory } from '../curriculum/curriculum-directory.js';
import { ProductService } from '../products/product.service.js';
import { dayOf, refuse } from './calendar-support.js';

/** The dry run as it's kept and shown (Q17): the override reasons are left out (they're the Registry's, Q21). */
export interface StoredPlan {
  readonly prepare: unknown;
  readonly structure: StructureReport;
  readonly activation: ActivationPlan;
}
export interface Planned {
  readonly source: { readonly id: string; readonly name: string } | null;
  readonly target: { readonly id: string; readonly name: string; readonly status: SessionStatus } | null;
  /** Operation 1's plan, reasons included: what it writes. */
  readonly prepare: PreparePlan;
  readonly stored: StoredPlan;
  readonly digest: string;
}
export interface ActivationNow {
  readonly plan: ActivationPlan;
  readonly structure: StructureReport;
  readonly digest: string;
}

/** JSON with its keys in order, so the same plan always has the same digest. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}
export const digestOf = (v: unknown): string => createHash('sha256').update(canonical(v)).digest('hex');

const kindOf = (typeKey: string): string => (typeKey === SEMESTER_TYPE ? 'SEMESTER' : typeKey);
const SESSION = { id: true, name: true, startDay: true, endDay: true, status: true } as const;

@Injectable()
export class RolloverPlanner {
  constructor(
    private readonly programmes: ProgrammeDirectory,
    private readonly curricula: CurriculumDirectory,
    private readonly products: ProductService,
  ) {}

  /** The session active now, if any. */
  active = (tx: TenantTx) => tx.academicSession.findFirst({ where: { status: 'ACTIVE' }, select: SESSION });

  /** Q16, Q17: the plan for moving to `targetName` now, or the domain's refusal. */
  async plan(tx: TenantTx, tenantId: string, targetName: string): Promise<Planned> {
    const source = await this.active(tx);
    const target = await tx.academicSession.findUnique({ where: { tenantId_name: { tenantId, name: targetName } }, select: SESSION });
    const why = rolloverTargetProblem(source, target, targetName);
    if (why) throw refuse(why, why.code === 'calendar.rollover.target_invalid' ? 409 : 422);
    const types = await this.types(tx);
    const prepare = preparePlan(source ? await this.snapshot(tx, source.id) : null, target ? await this.snapshot(tx, target.id) : null, targetName, types);
    const days = preparedSessionProblem(prepare);
    if (days) throw refuse(days);
    if (prepare.session.action === 'CREATE') {
      const others = await tx.academicSession.findMany({ select: { name: true, startDay: true, endDay: true } });
      const overlap = sessionOverlapProblem(prepare.session, others.map((o) => ({ name: o.name, startDay: dayOf(o.startDay), endDay: dayOf(o.endDay) })));
      if (overlap) throw refuse(overlap);
    }
    const structure = await this.structure(tx, tenantId, prepare.session.name, prepare.periods.items, types);
    const activation = activationPlan(source, { name: prepare.session.name, status: 'SCHEDULED' }, prepare.periods.items);
    const stored: StoredPlan = { prepare: shown(prepare), structure, activation };
    return { source: source ? { id: source.id, name: source.name } : null, target: target ? { id: target.id, name: target.name, status: target.status } : null, prepare, stored, digest: digestOf(stored) };
  }

  /** Q18: what activating the target does now, read fresh, with its digest (the activation's confirmation carries it). */
  async activationNow(tx: TenantTx, tenantId: string, targetId: string): Promise<ActivationNow> {
    const target = await tx.academicSession.findUniqueOrThrow({ where: { id: targetId }, select: SESSION });
    const periods = (await this.snapshot(tx, target.id)).periods;
    const types = await this.types(tx);
    const structure = await this.structure(tx, tenantId, target.name, periods, types);
    const plan = activationPlan(await this.active(tx), target, periods);
    return { plan, structure, digest: digestOf({ plan, structure }) };
  }

  /** Q16 operation 2: the report on the target's periods as they stand (or as planned). */
  async structure(tx: TenantTx, tenantId: string, cohort: string, periods: readonly PeriodKey[], types: InstitutionTypes): Promise<StructureReport> {
    if (!(await this.products.isActive(tenantId, 'academics'))) return structureReport(periods, types, null);
    const programmes = await this.programmes.active(tx);
    const { covered, inReview } = await this.curricula.coverage(tx, cohort, programmes.map((p) => p.id));
    return structureReport(periods, types, { programmes, covered, inReview });
  }

  /** The institution's active types. */
  async types(tx: TenantTx): Promise<InstitutionTypes> {
    const [periods, windows] = await Promise.all([
      tx.calendarPeriodType.findMany({ where: { status: 'ACTIVE' }, select: { key: true } }),
      tx.calendarWindowType.findMany({ where: { status: 'ACTIVE' }, select: { key: true, name: true, needsPeriod: true } }),
    ]);
    return { periodTypes: new Set(periods.map((p) => p.key)), windowTypes: new Map(windows.map((w) => [w.key, { name: w.name, needsPeriod: w.needsPeriod }])) };
  }

  /** A session's calendar, as the rollover reads it: its periods, and its windows with their overrides. */
  async snapshot(tx: TenantTx, sessionId: string): Promise<CalendarSnapshot> {
    const s = await tx.academicSession.findUniqueOrThrow({ where: { id: sessionId }, select: SESSION });
    const [periods, windows] = await Promise.all([
      tx.academicPeriod.findMany({ where: { sessionId }, orderBy: [{ startDay: 'asc' }, { id: 'asc' }], select: { id: true, typeKey: true, number: true, name: true, startDay: true, endDay: true } }),
      tx.calendarWindow.findMany({
        where: { sessionId },
        orderBy: [{ opensAt: 'asc' }, { id: 'asc' }],
        select: {
          typeKey: true,
          opensAt: true,
          closesAt: true,
          period: { select: { typeKey: true, number: true, name: true } },
          overrides: {
            orderBy: { id: 'asc' },
            select: { unitId: true, programmeId: true, opensAt: true, closesAt: true, reason: true, unit: { select: { name: true, state: true } }, programme: { select: { name: true, status: true } } },
          },
        },
      }),
    ]);
    return {
      session: { name: s.name, startDay: dayOf(s.startDay), endDay: dayOf(s.endDay), status: s.status },
      periods: periods.map((p) => ({ id: p.id, kind: kindOf(p.typeKey), number: p.number, name: p.name, startDay: dayOf(p.startDay), endDay: dayOf(p.endDay) })),
      windows: windows.map((w) => ({
        typeKey: w.typeKey,
        period: w.period ? { kind: kindOf(w.period.typeKey), number: w.period.number, name: w.period.name } : null,
        opensAt: w.opensAt,
        closesAt: w.closesAt,
        overrides: w.overrides.map((o) => ({
          unitId: o.unitId,
          programmeId: o.programmeId,
          scopeName: o.unit?.name ?? o.programme?.name ?? '—',
          // A8: an override is for a unit that isn't archived, or a programme that hasn't closed.
          scopeActive: o.unit ? o.unit.state !== 'ARCHIVED' : o.programme ? o.programme.status !== 'CLOSED' : false,
          opensAt: o.opensAt,
          closesAt: o.closesAt,
          reason: o.reason,
        })),
      })),
    };
  }
}

/** The plan as it's kept and shown: without the override reasons. */
function shown(p: PreparePlan) {
  return { ...p, windows: { ...p.windows, items: p.windows.items.map((w) => ({ ...w, overrides: w.overrides.map(({ reason: _reason, ...o }) => o) })) } };
}
