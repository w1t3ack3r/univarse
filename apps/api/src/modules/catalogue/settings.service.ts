// Spec 0047 Q3, Q4, Q12, Q16: the institution's academic lists. An entry is created (If-Match "v0") or edited one at a
// time, as the staff catalogues are; a key never changes and nothing is deleted. What a programme uses can't be taken
// from under it: its qualification's family and award, its levels, its entry mode's family.
import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { codeProblem, entryModeFamiliesProblem, levelsNeeded, normaliseCode, QUALIFICATION_FAMILIES, REGULATOR_KEYS, REGULATOR_NAMES, FAMILY_KEYS, type QualificationFamily, type RegulatorKey, type AwardType } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import type { Actor } from '../identity/actor.js';
import { holds, INSTITUTION } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { UnitUses, type UnitUse } from '../org/unit-uses.js';
import { holdUnits, lockListsAlone, notFound, problem, refuse, brokenIndex } from './catalogue-support.js';

const KEY = /^[a-z][a-z0-9_]{1,39}$/;
type ListStatus = 'ACTIVE' | 'ARCHIVED';
const ENTRY = { id: true, key: true, name: true, sortOrder: true, version: true } as const;
const QUALIFICATION = {
  ...ENTRY,
  abbreviation: true,
  family: true,
  award: true,
  regulators: true,
  offered: true,
  levels: { orderBy: { position: 'asc' }, select: { label: true } },
  _count: { select: { programmes: true } },
} as const;
const SUBJECT = { ...ENTRY, code: true, status: true, unit: { select: { id: true, name: true, code: true } } } as const;
const ORDER = [{ sortOrder: 'asc' as const }, { key: 'asc' as const }];

export interface SaveQualification {
  abbreviation: string;
  name: string;
  family: QualificationFamily;
  award: AwardType;
  levels: string[];
  regulators: RegulatorKey[];
  offered: boolean;
  sortOrder?: number | undefined;
  reason?: string | undefined;
}

const toQualification = (q: {
  id: string;
  key: string;
  name: string;
  sortOrder: number;
  version: number;
  abbreviation: string;
  family: string;
  award: string;
  regulators: string[];
  offered: boolean;
  levels: { label: string }[];
  _count: { programmes: number };
}) => ({
  id: q.id,
  key: q.key,
  name: q.name,
  sortOrder: q.sortOrder,
  version: q.version,
  abbreviation: q.abbreviation,
  family: q.family as QualificationFamily,
  award: q.award as AwardType,
  levels: q.levels.map((l) => l.label),
  regulators: q.regulators as RegulatorKey[],
  offered: q.offered,
  programmes: q._count.programmes,
});

