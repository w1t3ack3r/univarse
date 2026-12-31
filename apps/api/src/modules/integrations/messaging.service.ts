// Spec 0050 Q15, Q16: how the institution's messages are signed: the SMS sender ID it asks for, the name its email
// carries, and where replies go. A reply address is used only once a code sent to it is entered (B10), and every
// administrator hears of a new one (B11). No address reaches an audit entry or a log line.
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { MessagingIdentityBody, MessagingIdentityView } from '@univarse/contracts';
import type { TenantTx } from '@univarse/db';
import { CONTACT_CODE_MAX_ATTEMPTS, CONTACT_CODE_TTL_MS } from '@univarse/domain';
import type { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../config/config.js';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { requireIfMatch, stale } from '../../shared/http/etag.js';
import { RateLimiter } from '../../shared/infra/rate-limiter.js';
import { bucketName, securityFields } from '../../shared/observability/security.js';
import { Outbox } from '../../shared/outbox/outbox.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import type { Actor } from '../identity/actor.js';
import { INSTITUTION, PolicyService } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { hashOneTimeCode, newOneTimeCode, safeEqual } from '../identity/tokens.js';
import { itAdminAddresses } from '../notices/it-admins.js';

type View = z.infer<typeof MessagingIdentityView>;
type Input = z.infer<typeof MessagingIdentityBody>;
/** B10: per institution, whatever addresses are asked for, so the form can't flood anyone's inbox. */
const CODES = [{ limit: 5, windowSec: 3600 }];
const NO_PENDING = { pendingReplyTo: null, pendingCodeHash: null, pendingExpiresAt: null, pendingAttempts: 0 } as const;

const invalidCode = () => new ProblemError(400, 'messaging.code_invalid', 'Invalid or expired code');

@Injectable()
export class MessagingService {
  private readonly logger = new Logger('Messaging');

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly outbox: Outbox,
    private readonly limiter: RateLimiter,
    private readonly policy: PolicyService,
  ) {}

  view(tenant: TenantContext, actor: Actor): Promise<View> {
    return this.shards.tx(tenant.shardId, tenant.tenantId, (tx) => this.read(tx, tenant, actor));
  }

  /** B9: each part on its own; one left out stays as it is. The guard has required a step-up. */
  async update(tenant: TenantContext, actor: Actor, input: Input, ifMatch: string | undefined, meta: SessionMeta): Promise<View> {
    const expected = requireIfMatch(ifMatch);
    // Before anything is written: a refused code leaves the rest of the request undone too, so it can be sent again whole.
    const { row: seen } = await this.peek(tenant);
    if (input.replyTo && input.replyTo !== seen?.replyTo) await this.limitCodes(tenant.tenantId);
    try {
      return await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        const row = await this.lock(tx, tenant.tenantId);
        if ((row?.version ?? 0) !== expected) throw stale();
        const now = new Date();
        const data: Record<string, unknown> = {};
        const done: string[] = [];
        let code: string | null = null;

        if (input.senderId !== undefined && input.senderId !== (row?.senderId ?? null)) {
          Object.assign(data, input.senderId === null ? { senderId: null, senderStatus: null, senderRequestedAt: null } : { senderId: input.senderId, senderStatus: 'REQUESTED', senderRequestedAt: now });
          done.push(input.senderId === null ? 'sender_id_withdrawn' : 'sender_id_requested');
        }
        if (input.emailName !== undefined && input.emailName !== row?.emailName) {
          data.emailName = input.emailName;
          done.push('email_name_changed');
        }
        if (input.replyTo === null && (row?.replyTo || row?.pendingReplyTo)) {
          Object.assign(data, { replyTo: null, replyToConfirmedAt: null, ...NO_PENDING });
          done.push(row.replyTo ? 'reply_to_removed' : 'reply_to_cancelled');
        } else if (input.replyTo && input.replyTo === row?.replyTo) {
          // Back to the address in use: whatever was waiting is dropped.
          if (row.pendingReplyTo) {
            Object.assign(data, NO_PENDING);
            done.push('reply_to_cancelled');
          }
        } else if (input.replyTo) {
          code = newOneTimeCode();
          Object.assign(data, { pendingReplyTo: input.replyTo, pendingCodeHash: this.codeHash(tenant.tenantId, input.replyTo, code), pendingExpiresAt: new Date(now.getTime() + CONTACT_CODE_TTL_MS), pendingAttempts: 0 });
          done.push('reply_to_requested');
        }
        if (done.length === 0) return this.read(tx, tenant, actor);

        const version = expected + 1;
        const saved = row
          ? await tx.messagingIdentity.update({ where: { id: row.id }, data: { ...data, updatedById: actor.userId, version }, select: { id: true } })
          : await tx.messagingIdentity.create({ data: { ...data, tenantId: tenant.tenantId, updatedById: actor.userId, version }, select: { id: true } });
        for (const what of done)
          await this.record(tx, tenant, actor, saved.id, what, { version, ...(what.startsWith('sender_id') ? { senderId: input.senderId ?? null } : {}), ...(what === 'email_name_changed' ? { emailName: input.emailName } : {}) }, meta);
        if (code !== null && input.replyTo)
          await this.outbox.enqueueEmail(tx, tenant.tenantId, {
            to: input.replyTo,
            subject: `${tenant.shortName}: confirm this reply address`,
            text: `${tenant.legalName} wants replies to its UniVarse emails to come to this address. The code is ${code}. It expires in 15 minutes. Enter it in UniVarse, under Settings, Email and SMS.\n\nIf you did not ask for this, ignore this email. No replies will come here.`,
          });
        if (done.includes('reply_to_removed')) await this.tell(tx, tenant, actor, now, 'replies to its emails no longer go to an address of its own');
        return this.read(tx, tenant, actor);
      });
    } catch (err) {
      // Two first writes racing: the loser meets the one row per institution, and is simply stale.
      if ((err as { code?: string }).code === 'P2002') throw stale();
      throw err;
    }
  }

  /** B10: each try is spent before the code is compared, and a wrong one is committed, so guesses are counted. */
  async confirm(tenant: TenantContext, actor: Actor, code: string, meta: SessionMeta): Promise<View> {
    const view = await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const row = await this.lock(tx, tenant.tenantId);
      const now = new Date();
      if (!row?.pendingReplyTo || !row.pendingCodeHash || !row.pendingExpiresAt || row.pendingExpiresAt <= now || row.pendingAttempts >= CONTACT_CODE_MAX_ATTEMPTS) return null;
      if (!safeEqual(this.codeHash(tenant.tenantId, row.pendingReplyTo, code), row.pendingCodeHash)) {
        await tx.messagingIdentity.update({ where: { id: row.id }, data: { pendingAttempts: { increment: 1 } }, select: { id: true } });
        return null;
      }
      const version = row.version + 1;
      await tx.messagingIdentity.update({ where: { id: row.id }, data: { replyTo: row.pendingReplyTo, replyToConfirmedAt: now, ...NO_PENDING, updatedById: actor.userId, version }, select: { id: true } });
      await this.record(tx, tenant, actor, row.id, 'reply_to_confirmed', { version }, meta);
      await this.tell(tx, tenant, actor, now, `replies to its emails now go to ${row.pendingReplyTo}`);
      return this.read(tx, tenant, actor);
    });
    if (!view) throw invalidCode();
    return view;
  }

  private codeHash(tenantId: string, address: string, code: string): Uint8Array<ArrayBuffer> {
    return hashOneTimeCode(this.config.SESSION_PEPPER, tenantId, `reply-to:${address}`, code);
  }

  private async limitCodes(tenantId: string): Promise<void> {
    const key = `${tenantId}:reply-to`;
    const r = await this.limiter.hit(key, CODES);
    if (r.allowed) return;
    this.logger.warn(securityFields('auth.rate_limited', { bucket: bucketName(key), retryAfterSec: r.retryAfterSec }), 'Rate limit exceeded');
    throw Object.assign(new ProblemError(429, 'messaging.too_many_codes', 'Too many codes sent. Try again later.'), { retryAfterSec: r.retryAfterSec });
  }

  private async peek(tenant: TenantContext) {
    return { row: await (await this.shards.forTenant(tenant.shardId, tenant.tenantId)).messagingIdentity.findFirst({ select: { replyTo: true } }) };
  }

  private async lock(tx: TenantTx, tenantId: string) {
    await tx.$queryRaw`SELECT id::text FROM messaging_identity WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
    return tx.messagingIdentity.findFirst({ where: { tenantId } });
  }

  private record(tx: TenantTx, tenant: TenantContext, actor: Actor, id: string, what: string, after: Record<string, unknown>, meta: SessionMeta) {
    return this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: `messaging.${what}`, entityType: 'messaging_identity', entityId: id, after, ...SessionService.auditMeta(meta) });
  }

  /** B11: a stranger's own address would pass the code, so the people who could undo it are told. */
  private async tell(tx: TenantTx, tenant: TenantContext, actor: Actor, now: Date, what: string): Promise<void> {
    const mail = {
      subject: `${tenant.shortName}: where email replies go has changed`,
      text: `${actor.displayName} changed ${tenant.legalName}’s email on UniVarse: ${what}.\n\nIf you didn’t expect this, open Settings, Email and SMS in UniVarse and check with them. If you think someone else used their account, end their access under Users.`,
    };
    for (const to of await itAdminAddresses(tx, now)) await this.outbox.enqueueEmail(tx, tenant.tenantId, { to, ...mail }, 'core', { alert: true });
  }

  private async read(tx: TenantTx, tenant: TenantContext, actor: Actor): Promise<View> {
    const row = await tx.messagingIdentity.findFirst({ where: { tenantId: tenant.tenantId } });
    const waiting = row?.pendingReplyTo && row.pendingExpiresAt && row.pendingExpiresAt > new Date() ? { address: row.pendingReplyTo, expiresAt: row.pendingExpiresAt.toISOString() } : null;
    return {
      sms: row?.senderId && row.senderStatus && row.senderRequestedAt ? { senderId: row.senderId, status: row.senderStatus, requestedAt: row.senderRequestedAt.toISOString() } : null,
      emailName: row?.emailName ?? null,
      names: { SHORT: tenant.shortName, LEGAL: tenant.legalName },
      replyTo: row?.replyTo && row.replyToConfirmedAt ? { address: row.replyTo, confirmedAt: row.replyToConfirmedAt.toISOString() } : null,
      pendingReplyTo: waiting,
      version: row?.version ?? 0,
      canManage: this.policy.holds(actor, 'settings.branding.manage', INSTITUTION),
    };
  }
}
