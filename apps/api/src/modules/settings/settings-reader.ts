// Spec 0050 A7: reading a setting, apart from the settings API. Sessions, files and the worker's clean-up read settings,
// and the API itself depends on sessions, so this depends on neither. Nothing else reads the `setting` table.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { SETTINGS, type SettingDef, type SettingKey, type SettingValue } from '@univarse/contracts';
import type { TenantTx } from '@univarse/db';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { cacheKey, SettingsCache, type CachedSetting } from './settings-cache.js';

/** The registry in use. Production: `SETTINGS`. Tests add keys to prove scoping rules. */
export const SETTINGS_REGISTRY = Symbol('SETTINGS_REGISTRY');
export type SettingsRegistry = Readonly<Record<string, SettingDef>>;

/** First slice: institution scope only (faculty/programme overrides: Phase 4). */
export const SCOPE = 'INSTITUTION';

export interface TenantRef {
  readonly tenantId: string;
  readonly shardId: string;
}

interface StoredRow {
  readonly value: unknown;
  readonly version: number;
  readonly updatedAt: Date;
  readonly updatedBy: string | null;
}
const rowOf = (tenantId: string, key: string) => ({ where: { tenantId_key_scopeKey: { tenantId, key, scopeKey: SCOPE } } });

export const unknownKey = () => new ProblemError(404, 'settings.unknown_key', 'Unknown setting');
export const isInvalidStored = (err: unknown): boolean => err instanceof ProblemError && err.code === 'settings.stored_value_invalid';

@Injectable()
export class SettingsReader {
  private readonly logger = new Logger('Settings');

  constructor(
    private readonly shards: ShardRegistry,
    private readonly cache: SettingsCache,
    @Inject(SETTINGS_REGISTRY) private readonly registry: SettingsRegistry,
  ) {}

  /** ST12: the typed effective value. Callers are already inside their own product's guard. */
  async get<K extends SettingKey>(tenant: TenantRef, key: K): Promise<SettingValue<K>> {
    return this.effective(key, await this.entry(tenant, key));
  }

  /**
   * The same, inside the caller's transaction for that tenant: a miss reads through it, so it never waits for a second
   * connection while holding one. Never call it from a transaction that writes settings.
   */
  async getIn<K extends SettingKey>(tx: TenantTx, tenantId: string, key: K): Promise<SettingValue<K>> {
    return this.effective(key, await this.cached(tenantId, key, () => this.load(tenantId, key, () => tx.setting.findUnique(rowOf(tenantId, key)))));
  }

  /** The stored row, cached: what the settings API shows. */
  async entry(tenant: TenantRef, key: string): Promise<CachedSetting> {
    return this.cached(tenant.tenantId, key, () =>
      this.load(tenant.tenantId, key, async () => (await this.shards.forTenant(tenant.shardId, tenant.tenantId)).setting.findUnique(rowOf(tenant.tenantId, key))),
    );
  }

  def(key: string): SettingDef {
    const def = Object.hasOwn(this.registry, key) ? this.registry[key] : undefined;
    if (!def) throw unknownKey();
    return def;
  }

  private effective<K extends SettingKey>(key: K, e: CachedSetting): SettingValue<K> {
    return (e.value ?? this.def(key).default) as SettingValue<K>;
  }

  /** Cached or loaded. A load only caches if no invalidation arrived while it ran (ST11c). */
  private async cached(tenantId: string, key: string, load: () => Promise<CachedSetting>): Promise<CachedSetting> {
    const id = cacheKey(tenantId, SCOPE, key);
    const hit = this.cache.get(id);
    if (hit) return hit;
    const generation = this.cache.generation(id);
    const loaded = await load();
    this.cache.setIfUnchanged(id, generation, loaded);
    return loaded;
  }

  /** ST3: a stored value that no longer validates fails closed; it is never swapped for the default. */
  protected async load(tenantId: string, key: string, find: () => Promise<StoredRow | null>): Promise<CachedSetting> {
    const row = await find();
    const value = row?.value ?? null;
    if (value !== null && !this.def(key).schema.safeParse(value).success) {
      this.logger.error({ event: 'settings.stored_value_invalid', tenantId, key }, 'Stored setting value fails its schema');
      throw new ProblemError(500, 'settings.stored_value_invalid', 'Stored setting value is invalid');
    }
    return { value, version: row?.version ?? 0, updatedAt: row?.updatedAt ?? null, updatedById: row?.updatedBy ?? null };
  }
}

/** The production registry provider. */
export const settingsRegistryProvider = { provide: SETTINGS_REGISTRY, useValue: SETTINGS satisfies SettingsRegistry };