@Injectable()
export class CatalogueSettingsService implements OnModuleInit {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly unitUses: UnitUses,
  ) {}

  /** Q27: a unit that teaches a subject, or owns or takes part in a programme that isn't closed, or owns an active course, isn't archived. */
  onModuleInit(): void {
    this.unitUses.register({
      module: 'catalogue',
      uses: async (tx, unitId): Promise<UnitUse[]> => [
        { count: await tx.programme.count({ where: { ownerId: unitId, status: { not: 'CLOSED' } } }), one: 'programme it owns', many: 'programmes it owns' },
        {
          count: await tx.programmeParticipant.count({ where: { unitId, programme: { status: { not: 'CLOSED' } } } }),
          one: 'programme it takes part in',
          many: 'programmes it takes part in',
        },
        { count: await tx.course.count({ where: { ownerId: unitId, status: 'ACTIVE' } }), one: 'course', many: 'courses' },
        { count: await tx.teachingSubject.count({ where: { unitId, status: 'ACTIVE' } }), one: 'teaching subject', many: 'teaching subjects' },
      ],
    });
  }

  async view(tenant: TenantContext, actor: Actor) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => ({
      qualifications: (await tx.qualification.findMany({ orderBy: ORDER, select: QUALIFICATION })).map(toQualification),
      entryModes: (await tx.entryMode.findMany({ orderBy: ORDER, select: { ...ENTRY, families: true, status: true } })).map((m) => ({ ...m, families: m.families as QualificationFamily[] })),
      courseLevels: await tx.courseLevel.findMany({ orderBy: ORDER, select: { ...ENTRY, status: true } }),
      courseTags: await tx.courseTag.findMany({ orderBy: ORDER, select: { ...ENTRY, status: true } }),
      teachingSubjects: await tx.teachingSubject.findMany({ orderBy: ORDER, select: SUBJECT }),
      families: FAMILY_KEYS.map((key) => ({ key, name: QUALIFICATION_FAMILIES[key] })),
      regulators: REGULATOR_KEYS.map((key) => ({ key, name: REGULATOR_NAMES[key] })),
      canManage: holds(actor, 'catalogue.settings.manage', INSTITUTION),
    }));
  }

  async saveQualification(tenant: TenantContext, actor: Actor, key: string, expected: number, body: SaveQualification, meta: SessionMeta) {
    return this.save(tenant, actor, key, 'qualification', meta, async (tx) => {
      const before = await tx.qualification.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key } }, select: QUALIFICATION });
      if ((before?.version ?? 0) !== expected) throw stale();
      if (new Set(body.levels.map((l) => l.toLowerCase())).size !== body.levels.length) throw problem(422, 'catalogue.settings.level_repeated', 'Two of those levels have the same name.');
      // Q3: turning one on is a decision someone gives a reason for. It isn't a claim of approval.
      if (body.offered && !(before?.offered ?? false) && body.reason === undefined) throw problem(422, 'catalogue.settings.reason_required', 'Give a reason for turning this qualification on.');
      const regulators = [...new Set(body.regulators)];
      if (before) await this.checkUsed(tx, before, body, regulators);
      const data = { abbreviation: body.abbreviation, name: body.name, family: body.family, award: body.award, regulators, offered: body.offered };
      const row = before
        ? await tx.qualification.update({ where: { id: before.id }, data: { ...data, ...(body.sortOrder === undefined ? {} : { sortOrder: body.sortOrder }), version: { increment: 1 } }, select: { id: true } })
        : await tx.qualification.create({ data: { tenantId: tenant.tenantId, key, ...data, sortOrder: body.sortOrder ?? (await tx.qualification.count()) }, select: { id: true } });
      // Programmes use labels by their position, so the rows are simply written again.
      await tx.qualificationLevel.deleteMany({ where: { qualificationId: row.id } });
      await tx.qualificationLevel.createMany({ data: body.levels.map((label, i) => ({ tenantId: tenant.tenantId, qualificationId: row.id, position: i + 1, label })) });
      const saved = toQualification(await tx.qualification.findUniqueOrThrow({ where: { id: row.id }, select: QUALIFICATION }));
      return { saved, before: before ? toQualification(before) : null, reason: body.reason ?? null };
    });
  }

  /** Q3: what a programme uses of a qualification stays. */
  private async checkUsed(tx: TenantTx, before: { id: string; family: string; award: string; regulators: string[]; levels: { label: string }[] }, body: SaveQualification, regulators: readonly string[]): Promise<void> {
    if (body.family !== before.family || body.award !== before.award) {
      const used = (await tx.programme.count({ where: { qualificationId: before.id } })) + (await tx.programmeChange.count({ where: { qualificationId: before.id } }));
      if (used > 0) throw problem(422, 'catalogue.settings.family_fixed', 'A programme uses this qualification, so its kind and award can’t change. Add another qualification instead.');
    }
    if (body.levels.length < before.levels.length) {
      const longest = (await tx.programme.aggregate({ where: { qualificationId: before.id }, _max: { normalSemesters: true } }))._max.normalSemesters;
      if (longest !== null && levelsNeeded(longest) > body.levels.length) {
        throw problem(422, 'catalogue.settings.level_used', `A programme uses the first ${String(levelsNeeded(longest))} levels, so they can be renamed, not removed.`);
      }
    }
    const gone = before.regulators.filter((r) => !regulators.includes(r));
    if (gone.length > 0 && (await tx.accreditationRecord.count({ where: { voidedAt: null, regulator: { in: gone }, programme: { qualificationId: before.id } } })) > 0) {
      throw problem(422, 'catalogue.settings.regulator_used', 'An accreditation record names that regulator, so it can’t be removed.');
    }
  }

  async saveEntryMode(tenant: TenantContext, actor: Actor, key: string, expected: number, body: { name: string; families: QualificationFamily[]; status: ListStatus; sortOrder?: number | undefined }, meta: SessionMeta) {
    return this.save(tenant, actor, key, 'entry_mode', meta, async (tx) => {
      const select = { ...ENTRY, families: true, status: true } as const;
      const before = await tx.entryMode.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key } }, select });
      if ((before?.version ?? 0) !== expected) throw stale();
      const families = [...new Set(body.families)];
      const p = entryModeFamiliesProblem(key, families);
      if (p) throw refuse(p);
      const gone = (before?.families ?? []).filter((f) => !(families as string[]).includes(f));
      // A closed programme counts too: planned again, it comes back with its routes.
      if (before && gone.length > 0 && (await tx.programmeEntryRoute.count({ where: { entryModeId: before.id, programme: { qualification: { family: { in: gone } } } } })) > 0) {
        throw problem(422, 'catalogue.settings.family_used', 'A programme of that kind uses this entry mode, so it can’t be removed from it.');
      }
      const data = { name: body.name, families, status: body.status };
      const row = before
        ? await tx.entryMode.update({ where: { id: before.id }, data: { ...data, ...(body.sortOrder === undefined ? {} : { sortOrder: body.sortOrder }), version: { increment: 1 } }, select })
        : await tx.entryMode.create({ data: { tenantId: tenant.tenantId, key, ...data, sortOrder: body.sortOrder ?? (await tx.entryMode.count()) }, select });
      return { saved: { ...row, families: row.families as QualificationFamily[] }, before, reason: null };
    });
  }

  async saveSimple(tenant: TenantContext, actor: Actor, list: 'course_level' | 'course_tag', key: string, expected: number, body: { name: string; status: ListStatus; sortOrder?: number | undefined }, meta: SessionMeta) {
    return this.save(tenant, actor, key, list, meta, async (tx) => {
      const model = (list === 'course_level' ? tx.courseLevel : tx.courseTag) as unknown as SimpleModel;
      const select = { ...ENTRY, status: true } as const;
      const before = await model.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key } }, select });
      if ((before?.version ?? 0) !== expected) throw stale();
      const data = { name: body.name, status: body.status };
      const saved = before
        ? await model.update({ where: { id: before.id }, data: { ...data, ...(body.sortOrder === undefined ? {} : { sortOrder: body.sortOrder }), version: { increment: 1 } }, select })
        : await model.create({ data: { tenantId: tenant.tenantId, key, ...data, sortOrder: body.sortOrder ?? (await model.count()) }, select });
      return { saved, before, reason: null };
    });
  }

  /** Q12: the subject's unit is active and teaches: academic or research. One made inactive since keeps its subjects. */
  async saveTeachingSubject(
    tenant: TenantContext,
    actor: Actor,
    key: string,
    expected: number,
    body: { name: string; code?: string | null | undefined; unitId: string; status: ListStatus; sortOrder?: number | undefined },
    meta: SessionMeta,
  ) {
    return this.save(tenant, actor, key, 'teaching_subject', meta, async (tx) => {
      const before = await tx.teachingSubject.findUnique({ where: { tenantId_key: { tenantId: tenant.tenantId, key } }, select: SUBJECT });
      if ((before?.version ?? 0) !== expected) throw stale();
      const code = body.code === undefined ? (before?.code ?? null) : normaliseCode(body.code);
      if (code !== null && codeProblem(code)) throw problem(422, 'catalogue.settings.code_invalid', 'A code is 2 to 12 letters and digits, starting with a letter.');
      const [unit] = await holdUnits(tx, [body.unitId]);
      if (!unit) throw notFound('catalogue.unit_not_found');
      const teaches = unit.kind === 'ACADEMIC' || unit.kind === 'RESEARCH';
      // A subject that's active, or given to another unit, needs an active one: an inactive unit takes nothing new (Q27).
      const takesNew = before === null || before.unit.id !== unit.id || (before.status === 'ARCHIVED' && body.status === 'ACTIVE');
      if (!teaches || (takesNew && unit.state !== 'ACTIVE')) throw problem(422, 'catalogue.settings.subject_unit', 'A subject is taught by an active academic or research unit.');
      const data = { name: body.name, code, unitId: unit.id, status: body.status };
      const saved = before
        ? await tx.teachingSubject.update({ where: { id: before.id }, data: { ...data, ...(body.sortOrder === undefined ? {} : { sortOrder: body.sortOrder }), version: { increment: 1 } }, select: SUBJECT })
        : await tx.teachingSubject.create({ data: { tenantId: tenant.tenantId, key, ...data, sortOrder: body.sortOrder ?? (await tx.teachingSubject.count()) }, select: SUBJECT });
      return { saved, before, reason: null };
    });
  }

  /** The shared frame of a list's write: the key's shape, the lists held alone, one audit, and a taken name as 422. */
  private async save<T extends { id: string; version: number }>(
    tenant: TenantContext,
    actor: Actor,
    key: string,
    entityType: string,
    meta: SessionMeta,
    write: (tx: TenantTx) => Promise<{ saved: T; before: unknown; reason: string | null }>,
  ): Promise<T> {
    if (!KEY.test(key)) throw notFound();
    try {
      return await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        await lockListsAlone(tx, tenant.tenantId);
        const { saved, before, reason } = await write(tx);
        await this.audit.write(tx, tenant.tenantId, {
          actorType: 'USER',
          actorId: actor.userId,
          action: 'catalogue.settings.saved',
          entityType,
          entityId: saved.id,
          before: audited(before),
          after: audited(saved),
          reason,
          ...SessionService.auditMeta(meta),
        });
        return saved;
      });
    } catch (err) {
      const index = brokenIndex(err);
      if (index === 'teaching_subject_tenant_id_code_key') throw problem(422, 'catalogue.settings.code_taken', 'Another subject has that code.');
      if (index === `${entityType}_name_key` || index === 'qualification_abbreviation_key') throw problem(422, 'catalogue.settings.name_taken', 'Another entry in this list has that name.');
      throw err;
    }
  }
}

/** What an audit keeps of an entry: never a value under a key naming a code, which the redaction blanks. */
function audited(v: unknown): unknown {
  if (typeof v !== 'object' || v === null) return null;
  const { code, ...rest } = v as Record<string, unknown>;
  return code === undefined ? rest : { ...rest, acronym: code };
}

/** The lists that hold only a key, a name and an order: one shape, two tables. */
interface SimpleRow {
  id: string;
  key: string;
  name: string;
  sortOrder: number;
  version: number;
  status: ListStatus;
}
interface SimpleModel {
  findUnique(args: unknown): Promise<SimpleRow | null>;
  update(args: unknown): Promise<SimpleRow>;
  create(args: unknown): Promise<SimpleRow>;
  count(args?: unknown): Promise<number>;
}
