// Spec 0047 Q5 to Q13: programmes. Reading isn't limited by scope (Q24); every change is decided on the loaded programme.
// Each write runs in one transaction: the lists held, the programme's row locked, its version checked, the rules checked
// (packages/domain), the rows written, then its change row with the whole state after it, and its audit.
import { Injectable } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import {
  activationProblem,
  addDays,
  CATALOGUE_LIMITS,
  durationProblem,
  entryRoutesProblem,
  lagosToday,
  normaliseProgrammeCode,
  optionIdentity,
  optionProblem,
  isCurrent,
  ownerProblem,
  participantsProblem,
  programmeCodeProblem,
  programmeMoves,
  progressionProblem,
  sessionProblem,
  statusMoveProblem,
  suggestedMaximum,
  suggestedRouteDuration,
  suggestProgrammeCode,
  type CatalogueProblem,
  type EntryRoute,
  type ProgrammeStatus,
  type QualificationFamily,
  type StudyMode,
} from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { decodeCursor, encodeCursor } from '../../shared/http/cursor.js';
import { stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { holds, holdsSomewhere, orgUnit, programme } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { STANDING_SELECT, standings } from './accreditation-standing.js';
import { badCursor, brokenIndex, dayOf, effectiveDay, holdUnits, lockListsShared, notFound, problem, refuse, UUID } from './catalogue-support.js';
import { ProgrammeClosing } from './programme-directory.js';
import {
  CHANGE_SELECT,
  changeData,
  difference,
  factsOf,
  loadProgramme,
  QUALIFICATION_RULES,
  stateOf,
  stateOfChange,
  type LoadedProgramme,
  type ProgrammeChangeKind,
  type ProgrammeState,
} from './programme-state.js';
import { forAudit } from './state-support.js';

interface Dated {
  effectiveFrom?: string | undefined;
  reason?: string | undefined;
}
interface Write extends Dated {
  readonly action: string;
  /** A closed programme changes only by being planned again (Q10). */
  readonly evenClosed?: true;
}
export interface CreateProgramme extends Dated {
  name: string;
  qualificationId: string;
  studyMode: StudyMode;
  ownerId: string;
  code?: string | null | undefined;
  description?: string | null | undefined;
  normalSemesters: number;
  minSemesters?: number | undefined;
  maxSemesters?: number | undefined;
  graduationUnits?: number | null | undefined;
  firstSession?: string | null | undefined;
}
export interface UpdateProgramme extends Dated {
  name?: string | undefined;
  description?: string | null | undefined;
  code?: string | null | undefined;
  qualificationId?: string | undefined;
  studyMode?: StudyMode | undefined;
  normalSemesters?: number | undefined;
  minSemesters?: number | undefined;
  maxSemesters?: number | undefined;
  graduationUnits?: number | null | undefined;
  firstSession?: string | null | undefined;
}
export interface OptionBody {
  id?: string | undefined;
  name?: string | null | undefined;
  code?: string | null | undefined;
  firstSubjectId?: string | null | undefined;
  secondSubjectId?: string | null | undefined;
  doubleMajor?: boolean | undefined;
  status?: 'ACTIVE' | 'ARCHIVED' | undefined;
}
export interface ProgrammeFilter {
  q?: string | undefined;
  qualificationId?: string | undefined;
  unitId?: string | undefined;
  studyMode?: StudyMode | undefined;
  status?: ProgrammeStatus | undefined;
  attention?: ProgrammeAttention | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}
/** PR D1: what a programme may need attention for (the desk, and the list's filter). */
export type ProgrammeAttention = 'ACCREDITATION_ENDING' | 'ACCREDITATION_NONE';
/** PR D1: how far ahead an ending accreditation reaches the desk (spec 0047's screens). */
export const ACCREDITATION_ENDING_DAYS = 180;

const check = (p: CatalogueProblem | null): void => {
  if (p) throw refuse(p);
};
const codeTaken = () => problem(409, 'catalogue.programme.code_taken', 'That code is used, or was used, by another programme.');
const duplicate = () => problem(409, 'catalogue.programme.duplicate', 'A programme with that qualification, name and study mode already exists.');
const optionRepeated = () => problem(422, 'catalogue.programme.option_repeated', 'That option or combination is listed twice. An archived one can be brought back.');
/** An id as typed, in the one form the maps below compare. */
const idOf = (id: string) => id.toLowerCase();

@Injectable()
export class ProgrammesService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly closing: ProgrammeClosing,
  ) {}

  // ─── Reads (Q24)

  async list(tenant: TenantContext, actor: Actor, q: ProgrammeFilter, now = new Date()) {
    const limit = q.limit ?? 50;
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && after === null) throw badCursor();
    if ([q.qualificationId, q.unitId].some((x) => x !== undefined && !UUID.test(x))) return { data: [], page: { nextCursor: null, limit, hasMore: false } };
    const today = lagosToday(now);
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      // After the cursor's name and id, not Prisma's cursor: that skips a row too many once its programme leaves the list.
      const last = after === null ? null : await tx.programme.findUnique({ where: { id: after }, select: { id: true, name: true } });
      if (after !== null && last === null) throw badCursor();
      // D1: only programmes needing attention whose accreditation the caller may see.
      const flagged = q.attention === undefined ? null : await this.needingAttention(tx, actor, q.attention, 'catalogue.accreditation.view', today);
      const rows = await tx.programme.findMany({
        where: {
          ...(flagged === null ? {} : { id: { in: flagged } }),
          ...(last ? { AND: { OR: [{ name: { gt: last.name } }, { name: last.name, id: { gt: last.id } }] } } : {}),
          ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }] } : {}),
          ...(q.qualificationId ? { qualificationId: q.qualificationId } : {}),
          ...(q.unitId ? { owner: { path: { contains: `/${idOf(q.unitId)}/` } } } : {}),
          ...(q.studyMode ? { studyMode: q.studyMode } : {}),
          status: q.status ?? { not: 'CLOSED' },
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: limit + 1,
        select: {
          id: true,
          code: true,
          name: true,
          studyMode: true,
          normalSemesters: true,
          status: true,
          qualification: { select: { id: true, key: true, abbreviation: true, name: true, family: true, regulators: true } },
          owner: { select: { id: true, name: true, code: true, path: true } },
        },
      });
      const page = rows.slice(0, limit);
      // Q24: a regulator's decisions are for those whose scope covers the programme.
      const seen = new Set(page.filter((p) => holds(actor, 'catalogue.accreditation.view', programme(p))).map((p) => p.id));
      const records = seen.size === 0 ? [] : await tx.accreditationRecord.findMany({ where: { programmeId: { in: [...seen] }, voidedAt: null }, select: STANDING_SELECT });
      return {
        data: page.map((p) => {
          const { regulators, family, ...qualification } = p.qualification;
          return {
            id: p.id,
            code: p.code,
            name: p.name,
            qualification: { ...qualification, family: family as QualificationFamily },
            studyMode: p.studyMode,
            owner: { id: p.owner.id, name: p.owner.name, code: p.owner.code },
            normalSemesters: p.normalSemesters,
            status: p.status,
            accreditation: seen.has(p.id)
              ? standings(
                  records.filter((r) => r.programmeId === p.id),
                  regulators,
                  today,
                )
              : null,
          };
        }),
        page: { nextCursor: rows.length > limit ? encodeCursor(page.at(-1)?.id ?? '') : null, limit, hasMore: rows.length > limit },
      };
    });
  }

  /** PR D1: the Programmes page's desk. Both cards are for those who record accreditation, counted in their scope. */
  async desk(tenant: TenantContext, actor: Actor, now = new Date()): Promise<{ accreditationEnding: number | null; accreditationNone: number | null }> {
    if (!holdsSomewhere(actor, 'catalogue.accreditation.manage')) return { accreditationEnding: null, accreditationNone: null };
    const today = lagosToday(now);
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => ({
      accreditationEnding: (await this.needingAttention(tx, actor, 'ACCREDITATION_ENDING', 'catalogue.accreditation.manage', today)).length,
      accreditationNone: (await this.needingAttention(tx, actor, 'ACCREDITATION_NONE', 'catalogue.accreditation.manage', today)).length,
    }));
  }

  /**
   * PR D1: the programmes needing attention that `permission` covers, worked out for today as their pages do (Q14). Only
   * where the qualification has a regulator: an award nobody accredits has no gap. Ending: active or phasing out, with a
   * regulator's standing current and ending within 180 days, or already expired. None: active, with a regulator that has
   * nothing recorded. At most 2,000 programmes (A12), so this reads them all.
   */
  private async needingAttention(tx: TenantTx, actor: Actor, kind: ProgrammeAttention, permission: 'catalogue.accreditation.view' | 'catalogue.accreditation.manage', today: string): Promise<string[]> {
    const rows = await tx.programme.findMany({
      where: { status: kind === 'ACCREDITATION_NONE' ? 'ACTIVE' : { in: ['ACTIVE', 'PHASING_OUT'] }, qualification: { regulators: { isEmpty: false } } },
      select: { id: true, owner: { select: { path: true } }, qualification: { select: { regulators: true } } },
    });
    const mine = rows.filter((p) => holds(actor, permission, programme(p)));
    if (mine.length === 0) return [];
    const records = await tx.accreditationRecord.findMany({ where: { programmeId: { in: mine.map((p) => p.id) }, voidedAt: null }, select: STANDING_SELECT });
    const byProgramme = new Map<string, (typeof records)[number][]>();
    for (const r of records) if (r.programmeId !== null) byProgramme.set(r.programmeId, [...(byProgramme.get(r.programmeId) ?? []), r]);
    const horizon = addDays(today, ACCREDITATION_ENDING_DAYS);
    return mine
      .filter((p) =>
        standings(byProgramme.get(p.id) ?? [], p.qualification.regulators, today).some((s) =>
          kind === 'ACCREDITATION_NONE' ? s.standing === 'NONE_RECORDED' : s.standing === 'EXPIRED' || (isCurrent(s.standing) && s.validTo !== null && s.validTo <= horizon),
        ),
      )
      .map((p) => p.id);
  }

  async view(tenant: TenantContext, actor: Actor, id: string, asAt: string | null = null, now = new Date()) {
    const day = asAt === null ? null : effectiveDay(asAt, now, null);
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => this.toView(tx, actor, await this.find(tx, id), day, now));
  }

  /** Q24: everyone who reads programmes reads their history; who and why, only those who may change this one. */
  async history(tenant: TenantContext, actor: Actor, id: string) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const p = await this.find(tx, id);
      const detailed = holds(actor, 'catalogue.programme.manage', programme(p));
      const changes = await tx.programmeChange.findMany({ where: { programmeId: p.id }, orderBy: [{ effectiveFrom: 'desc' }, { seq: 'desc' }], select: CHANGE_SELECT });
      const facts = await factsOf(tx, changes.map(stateOfChange));
      const actors = detailed ? changes.flatMap((c) => (c.actorId ? [c.actorId] : [])) : [];
      const people = new Map((await tx.userAccount.findMany({ where: { id: { in: actors } }, select: { id: true, displayName: true } })).map((u) => [u.id, u]));
      return {
        data: facts.flatMap((state, i) => {
          const c = changes[i];
          if (!c) return [];
          return [
            {
              id: c.id,
              kinds: c.kinds,
              effectiveFrom: dayOf(c.effectiveFrom),
              recordedAt: c.createdAt.toISOString(),
              state,
              actor: c.actorId ? (people.get(c.actorId) ?? null) : null,
              reason: detailed ? c.reason : null,
            },
          ];
        }),
        detailed,
      };
    });
  }

  // ─── Writes

  /** Q5 to Q8: a new programme, planned. A replay of the same key by the same person answers with its programme. */
  async create(tenant: TenantContext, actor: Actor, body: CreateProgramme, creationKey: string, meta: SessionMeta, now = new Date()) {
    const made = () =>
      this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        const p = await tx.programme.findUnique({
          where: { tenantId_creationKey: { tenantId: tenant.tenantId, creationKey } },
          select: { id: true, changes: { where: { kinds: { has: 'CREATED' } }, select: { actorId: true } } },
        });
        if (p && p.changes[0]?.actorId !== actor.userId) throw problem(409, 'catalogue.key_reused', 'Idempotency key reused');
        return p?.id ?? null;
      });
    let id = await made();
    const replayed = id !== null;
    if (id === null) {
      try {
        id = await this.shards.tx(tenant.shardId, tenant.tenantId, (tx) => this.createWithin(tx, tenant, actor, body, { creationKey, meta, now }));
      } catch (err) {
        // Another request with the same key won the race, seen as its key, its code or its name: answer with its programme.
        id = await made();
        if (id === null) throw conflict(err);
        return { view: await this.view(tenant, actor, id, null, now), replayed: true };
      }
    }
    return { view: await this.view(tenant, actor, id, null, now), replayed };
  }

  /**
   * A new programme inside a transaction the caller holds. The importer's commit (Q28) writes through this too: `importId`
   * marks the audit as the import's, and `start` is the status and the entry routes it begins with, which no request gives.
   */
  async createWithin(
    tx: TenantTx,
    tenant: { readonly tenantId: string },
    actor: Actor,
    body: CreateProgramme,
    opts: { creationKey: string | null; meta: SessionMeta | undefined; now: Date; importId?: string; start?: { readonly status: ProgrammeStatus; readonly routes: readonly EntryRoute[] } },
  ): Promise<string> {
    const { tenantId } = tenant;
    await lockListsShared(tx, tenantId);
    const [owner] = await holdUnits(tx, [body.ownerId]);
    if (!owner) throw notFound('catalogue.unit_not_found');
    enforceOn(actor, 'catalogue.programme.manage', orgUnit(owner), 'catalogue.unit_not_found');
    const qualification = await this.qualification(tx, body.qualificationId);
    if ((await tx.programme.count()) >= CATALOGUE_LIMITS.maxProgrammes) {
      throw problem(422, 'catalogue.programme.limit_reached', `An institution can have at most ${String(CATALOGUE_LIMITS.maxProgrammes)} programmes.`);
    }
    check(ownerProblem(owner));
    const durations = {
      normal: body.normalSemesters,
      minimum: body.minSemesters ?? body.normalSemesters,
      maximum: body.maxSemesters ?? Math.min(suggestedMaximum(body.normalSemesters), CATALOGUE_LIMITS.maxSemesters),
    };
    check(durationProblem(durations, qualification._count.levels));
    const code = this.code(body.code);
    if (body.firstSession) check(sessionProblem(body.firstSession));
    const day = effectiveDay(body.effectiveFrom, opts.now, null);
    const { status, routes } = opts.start ?? { status: 'PLANNED', routes: [] };
    if (opts.start) await this.checkRoutes(tx, { status, routes: [] }, routes, qualification.family, durations.normal);
    if (status === 'ACTIVE') check(activationProblem({ code, qualificationOffered: qualification.offered, owner, routes: routes.length }));
    await this.refuseDuplicate(tx, null, { qualificationId: qualification.id, name: body.name, studyMode: body.studyMode });
    const { id } = await tx.programme.create({
      data: {
        tenantId,
        code,
        name: body.name,
        description: body.description || null,
        qualificationId: qualification.id,
        studyMode: body.studyMode,
        ownerId: owner.id,
        normalSemesters: durations.normal,
        minSemesters: durations.minimum,
        maxSemesters: durations.maximum,
        graduationUnits: body.graduationUnits ?? null,
        firstSession: body.firstSession || null,
        status,
        creationKey: opts.creationKey,
      },
      select: { id: true },
    });
    if (code) await this.reserve(tx, tenantId, code, id);
    if (routes.length > 0) await tx.programmeEntryRoute.createMany({ data: routes.map((r) => ({ tenantId, programmeId: id, ...r })) });
    const state = stateOf(await this.find(tx, id));
    await this.record(tx, tenantId, id, state, ['CREATED'], day, actor.userId, body.reason ?? null);
    await this.audit.write(tx, tenantId, {
      actorType: 'USER',
      actorId: actor.userId,
      action: 'catalogue.programme.created',
      entityType: 'programme',
      entityId: id,
      after: { ...forAudit(state), effectiveFrom: day, ...(opts.importId ? { importId: opts.importId } : {}) },
      reason: body.reason ?? null,
      ...SessionService.auditMeta(opts.meta),
    });
    return id;
  }

  /** Its facts, and the correction of an unlocked code; its award and study mode only until it has been in use. */
  async update(tenant: TenantContext, actor: Actor, id: string, expected: number, body: UpdateProgramme, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.programme.updated' }, meta, now, async (tx, p) => {
      const next = { qualificationId: body.qualificationId === undefined ? p.qualificationId : idOf(body.qualificationId), studyMode: body.studyMode ?? p.studyMode, name: body.name ?? p.name };
      const award = next.qualificationId !== p.qualificationId || next.studyMode !== p.studyMode;
      const qualification = next.qualificationId === p.qualificationId ? p.qualification : await this.qualification(tx, next.qualificationId);
      if (award) await this.checkAwardCorrection(tx, p, qualification.family);
      const normal = body.normalSemesters ?? p.normalSemesters;
      const durations = { normal, minimum: body.minSemesters ?? p.minSemesters, maximum: body.maxSemesters ?? p.maxSemesters };
      check(durationProblem(durations, qualification._count.levels));
      // The routes it has must still fit: their levels, their durations and their modes' families.
      if (p.routes.length > 0 && (award || normal !== p.normalSemesters)) await this.checkRoutes(tx, p, p.routes, qualification.family, normal);
      if (body.firstSession) check(sessionProblem(body.firstSession));
      if (award || next.name !== p.name) await this.refuseDuplicate(tx, p.id, next);
      const code = body.code === undefined ? p.code : this.code(body.code);
      if (code !== p.code) {
        if (p.codeLockedAt) throw problem(409, 'catalogue.programme.code_locked', 'This code is on issued records. Give the programme a new code instead.');
        if (code === null && p.status === 'ACTIVE') throw problem(422, 'catalogue.programme.code_required', 'An active programme keeps a code.');
        // Spec 0042 Q9: a correction reserves the new code and releases the old one.
        if (code) await this.reserve(tx, tenant.tenantId, code, p.id);
        if (p.code) await tx.programmeCode.deleteMany({ where: { programmeId: p.id, code: p.code } });
      }
      await tx.programme.update({
        where: { id: p.id },
        data: {
          ...next,
          code,
          ...(body.description === undefined ? {} : { description: body.description || null }),
          normalSemesters: durations.normal,
          minSemesters: durations.minimum,
          maxSemesters: durations.maximum,
          ...(body.graduationUnits === undefined ? {} : { graduationUnits: body.graduationUnits }),
          ...(body.firstSession === undefined ? {} : { firstSession: body.firstSession || null }),
        },
        select: { id: true },
      });
    });
  }

  /** Q7: another unit's head has authority over it from then, so the permission is needed on both (T41). */
  async changeOwner(tenant: TenantContext, actor: Actor, id: string, expected: number, body: { ownerId: string } & Dated, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.programme.owner_changed' }, meta, now, async (tx, p) => {
      const [owner] = await holdUnits(tx, [body.ownerId]);
      if (!owner) throw notFound('catalogue.unit_not_found');
      enforceOn(actor, 'catalogue.programme.manage', orgUnit(owner), 'catalogue.unit_not_found');
      if (owner.id === p.ownerId) throw problem(422, 'catalogue.programme.same_owner', 'That unit already owns the programme.');
      check(ownerProblem(owner));
      // A participant that becomes the owner is no longer also a participant (Q7).
      await tx.programmeParticipant.deleteMany({ where: { programmeId: p.id, unitId: owner.id } });
      await tx.programme.update({ where: { id: p.id }, data: { ownerId: owner.id }, select: { id: true } });
    });
  }

  /** Q10: closing also ends what other modules hold on it, in this transaction (Q26). */
  async changeStatus(tenant: TenantContext, actor: Actor, id: string, expected: number, body: { status: ProgrammeStatus } & Dated, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.programme.status_changed', evenClosed: true }, meta, now, async (tx, p, effectiveOn) => {
      const [owner] = await holdUnits(tx, [p.ownerId]);
      if (!owner) throw notFound('catalogue.unit_not_found');
      check(statusMoveProblem(p.status, body.status, { code: p.code, qualificationOffered: p.qualification.offered, owner, routes: p.routes.length }));
      if (p.status === 'CLOSED') await this.refuseDuplicate(tx, p.id, p);
      await tx.programme.update({ where: { id: p.id }, data: { status: body.status }, select: { id: true } });
      if (body.status === 'CLOSED') await this.closing.run(tx, { tenant, programmeId: p.id, programmeName: p.name, effectiveOn, actorId: actor.userId, meta, now });
    });
  }

  /** Q6: a locked code's replacement; the old one stays reserved for ever. */
  async changeCode(tenant: TenantContext, actor: Actor, id: string, expected: number, body: { code: string } & Dated, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.programme.code_changed' }, meta, now, async (tx, p) => {
      if (!p.codeLockedAt) throw problem(409, 'catalogue.programme.code_not_locked', 'This code isn’t locked yet. Edit the programme to correct it.');
      const code = this.code(body.code);
      if (code === null) throw problem(422, 'catalogue.programme.code_required', 'A programme with a locked code keeps one.');
      if (code === p.code) throw problem(422, 'catalogue.programme.same_code', 'The programme already has that code.');
      await this.reserve(tx, tenant.tenantId, code, p.id);
      await tx.programme.update({ where: { id: p.id }, data: { code }, select: { id: true } });
    });
  }

  async setParticipants(tenant: TenantContext, actor: Actor, id: string, expected: number, body: { unitIds: string[] } & Dated, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.programme.participants_changed' }, meta, now, async (tx, p) => {
      const units = await holdUnits(tx, body.unitIds);
      check(participantsProblem(p.ownerId, units, new Set(p.participants.map((x) => x.unitId))));
      await tx.programmeParticipant.deleteMany({ where: { programmeId: p.id } });
      await tx.programmeParticipant.createMany({ data: units.map((u) => ({ tenantId: tenant.tenantId, programmeId: p.id, unitId: u.id })) });
    });
  }

  async setEntryRoutes(
    tenant: TenantContext,
    actor: Actor,
    id: string,
    expected: number,
    body: { routes: { entryModeId: string; entryLevel: number; durationSemesters?: number | undefined }[] } & Dated,
    meta: SessionMeta,
    now = new Date(),
  ) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.programme.entry_routes_changed' }, meta, now, async (tx, p) => {
      const routes = body.routes.map((r) => ({
        entryModeId: idOf(r.entryModeId),
        entryLevel: r.entryLevel,
        durationSemesters: r.durationSemesters ?? suggestedRouteDuration(p.normalSemesters, r.entryLevel),
      }));
      await this.checkRoutes(tx, p, routes, p.qualification.family, p.normalSemesters);
      await tx.programmeEntryRoute.deleteMany({ where: { programmeId: p.id } });
      await tx.programmeEntryRoute.createMany({ data: routes.map((r) => ({ tenantId: tenant.tenantId, programmeId: p.id, ...r })) });
    });
  }

  /** Q12: the whole list, in order. One the programme has that isn't listed is archived, never deleted. */
  async setOptions(tenant: TenantContext, actor: Actor, id: string, expected: number, body: { options: OptionBody[] } & Dated, meta: SessionMeta, now = new Date()) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.programme.options_changed' }, meta, now, async (tx, p) => {
      const planned = body.options.map((b) => planOption(p, b));
      const listed = new Set(planned.flatMap((x) => (x.cur ? [x.cur.id] : [])));
      const leftOut = p.options.filter((o) => !listed.has(o.id));
      const identities = [...planned, ...leftOut].map(optionIdentity);
      if (listed.size !== planned.filter((x) => x.cur).length || new Set(identities).size !== identities.length) {
        throw optionRepeated();
      }
      await this.checkSubjects(tx, planned);
      // The index on names checks each row as it's written, so a name one option gives up and another takes is freed first.
      for (const x of planned) {
        if (x.cur && x.cur.name !== null && x.cur.name !== x.name) await tx.programmeOption.update({ where: { id: x.cur.id }, data: { name: x.cur.id }, select: { id: true } });
      }
      for (const [sortOrder, x] of planned.entries()) {
        const data = { name: x.name, code: x.code, status: x.status, sortOrder };
        if (x.cur) await tx.programmeOption.update({ where: { id: x.cur.id }, data, select: { id: true } });
        else {
          const combination = { firstSubjectId: x.firstSubjectId, secondSubjectId: x.secondSubjectId, doubleMajor: x.doubleMajor };
          await tx.programmeOption.create({ data: { tenantId: tenant.tenantId, programmeId: p.id, ...data, ...combination }, select: { id: true } });
        }
      }
      for (const [i, o] of leftOut.entries()) await tx.programmeOption.update({ where: { id: o.id }, data: { status: 'ARCHIVED', sortOrder: planned.length + i }, select: { id: true } });
    });
  }

  /** Q13: the HND programmes an ND programme may lead to. A link admits, promotes and enrols no one. */
  async setProgressions(
    tenant: TenantContext,
    actor: Actor,
    id: string,
    expected: number,
    body: { leadsTo: { programmeId: string; conditions?: string | null | undefined }[] } & Dated,
    meta: SessionMeta,
    now = new Date(),
  ) {
    return this.change(tenant, actor, id, expected, { ...body, action: 'catalogue.programme.progressions_changed' }, meta, now, async (tx, p) => {
      const wanted = body.leadsTo.map((l) => idOf(l.programmeId));
      if (wanted.some((x) => !UUID.test(x))) throw notFound('catalogue.programme_not_found');
      if (new Set(wanted).size !== wanted.length) throw problem(422, 'catalogue.programme.progression_repeated', 'A programme is listed twice.');
      // Only an ND programme goes further, so locks run from ND to HND and never wait in a circle.
      if (wanted.length > 0 && p.qualification.family !== 'nd') check(progressionProblem({ id: p.id, family: p.qualification.family }, { id: '', family: 'hnd' }));
      // Held against a correction of their award meanwhile.
      if (wanted.length > 0) await tx.$queryRaw`SELECT 1 FROM programme WHERE id = ANY (${wanted}::uuid[]) ORDER BY id FOR SHARE`;
      const found = await tx.programme.findMany({ where: { id: { in: wanted } }, select: { id: true, status: true, qualification: { select: { family: true } } } });
      const targets = new Map(found.map((t) => [t.id, t]));
      const kept = new Set(p.leadsTo.map((l) => l.toProgrammeId));
      for (const w of wanted) {
        const t = targets.get(w);
        if (!t) throw notFound('catalogue.programme_not_found');
        check(progressionProblem({ id: p.id, family: p.qualification.family }, { id: t.id, family: t.qualification.family }));
        if (t.status === 'CLOSED' && !kept.has(t.id)) throw problem(422, 'catalogue.programme.progression_closed', 'One of those programmes is closed.');
      }
      await tx.programmeProgression.deleteMany({ where: { fromProgrammeId: p.id } });
      await tx.programmeProgression.createMany({
        data: body.leadsTo.map((l) => ({ tenantId: tenant.tenantId, fromProgrammeId: p.id, toProgrammeId: idOf(l.programmeId), conditions: l.conditions || null })),
      });
    });
  }

  // ─── The shared frame, and helpers

  /**
   * One change to one programme: the lists held, the row locked, the permission decided on it as loaded, its version and
   * its date checked, `write` run, then the change row with the state after it and the audit of what differs. A write
   * that changes nothing records nothing.
   */
  private async change(
    tenant: TenantContext,
    actor: Actor,
    id: string,
    expected: number,
    w: Write,
    meta: SessionMeta,
    now: Date,
    write: (tx: TenantTx, p: LoadedProgramme, effectiveOn: string) => Promise<void>,
  ) {
    if (!UUID.test(id)) throw notFound();
    try {
      return await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        await lockListsShared(tx, tenant.tenantId);
        await tx.$queryRaw`SELECT 1 FROM programme WHERE id = ${id}::uuid FOR UPDATE`;
        const p = await this.find(tx, id);
        enforceOn(actor, 'catalogue.programme.manage', programme(p));
        if (p.version !== expected) throw stale();
        if (p.status === 'CLOSED' && !w.evenClosed) throw problem(422, 'catalogue.programme.closed', 'This programme is closed. Plan it again before changing it.');
        const last = await tx.programmeChange.findFirstOrThrow({ where: { programmeId: p.id }, orderBy: [{ effectiveFrom: 'desc' }, { seq: 'desc' }], select: { effectiveFrom: true } });
        const day = effectiveDay(w.effectiveFrom, now, dayOf(last.effectiveFrom));
        await write(tx, p, day);
        const after = stateOf(await this.find(tx, id));
        const d = difference(stateOf(p), after, p.codeLockedAt !== null);
        if (d.kinds.length > 0) {
          await tx.programme.update({ where: { id: p.id }, data: { version: { increment: 1 } }, select: { id: true } });
          await this.record(tx, tenant.tenantId, p.id, after, d.kinds, day, actor.userId, w.reason ?? null);
          await this.audit.write(tx, tenant.tenantId, {
            actorType: 'USER',
            actorId: actor.userId,
            action: w.action,
            entityType: 'programme',
            entityId: p.id,
            before: d.before,
            after: { ...d.after, effectiveFrom: day },
            reason: w.reason ?? null,
            ...SessionService.auditMeta(meta),
          });
        }
        return this.toView(tx, actor, await this.find(tx, id), null, now);
      });
    } catch (err) {
      throw conflict(err);
    }
  }

  private async record(tx: TenantTx, tenantId: string, programmeId: string, state: ProgrammeState, kinds: readonly ProgrammeChangeKind[], day: string, actorId: string, reason: string | null): Promise<void> {
    await tx.programmeChange.create({ data: { tenantId, programmeId, kinds: [...kinds], ...changeData(state), effectiveFrom: calendarDay(day), actorId, reason }, select: { id: true } });
  }

  private async find(tx: TenantTx, id: string): Promise<LoadedProgramme> {
    const p = UUID.test(id) ? await loadProgramme(tx, id) : null;
    if (!p) throw notFound();
    return p;
  }

  private async qualification(tx: TenantTx, id: string): Promise<LoadedProgramme['qualification']> {
    const q = UUID.test(id) ? await tx.qualification.findUnique({ where: { id }, select: QUALIFICATION_RULES }) : null;
    if (!q) throw notFound('catalogue.qualification_not_found');
    return q;
  }

  /** Q6: as typed, normalised; refused if it isn't a code. */
  private code(raw: string | null | undefined): string | null {
    const code = normaliseProgrammeCode(raw);
    if (code !== null) check(programmeCodeProblem(code));
    return code;
  }

  /** Q6: the code is free, or the programme's own; never another's, current or former. */
  private async reserve(tx: TenantTx, tenantId: string, code: string, programmeId: string): Promise<void> {
    const held = await tx.programmeCode.findUnique({ where: { tenantId_code: { tenantId, code } }, select: { programmeId: true } });
    if (held && held.programmeId !== programmeId) throw codeTaken();
    if (!held) await tx.programmeCode.create({ data: { tenantId, code, programmeId }, select: { id: true } });
  }

  /** Q5: checked here for the words, as the partial unique index compares; the index holds it against a race. */
  private async refuseDuplicate(tx: TenantTx, self: string | null, p: { qualificationId: string; name: string; studyMode: StudyMode }): Promise<void> {
    const same = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM programme
      WHERE qualification_id = ${p.qualificationId}::uuid AND study_mode = ${p.studyMode}::"StudyMode" AND lower(name) = lower(${p.name}) AND status <> 'CLOSED'`;
    if (same.some((x) => x.id !== self)) throw duplicate();
  }

  private async checkRoutes(tx: TenantTx, p: Pick<LoadedProgramme, 'routes' | 'status'>, routes: readonly EntryRoute[], family: string, normal: number): Promise<void> {
    const ids = [...new Set(routes.map((r) => r.entryModeId))].filter((x) => UUID.test(x));
    const modes = await tx.entryMode.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, families: true, status: true } });
    const kept = new Set(p.routes.map((r) => r.entryModeId));
    check(entryRoutesProblem({ routes, modes: new Map(modes.map((m) => [m.id, m])), kept, family: family as QualificationFamily, normal, status: p.status }));
  }

  /**
   * A programme is one award studied one way (Q5), so a mistyped one is corrected only until it has been in use, and only
   * if what it already holds still fits: its options, its links and its accreditation records are of the old award.
   */
  private async checkAwardCorrection(tx: TenantTx, p: LoadedProgramme, family: string): Promise<void> {
    if ((await tx.programmeChange.count({ where: { programmeId: p.id, status: { in: ['ACTIVE', 'PHASING_OUT'] } } })) > 0) {
      throw problem(422, 'catalogue.programme.award_fixed', 'This programme has been active, so its qualification and study mode can’t change. Set up another programme.');
    }
    const records = await tx.accreditationRecord.count({ where: { programmeId: p.id, voidedAt: null } });
    const links = p.leadsTo.length + (await tx.programmeProgression.count({ where: { toProgrammeId: p.id } }));
    if (records > 0 || (family !== p.qualification.family && links + p.options.length > 0)) {
      throw problem(422, 'catalogue.programme.award_parts', 'It already has options, links or accreditation records of its present qualification. Set up another programme.');
    }
  }

  private async checkSubjects(tx: TenantTx, options: readonly { firstSubjectId: string | null; secondSubjectId: string | null; opens: boolean }[]): Promise<void> {
    const named = options.flatMap((o) => [o.firstSubjectId, o.secondSubjectId].flatMap((id) => (id === null ? [] : [{ id, opens: o.opens }])));
    if (named.some((s) => !UUID.test(s.id))) throw notFound('catalogue.subject_not_found');
    const subjects = new Map((await tx.teachingSubject.findMany({ where: { id: { in: named.map((s) => s.id) } }, select: { id: true, status: true } })).map((s) => [s.id, s.status]));
    if (named.some((s) => !subjects.has(s.id))) throw notFound('catalogue.subject_not_found');
    // An archived subject keeps the combinations it's in, and is in nothing new.
    if (named.some((s) => s.opens && subjects.get(s.id) !== 'ACTIVE')) throw problem(422, 'catalogue.programme.subject_archived', 'One of those subjects is archived. Choose another.');
  }

  private async toView(tx: TenantTx, actor: Actor, p: LoadedProgramme, asAt: string | null, now: Date) {
    const context = programme(p);
    const first = await tx.programmeChange.findFirstOrThrow({ where: { programmeId: p.id }, orderBy: [{ effectiveFrom: 'asc' }, { seq: 'asc' }], select: CHANGE_SELECT });
    const upTo = asAt === null ? {} : { effectiveFrom: { lte: calendarDay(asAt) } };
    const last = await tx.programmeChange.findFirst({ where: { programmeId: p.id, ...upTo }, orderBy: [{ effectiveFrom: 'desc' }, { seq: 'desc' }], select: CHANGE_SELECT });
    if (!last) throw problem(404, 'catalogue.programme.not_yet', 'The programme hadn’t been set up by that day.');
    const [facts] = await factsOf(tx, [asAt === null ? stateOf(p) : stateOfChange(last)]);
    if (!facts) throw notFound();
    const suggested = p.code === null ? suggestProgrammeCode(p.qualification.abbreviation, p.owner.code) : null;
    const free = suggested !== null && (await tx.programmeCode.count({ where: { code: suggested } })) === 0;
    const records = holds(actor, 'catalogue.accreditation.view', context) ? await tx.accreditationRecord.findMany({ where: { programmeId: p.id, voidedAt: null }, select: STANDING_SELECT }) : null;
    const ledFrom = await tx.programmeProgression.findMany({ where: { toProgrammeId: p.id }, orderBy: { id: 'asc' }, select: { from: { select: { id: true, code: true, name: true } } } });
    return {
      id: p.id,
      ...facts,
      asAt,
      ledFrom: ledFrom.map((l) => l.from),
      codeLocked: p.codeLockedAt !== null,
      suggestedCode: free ? suggested : null,
      // Its standing on the day it's read as at, with the regulators its award has today.
      accreditation: records === null ? null : standings(records, p.qualification.regulators, asAt ?? lagosToday(now)),
      createdOn: dayOf(first.effectiveFrom),
      lastChangedOn: dayOf(last.effectiveFrom),
      version: p.version,
      moves: asAt === null ? [...programmeMoves(p.status)] : [],
      can: { manage: holds(actor, 'catalogue.programme.manage', context), accredit: holds(actor, 'catalogue.accreditation.manage', context) },
    };
  }
}

/** One option as asked for, against the one it changes: what's left out stays as it is. */
function planOption(p: LoadedProgramme, b: OptionBody) {
  const wanted = b.id === undefined ? null : idOf(b.id);
  const cur = p.options.find((o) => o.id === wanted) ?? null;
  if (wanted !== null && cur === null) throw notFound('catalogue.option_not_found');
  const subject = (given: string | null | undefined, now: string | null) => (given === undefined ? now : given === null ? null : idOf(given));
  const o = {
    name: b.name === undefined ? (cur?.name ?? null) : b.name,
    firstSubjectId: subject(b.firstSubjectId, cur?.firstSubjectId ?? null),
    secondSubjectId: subject(b.secondSubjectId, cur?.secondSubjectId ?? null),
    doubleMajor: b.doubleMajor ?? cur?.doubleMajor ?? false,
  };
  check(optionProblem(p.qualification.family as QualificationFamily, o));
  if (cur && (o.firstSubjectId !== cur.firstSubjectId || o.secondSubjectId !== cur.secondSubjectId || o.doubleMajor !== cur.doubleMajor)) {
    throw problem(422, 'catalogue.programme.combination_fixed', 'A combination keeps its subjects. Archive it and add another.');
  }
  const code = b.code === undefined ? (cur?.code ?? null) : b.code === null ? null : b.code.trim().toUpperCase() || null;
  if (code !== null && !/^[A-Z0-9]{1,12}$/.test(code)) throw problem(422, 'catalogue.programme.option_code_invalid', 'An option’s code is up to 12 letters and digits.');
  const status = b.status ?? cur?.status ?? ('ACTIVE' as const);
  return { cur, ...o, code, status, opens: status === 'ACTIVE' && cur?.status !== 'ACTIVE' };
}

/** The database's last word on a race, in the API's words. */
function conflict(err: unknown): unknown {
  const index = brokenIndex(err);
  if (index === 'programme_one_open_key') return duplicate();
  if (index === 'programme_code_tenant_id_code_key' || index === 'programme_tenant_id_code_key') return codeTaken();
  return index?.startsWith('programme_option_') ? optionRepeated() : err;
}
