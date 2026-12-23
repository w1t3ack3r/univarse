// Spec 0047: what the catalogue offers the modules that depend on it. `ProgrammeDirectory` loads a programme with its
// policy context (Q22); `ProgrammeClosing` is the registry they join to act when one closes, in the same transaction
// (Q26: the staff module ends its appointments). The catalogue depends on neither of them.
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { combinationLabel } from '@univarse/domain';
import { programme, type ResourceContext } from '../identity/policy.js';
import type { SessionMeta } from '../identity/session.service.js';
import { notFound, UUID } from './catalogue-support.js';

export interface ProgrammeBrief {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
  readonly status: 'PLANNED' | 'ACTIVE' | 'PHASING_OUT' | 'CLOSED';
  readonly context: ResourceContext;
}

export const PROGRAMME_BRIEF = { id: true, name: true, code: true, status: true, owner: { select: { path: true } } } as const;

@Injectable()
export class ProgrammeDirectory {
  /**
   * The programme, its row held for this transaction against being closed meanwhile, and against another appointment to it
   * (so a single-holder office gets one holder), or 404 with `missing`. The caller decides with its `context`.
   */
  async hold(tx: TenantTx, id: string, missing: string): Promise<ProgrammeBrief> {
    if (!UUID.test(id)) throw notFound(missing);
    const held = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM programme WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    if (held.length === 0) throw notFound(missing);
    const p = await tx.programme.findUniqueOrThrow({ where: { id }, select: PROGRAMME_BRIEF });
    return { id: p.id, name: p.name, code: p.code, status: p.status, context: programme(p) };
  }

  /**
   * Spec 0049 Q12: where a programme sits, for "which window applies": its name, and the units from the institution down to
   * its owner (the owner last), from the owner's path. 404 with `missing` if there's no such programme.
   */
  async place(tx: TenantTx, id: string, missing: string): Promise<{ readonly id: string; readonly name: string; readonly unitPath: readonly string[] }> {
    if (!UUID.test(id)) throw notFound(missing);
    const p = await tx.programme.findUnique({ where: { id }, select: { id: true, name: true, owner: { select: { path: true } } } });
    if (!p) throw notFound(missing);
    return { id: p.id, name: p.name, unitPath: p.owner.path.split('/').filter((x) => x !== '') };
  }

  /** Spec 0049 Q16: the programmes admitting students (ACTIVE), by name, for the rollover's structure report. */
  async active(tx: TenantTx): Promise<{ readonly id: string; readonly name: string; readonly code: string | null }[]> {
    return tx.programme.findMany({ where: { status: 'ACTIVE' }, orderBy: [{ name: 'asc' }, { id: 'asc' }], select: { id: true, name: true, code: true } });
  }
}

/** Spec 0048: a programme as its curriculum is checked against it (the qualification's levels, its options, its units). */
export interface CurriculumProgramme extends ProgrammeBrief {
  /** The qualification's abbreviation: `B.Sc.`, `ND`. */
  readonly award: string;
  readonly levels: readonly { readonly position: number; readonly label: string }[];
  /** Its options and NCE combinations, archived ones included (a version may name one archived since). */
  readonly options: readonly { readonly id: string; readonly name: string; readonly active: boolean }[];
  readonly graduationUnits: number | null;
  /** Its normal duration, in semesters (spec 0047 Q4). */
  readonly normalSemesters: number;
  /** Its qualification's regulators, by key (`nuc`): whose decisions a curriculum records (spec 0048 Q20). */
  readonly regulators: readonly string[];
}

const CURRICULUM_PROGRAMME = {
  ...PROGRAMME_BRIEF,
  graduationUnits: true,
  normalSemesters: true,
  qualification: { select: { abbreviation: true, regulators: true, levels: { orderBy: { position: 'asc' }, select: { position: true, label: true } } } },
  options: { orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, code: true, status: true, firstSubject: { select: { name: true } }, secondSubject: { select: { name: true } } } },
} as const;

