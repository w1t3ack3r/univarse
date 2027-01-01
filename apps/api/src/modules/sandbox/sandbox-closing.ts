// Spec 0051 Q17, Q19: what the worker does for a training sandbox that has closed. The closing itself is a status, set by
// the console (a member closed it) or here, with its institution's archive. Then every session in it ends, once nothing
// is still building it: so "its sessions have ended" also says that no step writes to it any more, which the purge needs.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { provisionTenantKey, writePlatformAudit, type KeyProvider } from '@univarse/crypto';
import type { PlatformClient } from '@univarse/db';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ON_SERVABLE_SHARD, PLATFORM_DB, ShardRegistry } from '../../shared/db/db.module.js';
import { TENANT_KEYS } from '../provisioning/provisioning-runner.js';

type PlatformTx = Parameters<Parameters<PlatformClient['$transaction']>[0]>[0];

/** Q17: an archived institution's open sandbox closes with it, in the same transaction. */
export async function closeWithInstitution(tx: PlatformTx, institutionId: string, now: Date): Promise<void> {
  const open = await tx.tenant.findMany({ where: { sandboxOf: institutionId, status: { notIn: ['ARCHIVED', 'PURGED'] } }, select: { id: true, status: true } });
  for (const s of open) {
    await tx.tenant.update({ where: { id: s.id }, data: { status: 'ARCHIVED' }, select: { id: true } });
    await tx.tenantSandbox.updateMany({ where: { tenantId: s.id, closedAt: null }, data: { closedAt: now } });
    await writePlatformAudit(tx, { actorId: null, action: 'platform.tenant.sandbox_closed', tenantId: s.id, metadata: { institutionId, withInstitution: true, previousStatus: s.status } });
  }
}

@Injectable()
export class SandboxClosing {
  private readonly logger = new Logger('Sandboxes');

  constructor(
    @Inject(PLATFORM_DB) private readonly platform: PlatformClient,
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    @Inject(TENANT_KEYS) private readonly tenantKeys: KeyProvider,
  ) {}

  /** Every closed sandbox whose sessions haven't ended. One's failure doesn't hold the others. */
  async pass(now = new Date()): Promise<void> {
    const due = await this.platform.tenantSandbox.findMany({
      where: {
        closedAt: { not: null },
        sessionsEndedAt: null,
        tenant: { status: 'ARCHIVED', ...ON_SERVABLE_SHARD, OR: [{ provisioningJob: null }, { provisioningJob: { status: { in: ['FAILED', 'DONE'] } } }] },
      },
      select: { tenantId: true, tenant: { select: { shardId: true } } },
    });
    let failed = 0;
    for (const s of due) {
      try {
        await this.endSessions({ id: s.tenantId, shardId: s.tenant.shardId }, now);
      } catch (err) {
        failed += 1;
        this.logger.warn({ event: 'sandbox.sessions_failed', tenantId: s.tenantId, error: err instanceof Error ? err.name : 'unknown' }, 'A closed sandbox’s sessions could not be ended; the next pass tries again');
      }
    }
    if (failed) throw new Error(`${String(failed)} closed sandbox(es) failed`);
  }

  private async endSessions(s: { id: string; shardId: string }, now: Date): Promise<void> {
    // One that stopped before its `key` step has no key, and a purge starts by destroying one (spec 0038 Q10). Without a
    // key it could never be purged, nor could its institution (Q19). Only when it never had one: never after a destruction.
    if ((await this.platform.tenantDataKey.count({ where: { tenantId: s.id } })) === 0) await provisionTenantKey(this.platform, this.tenantKeys, s.id);
    const ended = await this.shards.tx(s.shardId, s.id, async (tx) => {
      const { count } = await tx.session.updateMany({ where: { revokedAt: null }, data: { revokedAt: now, revokeReason: 'tenant_archived' } });
      await tx.mfaChallenge.updateMany({ where: { usedAt: null, revokedAt: null }, data: { revokedAt: now } });
      await this.audit.write(tx, s.id, { actorType: 'SYSTEM', actorId: null, action: 'auth.sessions.ended_by_archive', entityType: 'tenant', entityId: s.id, after: { sandbox: true, sessionsEnded: count } });
      return count;
    });
    await this.platform.$transaction(async (tx) => {
      const r = await tx.tenantSandbox.updateMany({ where: { tenantId: s.id, sessionsEndedAt: null }, data: { sessionsEndedAt: now } });
      if (r.count === 1) await writePlatformAudit(tx, { actorId: null, action: 'platform.tenant.archive_sessions_ended', tenantId: s.id, metadata: { sandbox: true, sessionsEnded: ended } });
    });
  }
}
