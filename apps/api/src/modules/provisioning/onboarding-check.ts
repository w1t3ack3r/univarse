// Spec 0034 Q9: the go-live checklist's first item, reported as a fact with no personal data. For each institution
// still onboarding, the worker looks on its own tenant side for an active institution administrator with a confirmed
// authenticator, and records when one was found. Its own loop, so it never delays anything else. Spec 0051 Q20: for each
// open training sandbox it counts the real people who have signed in, and when an administrator and anyone else first had.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { writePlatformAudit } from '@univarse/crypto';
import type { PlatformClient } from '@univarse/db';
import { TRAINING_EMAIL_DOMAIN } from '@univarse/domain';
import { ON_SERVABLE_SHARD, PLATFORM_DB, ShardRegistry } from '../../shared/db/db.module.js';
import { backgroundPass } from '../../shared/observability/background.js';

@Injectable()
export class OnboardingCheck {
  private readonly logger = new Logger('Onboarding');
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;

  constructor(
    @Inject(PLATFORM_DB) private readonly platform: PlatformClient,
    private readonly shards: ShardRegistry,
  ) {}

  /** One institution: whether its administrator is ready, recorded once. */
  async checkTenant(t: { id: string; shardId: string }): Promise<boolean> {
    const ready = await this.shards.tx(t.shardId, t.id, (tx) =>
      tx.userAccount.findFirst({
        where: {
          status: 'ACTIVE',
          roleAssignments: { some: { revokedAt: null, role: { key: 'INSTITUTION_ADMIN' } } },
          mfaFactors: { some: { confirmedAt: { not: null } } },
        },
        select: { id: true },
      }),
    );
    if (!ready) return false;
    await this.platform.$transaction(async (tx) => {
      const row = await tx.tenantOnboarding.findUnique({ where: { tenantId: t.id }, select: { adminReadyAt: true } });
      if (row?.adminReadyAt) return;
      const now = new Date();
      await tx.tenantOnboarding.upsert({
        where: { tenantId: t.id },
        create: { tenantId: t.id, adminReadyAt: now, checkedAt: now },
        update: { adminReadyAt: now, checkedAt: now },
        select: { tenantId: true },
      });
      await writePlatformAudit(tx, { actorId: null, action: 'platform.tenant.admin_ready', tenantId: t.id, metadata: {} });
    });
    return true;
  }

  /** One sandbox's facts: a count and two dates, never who. Written only when one changed. */
  async checkSandbox(t: { id: string; shardId: string }): Promise<void> {
    const seen = await this.shards.tx(t.shardId, t.id, async (tx) => {
      const people = { lastLoginAt: { not: null }, NOT: { email: { endsWith: `@${TRAINING_EMAIL_DOMAIN}` } } };
      const admin = { roleAssignments: { some: { revokedAt: null, role: { key: 'INSTITUTION_ADMIN' } } } };
      return { count: await tx.userAccount.count({ where: people }), admin: (await tx.userAccount.count({ where: { ...people, ...admin } })) > 0, other: (await tx.userAccount.count({ where: { AND: [people, { NOT: admin }] } })) > 0 };
    });
    const row = await this.platform.tenantOnboarding.findUnique({ where: { tenantId: t.id }, select: { peopleSignedIn: true, adminSignedInAt: true, otherSignedInAt: true } });
    const now = new Date();
    const next = { peopleSignedIn: seen.count, adminSignedInAt: row?.adminSignedInAt ?? (seen.admin ? now : null), otherSignedInAt: row?.otherSignedInAt ?? (seen.other ? now : null) };
    const same = (row?.peopleSignedIn ?? 0) === next.peopleSignedIn && (row?.adminSignedInAt ?? null) === next.adminSignedInAt && (row?.otherSignedInAt ?? null) === next.otherSignedInAt;
    if (same) return;
    await this.platform.tenantOnboarding.upsert({ where: { tenantId: t.id }, create: { tenantId: t.id, checkedAt: now, ...next }, update: { checkedAt: now, ...next }, select: { tenantId: true } });
  }

  async pass(): Promise<void> {
    const tenants = await this.platform.tenant.findMany({
      where: { status: 'ONBOARDING', OR: [{ onboarding: null }, { onboarding: { adminReadyAt: null } }], ...ON_SERVABLE_SHARD },
      select: { id: true, shardId: true },
    });
    for (const t of tenants) await this.checkTenant(t);
    const sandboxes = await this.platform.tenant.findMany({ where: { kind: 'SANDBOX', status: 'ACTIVE', ...ON_SERVABLE_SHARD }, select: { id: true, shardId: true } });
    for (const s of sandboxes) await this.checkSandbox(s);
  }

  start(intervalMs: number): void {
    if (intervalMs <= 0) return;
    const tick = () => {
      this.running = backgroundPass(this.logger, 'provisioning.onboarding_check_failed', () => this.pass()).finally(() => {
        if (this.timer !== null) this.timer = setTimeout(tick, intervalMs);
      });
    };
    this.timer = setTimeout(tick, intervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }
}
