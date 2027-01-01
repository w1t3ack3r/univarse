// Spec 0051 Q3 to Q5, Q16 to Q19: an institution's training sandbox, from the console. It records the request (a tenant of
// its own kind, its job and its audit, in one transaction) and the worker builds it, as it does an institution (spec
// 0034). The institution is the path's, its row locked: what's copied, its type, its products and its address all come
// from that row, never from the request (T53). "Replace" is a close and then a new one, at the next address (Q18).
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ALWAYS_ON, type PlatformCreateSandbox, type PlatformSandbox, type PlatformSandboxes } from '@univarse/contracts';
import { sealInvite, type KeyProvider } from '@univarse/crypto';
import type { PlatformClient } from '@univarse/db';
import { isTemplateId, maskEmail, mayHaveSandbox, nextSandboxSlug, sandboxName, sandboxOpen, TEMPLATES, templateForType, templateRef, TRAINING_NUMBER_PREFIX, type TenantKindName, type TenantStatusName, type TenantTypeName } from '@univarse/domain';
import { ProblemError } from '../../shared/errors/problem.js';
import { platformAudit } from '../identity/audit.js';
import type { PlatformActor, PlatformTx, RequestMeta } from '../identity/types.js';
import { CONSOLE_DB } from '../platform-config.js';
import { keyReused } from '../provisioning/idempotency-key.js';
import { noPoolRoom, pickPool, placementOn, provisioningUnavailable, uniqueOn } from '../provisioning/placement.js';
import { PlatformProvisioning, PROVISIONING_KEYS } from '../provisioning/provisioning.service.js';
import { institutionOnly } from './sandbox-guard.js';

const notFound = () => new ProblemError(404, 'resource.not_found', 'Not found');
const alreadyOpen = () => new ProblemError(409, 'tenant.sandbox_open', 'It has a training sandbox already');
/** As the contract's names for an institution. */
const LEGAL_NAME_MAX = 200;
const SHORT_NAME_MAX = 40;
const MADE_UP_NUMBER = new RegExp(`^${TRAINING_NUMBER_PREFIX}[0-9]+$`, 'i');
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

interface Institution {
  readonly id: string;
  readonly slug: string;
  readonly legalName: string;
  readonly shortName: string;
  readonly type: TenantTypeName;
  readonly ownership: string;
  readonly status: TenantStatusName;
  readonly kind: TenantKindName;
  readonly template: string | null;
}

@Injectable()
export class PlatformSandboxesService {
  constructor(
    @Inject(CONSOLE_DB) private readonly db: PlatformClient,
    @Inject(PROVISIONING_KEYS) private readonly keys: KeyProvider | null,
    private readonly provisioning: PlatformProvisioning,
  ) {}