/** Spec 0048 (ADR-041): what the catalogue tells the curriculum module about programmes and courses. Reads only. */
@Injectable()
export class CatalogueDirectory {
  /** The programmes, for a curriculum's checks and pages; an unknown id is left out. */
  async programmes(tx: TenantTx, ids: readonly string[]): Promise<Map<string, CurriculumProgramme>> {
    const wanted = [...new Set(ids)].filter((i) => UUID.test(i));
    const rows = wanted.length === 0 ? [] : await tx.programme.findMany({ where: { id: { in: wanted } }, select: CURRICULUM_PROGRAMME });
    return new Map(
      rows.map((p) => [
        p.id,
        {
          id: p.id,
          name: p.name,
          code: p.code,
          status: p.status,
          context: programme(p),
          award: p.qualification.abbreviation,
          levels: p.qualification.levels,
          options: p.options.map((o) => ({
            id: o.id,
            name: o.firstSubject ? combinationLabel(o.firstSubject.name, o.secondSubject?.name ?? null) : (o.name ?? o.code ?? 'Option'),
            active: o.status === 'ACTIVE',
          })),
          graduationUnits: p.graduationUnits,
          normalSemesters: p.normalSemesters,
          regulators: p.qualification.regulators,
        },
      ]),
    );
  }

  async programme(tx: TenantTx, id: string, missing: string): Promise<CurriculumProgramme> {
    const p = (await this.programmes(tx, [id])).get(id.toLowerCase());
    if (!p) throw notFound(missing);
    return p;
  }

  /**
   * Spec 0048 Q19, docs/04 §16: a published curriculum depends on its courses' codes and its programme's, so from now they
   * never change. In the caller's transaction. The courses are held in id order (as the equivalences' lock does) against a
   * correction meanwhile. Returns what this locked.
   */
  async lockCodes(tx: TenantTx, courseIds: readonly string[], programmeId: string, now: Date): Promise<{ courses: string[]; programme: boolean }> {
    const ids = [...new Set(courseIds.map((i) => i.toLowerCase()))].filter((i) => UUID.test(i));
    const held = ids.length === 0 ? [] : await tx.$queryRaw<{ id: string; locked: boolean }[]>`SELECT id::text, code_locked_at IS NOT NULL AS locked FROM course WHERE id = ANY (${ids}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;
    const open = held.filter((c) => !c.locked).map((c) => c.id);
    if (open.length > 0) await tx.course.updateMany({ where: { id: { in: open } }, data: { codeLockedAt: now } });
    // A programme without a code yet has nothing to lock; its code is locked when it gets one and a record depends on it.
    const locked = await tx.programme.updateMany({ where: { id: programmeId, code: { not: null }, codeLockedAt: null }, data: { codeLockedAt: now } });
    return { courses: open, programme: locked.count > 0 };
  }

  /** The courses as the catalogue has them today, by id; an unknown id is left out. */
  async courses(tx: TenantTx, ids: readonly string[]): Promise<Map<string, CourseFacts>> {
    const wanted = [...new Set(ids.map((i) => i.toLowerCase()))].filter((i) => UUID.test(i));
    if (wanted.length === 0) return new Map();
    const rows = await tx.course.findMany({ where: { id: { in: wanted } }, select: { id: true, code: true, title: true, creditUnits: true, status: true } });
    return new Map(rows.map((c) => [c.id, { id: c.id, code: c.code, title: c.title, units: c.creditUnits, status: c.status }]));
  }

  /** Spec 0048 Q24: the courses a curriculum sheet names, by their codes as the catalogue writes them; an unknown code is left out. */
  async coursesByCode(tx: TenantTx, codes: readonly string[]): Promise<Map<string, CourseFacts>> {
    const wanted = [...new Set(codes)].slice(0, 5000);
    if (wanted.length === 0) return new Map();
    const rows = await tx.course.findMany({ where: { code: { in: wanted } }, select: { id: true, code: true, title: true, creditUnits: true, status: true } });
    return new Map(rows.map((c) => [c.code, { id: c.id, code: c.code, title: c.title, units: c.creditUnits, status: c.status }]));
  }
}

export interface CourseFacts {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly units: number;
  readonly status: 'ACTIVE' | 'RETIRED';
}

export interface ClosingProgramme {
  readonly tenant: { readonly tenantId: string; readonly shortName: string };
  readonly programmeId: string;
  readonly programmeName: string;
  /** The day it's closed from. */
  readonly effectiveOn: string;
  readonly actorId: string;
  readonly meta: SessionMeta;
  readonly now: Date;
}

@Injectable()
export class ProgrammeClosing {
  private readonly steps = new Map<string, (tx: TenantTx, c: ClosingProgramme) => Promise<void>>();

  register(module: string, step: (tx: TenantTx, c: ClosingProgramme) => Promise<void>): void {
    if (this.steps.has(module)) throw new Error(`closing a programme is registered twice by ${module}`);
    this.steps.set(module, step);
  }

  async run(tx: TenantTx, c: ClosingProgramme): Promise<void> {
    for (const step of this.steps.values()) await step(tx, c);
  }
}
