// Spec 0047 Q14, Q24 (T47): accreditation records, scoped as a programme is: the institution's own need an institution-wide
// grant. A record is never edited (a trigger and the app's grants hold it too): a mistake is voided once, with a reason,
// and entered again. Nothing here stores whether anything is accredited.
import { Injectable } from '@nestjs/common';
import { calendarDay, type TenantTx } from '@univarse/db';
import { accreditationProblem, lagosToday, REGULATOR_KEYS, type AccreditationDecision, type RegulatorKey } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { decodeCursor, encodeCursor } from '../../shared/http/cursor.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { enforceOn } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { holds, INSTITUTION, programme, programmeGrants, scopeRoots, type ResourceContext } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { STANDING_SELECT, standings } from './accreditation-standing.js';
import { brokenIndex, dayOf, dayOrNull, lockListsShared, notFound, problem, refuse, UUID } from './catalogue-support.js';

const SELECT = {
  ...STANDING_SELECT,
  reference: true,
  reviewOn: true,
  conditions: true,
  createdAt: true,
  recordedById: true,
  voidedById: true,
  voidReason: true,
  programme: { select: { id: true, code: true, name: true, owner: { select: { path: true } } } },
} as const;
const load = (tx: TenantTx, id: string) => tx.accreditationRecord.findUnique({ where: { id }, select: SELECT });
type Loaded = NonNullable<Awaited<ReturnType<typeof load>>>;

export interface RecordAccreditation {
  programmeId: string | null;
  regulator: RegulatorKey;
  decision: AccreditationDecision;
  decidedOn: string;
  reference?: string | null | undefined;
  validFrom?: string | null | undefined;
  validTo?: string | null | undefined;
  reviewOn?: string | null | undefined;
  conditions?: string | null | undefined;
}

const contextOf = (r: Pick<Loaded, 'programme'>): ResourceContext => (r.programme === null ? INSTITUTION : programme(r.programme));
const date = (d: string | null) => (d === null ? null : calendarDay(d));

