// Tenant settings (spec 0007): what the settings API lists, shows and changes. Reading one value is SettingsReader's.
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { SettingDef, SettingKey, SettingView } from '@univarse/contracts';
import { TenantModels } from '@univarse/db';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { requireIfMatch, stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { enforcePermission } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { INSTITUTION, PolicyService } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { ProductService } from '../products/product.service.js';
import { SettingsCache } from './settings-cache.js';
import { SCOPE, SETTINGS_REGISTRY, SettingsReader, unknownKey, type SettingsRegistry, type TenantRef } from './settings-reader.js';

const REDACTED = '[redacted]';

class InvalidSettingValue extends ProblemError {
  constructor(readonly errors: { path: string; code: string; message: string }[]) {
    super(422, 'settings.invalid_value', 'Invalid setting value');
  }
}

@Injectable()
export class SettingsService {
  private readonly logger = new Logger('Settings');
  private readonly orphansReported = new Set<string>();

  constructor(
    private readonly shards: ShardRegistry,
    private readonly products: ProductService,
    private readonly audit: AuditWriter,
    private readonly cache: SettingsCache,
    @Inject(SETTINGS_REGISTRY) private readonly registry: SettingsRegistry,
    private readonly policy: PolicyService,
    private readonly reader: SettingsReader,
  ) {}

  /** ST5: the keys this user may see (view permission is checked by the route), of active products. */
  async list(tenant: TenantContext, actor: Actor): Promise<SettingView[]> {
    void this.reportOrphans(tenant);
    const views: SettingView[] = [];
    for (const key of Object.keys(this.registry)) {
      const def = this.reader.def(key);
      if (await this.products.isActive(tenant.tenantId, def.product)) views.push(await this.toView(tenant, actor, key, def));
    }
    return views;
  }

  async view(tenant: TenantContext, actor: Actor, key: string): Promise<SettingView> {
    const def = await this.visibleDef(tenant, key);
    return this.toView(tenant, actor, key, def);
  }

  /** ST3/ST4/ST6/ST8: validated, authorised, version-checked, audited in the same transaction. */
  async update(tenant: TenantContext, actor: Actor, key: string, raw: unknown, ifMatch: string | undefined, meta: SessionMeta): Promise<SettingView> {
    const def = await this.visibleDef(tenant, key);
    enforcePermission(actor, def.manage);
    const expected = requireIfMatch(ifMatch);
    const value = this.validate(def, raw);
    return this.write(tenant, actor, key, def, expected, value, meta);
  }

  /** ST7: back to the registry default. The row stays (value NULL) so versions never repeat. */
  async reset(tenant: TenantContext, actor: Actor, key: string, ifMatch: string | undefined, meta: SessionMeta): Promise<SettingView> {
    const def = await this.visibleDef(tenant, key);
    enforcePermission(actor, def.manage);
    const expected = requireIfMatch(ifMatch);
    return this.write(tenant, actor, key, def, expected, null, meta);
  }

  private async write(
    tenant: TenantContext,
    actor: Actor,
    key: string,
    def: SettingDef,
    expected: number,
    value: unknown,
    meta: SessionMeta,
  ): Promise<SettingView> {
    const { tenantId, shardId } = tenant;
    let version: number;
    try {
      version = await this.shards.tx(shardId, tenantId, async (tx) => {
        const rows = await tx.$queryRaw<{ id: string; version: number; value: unknown }[]>`
          SELECT id::text, version, value FROM setting
          WHERE tenant_id = ${tenantId}::uuid AND key = ${key} AND scope_key = ${SCOPE} FOR UPDATE`;
        const row = rows[0];
        if ((row?.version ?? 0) !== expected) throw stale();
        const before = row?.value ?? null;
        if (row && before === null && value === null) return row.version; // already on the default
        const next = expected + 1;
        const saved = row
          ? await tx.setting.update({ where: { id: row.id }, data: { value: this.json(value), version: next, updatedBy: actor.userId } })
          : await tx.setting.create({ data: { tenantId, key, scopeKey: SCOPE, value: this.json(value), version: next, updatedBy: actor.userId } });
        await this.audit.write(tx, tenantId, {
          actorType: 'USER',
          actorId: actor.userId,
          action: value === null ? 'settings.reset' : 'settings.updated',
          entityType: 'setting',
          entityId: saved.id,
          before: { key, scope: SCOPE, value: this.forAudit(def, before), version: expected },
          after: { key, scope: SCOPE, value: this.forAudit(def, value), version: next },
          ...SessionService.auditMeta(meta),
        });
        return next;
      });
    } catch (err) {
      // Two first writes racing: the loser hits the unique (tenant, key, scope) and is simply stale.
      if ((err as { code?: string }).code === 'P2002') throw stale();
      throw err;
    }
    await this.cache.publish({ tenantId, scopeKey: SCOPE, key, version });
    return this.toView(tenant, actor, key, def);
  }

  private async toView(tenant: TenantContext, actor: Actor, key: string, def: SettingDef): Promise<SettingView> {
    const e = await this.reader.entry(tenant, key);
    const user = e.updatedById
      ? await (await this.shards.forTenant(tenant.shardId, tenant.tenantId)).userAccount.findUnique({
          where: { id: e.updatedById },
          select: { id: true, displayName: true },
        })
      : null;
    return {
      key: key as SettingKey,
      label: def.label,
      group: def.group,
      help: def.help,
      kind: def.kind,
      value: (e.value ?? def.default) as SettingView['value'],
      default: def.default as SettingView['default'],
      source: e.value === null ? 'default' : 'tenant',
      version: e.version,
      updatedAt: e.updatedAt?.toISOString() ?? null,
      updatedBy: user,
      // Shown to whoever holds the permission; the change itself still needs MFA and a fresh step-up (ST4, S9).
      canManage: this.policy.holds(actor, def.manage, INSTITUTION),
    };
  }

  /** ST1 + spec 0003: unknown keys and keys of inactive products are both 404. */
  private async visibleDef(tenant: TenantContext, key: string): Promise<SettingDef> {
    const def = this.reader.def(key);
    if (!(await this.products.isActive(tenant.tenantId, def.product))) throw unknownKey();
    return def;
  }

  private validate(def: SettingDef, raw: unknown): unknown {
    const r = def.schema.safeParse(raw);
    if (r.success) return r.data;
    throw new InvalidSettingValue(r.error.issues.map((i) => ({ path: i.path.join('.'), code: i.code, message: i.message })));
  }

  private forAudit(def: SettingDef, value: unknown): unknown {
    return def.sensitive && value !== null ? REDACTED : value;
  }

  private json(value: unknown) {
    return value === null ? TenantModels.Prisma.DbNull : (value as TenantModels.Prisma.InputJsonValue);
  }

  /** ST1: rows for keys no longer registered are ignored by reads, and reported once per process. */
  private async reportOrphans(tenant: TenantRef): Promise<void> {
    if (this.orphansReported.has(tenant.tenantId)) return;
    this.orphansReported.add(tenant.tenantId);
    try {
      const rows = await (await this.shards.forTenant(tenant.shardId, tenant.tenantId)).setting.findMany({ select: { key: true } });
      const orphans = [...new Set(rows.map((r) => r.key).filter((k) => !Object.hasOwn(this.registry, k)))];
      if (orphans.length > 0) this.logger.warn({ event: 'settings.orphans_ignored', tenantId: tenant.tenantId, keys: orphans }, 'Stored settings with unregistered keys are ignored');
    } catch (err) {
      this.logger.warn({ event: 'settings.orphans_check_failed', tenantId: tenant.tenantId, error: (err as Error).name }, 'Orphan settings check failed');
    }
  }
}
