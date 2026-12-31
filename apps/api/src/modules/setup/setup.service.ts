import { Injectable, Logger } from '@nestjs/common';
import type { SetupView } from '@univarse/contracts';
import { setupChecklist, type SetupCount, type SetupItem } from '@univarse/domain';
import type { z } from 'zod';
import { ShardRegistry } from '../../shared/db/db.module.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { ProductService } from '../products/product.service.js';
import { SetupChecks } from './setup-checks.js';

/** Spec 0050 Q22: what's left to set up. Computed on each read, never stored or ticked. */
@Injectable()
export class SetupService {
  private readonly logger = new Logger('Setup');

  constructor(
    private readonly checks: SetupChecks,
    private readonly shards: ShardRegistry,
    private readonly products: ProductService,
  ) {}

  async view(tenant: TenantContext): Promise<z.infer<typeof SetupView>> {
    const active = await this.products.active(tenant.tenantId);
    const ctx = { tenant, now: new Date() };
    const counts = new Map<SetupItem, SetupCount | null>();
    // One at a time, each in a transaction of its own: one that fails neither stops the others nor counts as done (C12).
    for (const source of this.checks.list().filter((s) => active.has(s.product))) {
      try {
        const found = await this.shards.tx(tenant.shardId, tenant.tenantId, (tx) => source.count(tx, ctx));
        for (const item of source.items) {
          const c = found[item];
          if (c) counts.set(item, c);
        }
      } catch (err) {
        this.logger.error({ event: 'setup.check_failed', items: source.items, err }, 'A setup check could not run');
        for (const item of source.items) counts.set(item, null);
      }
    }
    const { lines, complete } = setupChecklist(counts);
    return { data: lines, complete };
  }
}