@Injectable()
export class AccreditationService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
  ) {}

  async list(
    tenant: TenantContext,
    actor: Actor,
    q: { programmeId?: string | undefined; institution?: 'true' | 'false' | undefined; includeVoided?: 'true' | 'false' | undefined; cursor?: string | undefined; limit?: number | undefined },
    now = new Date(),
  ) {
    const limit = q.limit ?? 50;
    const after = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (q.cursor !== undefined && after === null) throw problem(400, 'request.invalid', 'That cursor isn’t one of ours.');
    const roots = scopeRoots(actor, 'catalogue.accreditation.view');
    const everything = roots === 'all';
    // docs/06 §6: the scope is in the query. A unit grant covers the programmes its units own; a programme grant, its own.
    const scope = everything
      ? {}
      : { programme: { OR: [...roots.map((id) => ({ owner: { path: { contains: `/${id}/` } } })), { id: { in: [...programmeGrants(actor, 'catalogue.accreditation.view')] } }] } };
    const about = q.programmeId !== undefined ? { programmeId: UUID.test(q.programmeId) ? q.programmeId : { in: [] } } : q.institution === 'true' ? { programmeId: null } : {};
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const rows = await tx.accreditationRecord.findMany({
        where: { AND: [scope, about, q.includeVoided === 'true' ? {} : { voidedAt: null }, after ? { id: { lt: after } } : {}] },
        orderBy: { id: 'desc' },
        take: limit + 1,
        select: SELECT,
      });
      const page = rows.slice(0, limit);
      return {
        data: await this.toRows(tx, actor, page),
        page: { nextCursor: rows.length > limit ? encodeCursor(page.at(-1)?.id ?? '') : null, limit, hasMore: rows.length > limit },
        institution: everything ? await this.institutionStandings(tx, lagosToday(now)) : null,
      };
    });
  }

  /** One programme's records, voided ones included, and where they leave it today. Out of scope is 404 (Q24). */
  async ofProgramme(tenant: TenantContext, actor: Actor, id: string, now = new Date()) {
    if (!UUID.test(id)) throw notFound();
    const today = lagosToday(now);
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const p = await tx.programme.findUnique({ where: { id }, select: { id: true, owner: { select: { path: true } }, qualification: { select: { regulators: true } } } });
      if (!p) throw notFound();
      enforceOn(actor, 'catalogue.accreditation.view', programme(p));
      const rows = await tx.accreditationRecord.findMany({ where: { programmeId: p.id }, orderBy: [{ decidedOn: 'desc' }, { id: 'desc' }], select: SELECT });
      return {
        today,
        standings: standings(rows, p.qualification.regulators, today),
        data: await this.toRows(tx, actor, rows),
        canManage: holds(actor, 'catalogue.accreditation.manage', programme(p)),
      };
    });
  }

  async record(tenant: TenantContext, actor: Actor, body: RecordAccreditation, creationKey: string, meta: SessionMeta, now = new Date()) {
    const { tenantId } = tenant;
    const replay = async (tx: TenantTx) => {
      const r = await tx.accreditationRecord.findUnique({ where: { tenantId_creationKey: { tenantId, creationKey } }, select: SELECT });
      if (!r) return null;
      if (r.recordedById !== actor.userId) throw problem(409, 'catalogue.key_reused', 'Idempotency key reused');
      enforceOn(actor, 'catalogue.accreditation.view', contextOf(r));
      return { row: await this.toRow(tx, actor, r), replayed: true };
    };
    try {
      return await this.shards.tx(tenant.shardId, tenantId, async (tx) => {
        const before = await replay(tx);
        if (before) return before;
        // The qualification's regulators are read under the lists' shared lock, and the programme's award can't be corrected
        // while its row is held.
        await lockListsShared(tx, tenantId);
        const about = await this.about(tx, actor, body.programmeId);
        const dates = { decidedOn: body.decidedOn, validFrom: body.validFrom ?? null, validTo: body.validTo ?? null, reviewOn: body.reviewOn ?? null };
        const p = accreditationProblem({ regulator: body.regulator, allowedRegulators: about.regulators, decision: body.decision, ...dates, today: lagosToday(now) });
        if (p) throw refuse(p);
        const r = await tx.accreditationRecord.create({
          data: {
            tenantId,
            programmeId: about.programmeId,
            regulator: body.regulator,
            decision: body.decision,
            decidedOn: calendarDay(dates.decidedOn),
            validFrom: date(dates.validFrom),
            validTo: date(dates.validTo),
            reviewOn: date(dates.reviewOn),
            reference: body.reference || null,
            conditions: body.conditions || null,
            creationKey,
            recordedById: actor.userId,
          },
          select: SELECT,
        });
        await this.audit.write(tx, tenantId, {
          actorType: 'USER',
          actorId: actor.userId,
          action: 'catalogue.accreditation.recorded',
          entityType: 'accreditation_record',
          entityId: r.id,
          after: { programmeId: about.programmeId, regulator: body.regulator, decision: body.decision, reference: r.reference, conditions: r.conditions, ...dates },
          ...SessionService.auditMeta(meta),
        });
        return { row: await this.toRow(tx, actor, r), replayed: false };
      });
    } catch (err) {
      if (brokenIndex(err) !== 'accreditation_record_tenant_id_creation_key_key') throw err;
      const won = await this.shards.tx(tenant.shardId, tenantId, replay);
      if (!won) throw err;
      return won;
    }
  }

  /** Q14: once, with a reason. The record stays, and no longer counts. */
  async void(tenant: TenantContext, actor: Actor, id: string, reason: string, meta: SessionMeta, now = new Date()) {
    if (!UUID.test(id)) throw notFound();
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM accreditation_record WHERE id = ${id}::uuid FOR UPDATE`;
      const r = await load(tx, id);
      if (!r) throw notFound();
      enforceOn(actor, 'catalogue.accreditation.manage', contextOf(r));
      if (r.voidedAt !== null) throw problem(409, 'catalogue.accreditation.voided', 'That record has already been voided.');
      const voided = await tx.accreditationRecord.update({ where: { id: r.id }, data: { voidedAt: now, voidedById: actor.userId, voidReason: reason }, select: SELECT });
      await this.audit.write(tx, tenant.tenantId, {
        actorType: 'USER',
        actorId: actor.userId,
        action: 'catalogue.accreditation.voided',
        entityType: 'accreditation_record',
        entityId: r.id,
        before: { voided: false },
        after: { voided: true, programmeId: r.programmeId, regulator: r.regulator, decision: r.decision, decidedOn: dayOf(r.decidedOn) },
        reason,
        ...SessionService.auditMeta(meta),
      });
      return this.toRow(tx, actor, voided);
    });
  }

  /** What a record is about, decided for this person, with the regulators that may accredit it. */
  private async about(tx: TenantTx, actor: Actor, programmeId: string | null): Promise<{ programmeId: string | null; regulators: readonly string[] }> {
    if (programmeId === null) {
      enforceOn(actor, 'catalogue.accreditation.manage', INSTITUTION);
      return { programmeId: null, regulators: await this.institutionRegulators(tx) };
    }
    if (!UUID.test(programmeId)) throw notFound('catalogue.programme_not_found');
    await tx.$queryRaw`SELECT 1 FROM programme WHERE id = ${programmeId}::uuid FOR SHARE`;
    const p = await tx.programme.findUnique({ where: { id: programmeId }, select: { id: true, owner: { select: { path: true } }, qualification: { select: { regulators: true } } } });
    if (!p) throw notFound('catalogue.programme_not_found');
    enforceOn(actor, 'catalogue.accreditation.manage', programme(p), 'catalogue.programme_not_found');
    return { programmeId: p.id, regulators: p.qualification.regulators };
  }

  /** With each of its regulators, and any other a record of its own still names. */
  private async institutionStandings(tx: TenantTx, today: string) {
    const records = await tx.accreditationRecord.findMany({ where: { programmeId: null, voidedAt: null }, select: STANDING_SELECT });
    const regulators = new Set<string>([...(await this.institutionRegulators(tx)), ...records.map((r) => r.regulator)]);
    return standings(
      records,
      REGULATOR_KEYS.filter((r) => regulators.has(r)),
      today,
    );
  }

  /** The institution's own regulators: every one that accredits a qualification it has. */
  private async institutionRegulators(tx: TenantTx): Promise<RegulatorKey[]> {
    const has = new Set((await tx.qualification.findMany({ select: { regulators: true } })).flatMap((q) => q.regulators));
    return REGULATOR_KEYS.filter((r) => has.has(r));
  }

  private async toRow(tx: TenantTx, actor: Actor, r: Loaded) {
    const [row] = await this.toRows(tx, actor, [r]);
    if (!row) throw notFound();
    return row;
  }

  /** Q24: who recorded or voided one, and why, only for those who may record one there. */
  private async toRows(tx: TenantTx, actor: Actor, rows: readonly Loaded[]) {
    const detailed = new Set(rows.filter((r) => holds(actor, 'catalogue.accreditation.manage', contextOf(r))).map((r) => r.id));
    const ids = rows.filter((r) => detailed.has(r.id)).flatMap((r) => [r.recordedById, r.voidedById].filter((x): x is string => x !== null));
    const people = new Map((await tx.userAccount.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } })).map((u) => [u.id, u]));
    const person = (id: string | null) => (id === null ? null : (people.get(id) ?? null));
    return rows.map((r) => ({
      id: r.id,
      programme: r.programme === null ? null : { id: r.programme.id, code: r.programme.code, name: r.programme.name },
      regulator: r.regulator as RegulatorKey,
      decision: r.decision,
      decidedOn: dayOf(r.decidedOn),
      reference: r.reference,
      validFrom: dayOrNull(r.validFrom),
      validTo: dayOrNull(r.validTo),
      reviewOn: dayOrNull(r.reviewOn),
      conditions: r.conditions,
      recordedAt: r.createdAt.toISOString(),
      voidedAt: r.voidedAt?.toISOString() ?? null,
      recordedBy: detailed.has(r.id) ? person(r.recordedById) : null,
      voidedBy: detailed.has(r.id) ? person(r.voidedById) : null,
      voidReason: detailed.has(r.id) ? r.voidReason : null,
    }));
  }
}