  /** Q4. A repeated key from the same member returns the first answer, whatever the body, as creating an institution does. */
  async create(actor: PlatformActor, institutionId: string, idempotencyKey: string, body: PlatformCreateSandbox, meta: RequestMeta): Promise<{ tenantId: string; jobId: string; replayed: boolean }> {
    const replay = await this.replay(actor.userId, idempotencyKey, institutionId);
    if (replay) return { ...replay, replayed: true };
    if (!this.keys) throw provisioningUnavailable();
    // The made-up staff are numbered this way: a real administrator would take one's place.
    if (MADE_UP_NUMBER.test(body.admin.username)) {
      const message = 'Kept for the made-up staff';
      throw Object.assign(new ProblemError(422, 'tenant.sandbox_username', message), { errors: [{ path: 'admin.username', code: 'sandbox_username', message }] });
    }
    // Asked for before the pool, so a wrong request is refused for what's wrong with it.
    const asked = await this.db.tenant.findUnique({ where: { id: institutionId }, select: { kind: true, status: true } });
    if (!asked) throw notFound();
    this.allowed(asked);

    // Q5: always a shared pool, whatever its institution has.
    const shardId = await pickPool(this.db);
    const tenantId = randomUUID();
    // Sealed before the transaction: a Vault call never holds a database transaction open.
    const inviteEnc = await sealInvite(this.keys, tenantId, body.admin);
    try {
      return await this.db.$transaction(async (tx) => {
        const i = await this.lock(tx, institutionId);
        // The same request sent twice at once: the first finished while this one waited for the row, so it has its answer.
        const first = await this.replay(actor.userId, idempotencyKey, institutionId, tx);
        if (first) return { ...first, replayed: true };
        this.allowed(i);
        const earlier = await tx.tenant.findMany({ where: { slug: { startsWith: `${i.slug}-training` } }, select: { slug: true, status: true, sandboxOf: true } });
        if (earlier.some((t) => t.sandboxOf === i.id && sandboxOpen(t.status))) throw alreadyOpen();
        const slug = nextSandboxSlug(i.slug, earlier.map((t) => t.slug));
        const id = i.template?.split('@')[0] ?? '';
        const template = TEMPLATES[isTemplateId(id) ? id : templateForType(i.type)];
        const entitled = await tx.tenantProduct.findMany({ where: { tenantId: i.id, entitled: true }, select: { product: true } });
        const products = [...new Set<string>([...ALWAYS_ON, ...entitled.map((p) => p.product)])].sort();
        // The granted columns only, as creating an institution: its status and version are the database's defaults.
        await tx.$executeRaw`
          INSERT INTO tenant (id, slug, legal_name, short_name, type, ownership, shard_id, template, kind, sandbox_of, updated_at)
          VALUES (${tenantId}::uuid, ${slug}, ${sandboxName(i.legalName, LEGAL_NAME_MAX)}, ${sandboxName(i.shortName, SHORT_NAME_MAX)}, ${i.type}::"TenantType",
                  ${i.ownership}::"TenantOwnership", ${shardId}::uuid, ${templateRef(template)}, 'SANDBOX'::"TenantKind", ${i.id}::uuid, now())`;
        await tx.$executeRaw`INSERT INTO tenant_sandbox (tenant_id) VALUES (${tenantId}::uuid)`;
        const [job] = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO provisioning_job (tenant_id, template, template_version, products, requested_by, idempotency_key, invite_enc, invite_masked, updated_at)
          VALUES (${tenantId}::uuid, ${template.id}, ${template.version}, ${products}::text[], ${actor.userId}::uuid, ${idempotencyKey}::uuid,
                  ${inviteEnc}, ${maskEmail(body.admin.email)}, now())
          RETURNING id::text`;
        if (!job) throw new Error('provisioning_job insert returned nothing');
        await platformAudit(tx, { actorId: actor.userId, tenantId, action: 'platform.tenant.sandbox_requested', metadata: { institutionId: i.id, slug, jobId: job.id, shardId } }, meta);
        return { tenantId, jobId: job.id, replayed: false };
      });
    } catch (err) {
      if (err instanceof ProblemError) throw err;
      const placement = placementOn(err);
      if (placement === 'full') throw noPoolRoom();
      if (placement === 'not_open') throw provisioningUnavailable('No active shard');
      const on = uniqueOn(err);
      if (on === 'open_sandbox') throw alreadyOpen();
      if (on === 'idempotency') {
        const again = await this.replay(actor.userId, idempotencyKey, institutionId);
        if (again) return { ...again, replayed: true };
      }
      throw err;
    }
  }

  /** Q16: the institution's sandbox as its page shows it: the open one in full, and the closed ones still to purge. */
  async view(institutionId: string): Promise<PlatformSandboxes> {
    const i = await this.db.tenant.findUnique({ where: { id: institutionId }, select: { kind: true, status: true } });
    if (!i) throw notFound();
    institutionOnly(i);
    const all = await this.db.tenant.findMany({
      where: { sandboxOf: institutionId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        slug: true,
        status: true,
        createdAt: true,
        purgedAt: true,
        domains: { where: { kind: 'SUBDOMAIN' }, select: { hostname: true }, take: 1 },
        sandbox: { select: { copied: true, copiedAt: true, closedAt: true, sessionsEndedAt: true, closer: { select: { id: true, displayName: true } } } },
        onboarding: { select: { peopleSignedIn: true, adminSignedInAt: true, otherSignedInAt: true } },
      },
    });
    const open = all.find((t) => sandboxOpen(t.status));
    const current: PlatformSandbox | null = open
      ? {
          id: open.id,
          slug: open.slug,
          hostname: open.domains[0]?.hostname ?? null,
          status: open.status,
          createdAt: open.createdAt.toISOString(),
          copied: (open.sandbox?.copied as Record<string, number> | null | undefined) ?? null,
          copiedAt: iso(open.sandbox?.copiedAt),
          peopleSignedIn: open.onboarding?.peopleSignedIn ?? 0,
          adminSignedInAt: iso(open.onboarding?.adminSignedInAt),
          otherSignedInAt: iso(open.onboarding?.otherSignedInAt),
          provisioning: await this.provisioning.view(open.id),
        }
      : null;
    return {
      mayCreate: mayHaveSandbox(i) && !open,
      current,
      closed: all
        .filter((t) => !sandboxOpen(t.status))
        .map((t) => ({
          id: t.id,
          slug: t.slug,
          closedAt: iso(t.sandbox?.closedAt),
          closedBy: t.sandbox?.closer ? { id: t.sandbox.closer.id, name: t.sandbox.closer.displayName } : null,
          sessionsEndedAt: iso(t.sandbox?.sessionsEndedAt),
          purgedAt: iso(t.purgedAt),
        })),
    };
  }

  /**
   * Q18, Q19: one person closes it at once, naming the one they're looking at. Its sessions are the worker's to end. One
   * still being built may be closed too: its next step finds it closed and stops.
   */
  async close(actor: PlatformActor, institutionId: string, sandboxId: string, meta: RequestMeta, now = new Date()): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const i = await this.lock(tx, institutionId);
      institutionOnly(i);
      const s = await tx.tenant.findFirst({ where: { id: sandboxId, sandboxOf: i.id }, select: { id: true, status: true } });
      if (!s) throw notFound();
      if (!sandboxOpen(s.status)) throw new ProblemError(409, 'tenant.sandbox_closed', 'Closed already');
      const n = await tx.tenant.updateMany({ where: { id: s.id, status: { notIn: ['ARCHIVED', 'PURGED'] } }, data: { status: 'ARCHIVED' } });
      if (n.count !== 1) throw new ProblemError(409, 'tenant.sandbox_closed', 'Closed already');
      await tx.tenantSandbox.updateMany({ where: { tenantId: s.id, closedAt: null }, data: { closedAt: now, closedBy: actor.userId } });
      await platformAudit(tx, { actorId: actor.userId, tenantId: s.id, action: 'platform.tenant.sandbox_closed', metadata: { institutionId: i.id, withInstitution: false, previousStatus: s.status } }, meta);
    });
  }

  private allowed(i: { kind: TenantKindName; status: TenantStatusName }): void {
    institutionOnly(i);
    if (!mayHaveSandbox(i)) throw new ProblemError(409, 'tenant.sandbox_not_allowed', 'Only an institution that is onboarding or live may have one');
  }

  /** The institution's row, held against a suspension, an archive or another sandbox meanwhile. Always before its sandbox's. */
  private async lock(tx: PlatformTx, id: string): Promise<Institution> {
    const [row] = await tx.$queryRaw<Institution[]>`
      SELECT id::text, slug, legal_name AS "legalName", short_name AS "shortName", type::text, ownership::text, status::text, kind::text, template
      FROM tenant WHERE id = ${id}::uuid FOR UPDATE`;
    if (!row) throw notFound();
    return row;
  }

  /** The first answer to this key, if it was this institution's sandbox; a key used for anything else is refused. */
  private async replay(requestedBy: string, idempotencyKey: string, institutionId: string, db: PlatformClient | PlatformTx = this.db) {
    const job = await db.provisioningJob.findUnique({ where: { requestedBy_idempotencyKey: { requestedBy, idempotencyKey } }, select: { id: true, tenantId: true, tenant: { select: { sandboxOf: true } } } });
    if (!job) return null;
    if (job.tenant.sandboxOf !== institutionId) throw keyReused();
    return { tenantId: job.tenantId, jobId: job.id };
  }
}
