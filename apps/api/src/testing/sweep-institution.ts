// Test-only (never in the API build): the route sweep's own institution, made fresh for each run and removed after it,
// so the sweep's thousands of records never land in demo-uni (they used to: about 1,000 units a week, toward spec 0042's
// 5,000). It is made as the seed makes demo-uni (packages/db-ops/src/seed.ts): the same plan, the university profile's
// base, unit types, staff groups, academic lists and approval chain, and the same small tree.
import { randomBytes } from 'node:crypto';
import { keyProviderFrom, provisionTenantKey } from '@univarse/crypto';
import { createPlatformClient, createTenantShardClient, projectApprovalChain, projectCalendar, projectCatalogue, projectStaff, projectUnitTypes, seedTenantBase, withTenantTx } from '@univarse/db';
import { approvalChainProjection, calendarProjection, catalogueProjection, staffProjection, TEMPLATES } from '@univarse/domain';
import { loadConfig } from '../config/config.js';
import { pruneTestTenants } from './tenant-cleanup.js';
import { testTree } from './org-units.js';

/** Every sweep institution's slug starts with this (one `tenant-cleanup.ts` allows). */
export const SWEEP_PREFIX = 'swp-';

/** demo-uni's plan (db-ops seed.ts): entitled to these; only core is on until the sweep turns its products on and off. */
const PLAN = ['core', 'admissions', 'bursary', 'academics', 'helpdesk'] as const;

/** demo-uni's tree (db-ops seed.ts), which the sweep's routes rely on (the Faculty of Science, `SCI`). */
const TREE = [
  { ref: 'SCI', code: 'SCI', name: 'Faculty of Science', type: 'faculty' },
  { ref: 'CSC', code: 'CSC', name: 'Department of Computer Science', type: 'department', parent: 'SCI' },
  { ref: 'MTH', code: 'MTH', name: 'Department of Mathematics', type: 'department', parent: 'SCI' },
  { ref: 'REG', code: 'REG', name: 'Registry', type: 'administrative_department' },
] as const;

export interface SweepInstitution {
  readonly id: string;
  readonly slug: string;
  readonly host: string;
}

const urls = () => ({ platformMigratorUrl: process.env.PLATFORM_MIGRATOR_URL, tenantMigratorUrl: process.env.TENANT_POOL_01_MIGRATOR_URL });

/** Removes every sweep institution: this run's at its end, and any a stopped run left behind. Returns how many. */
export function removeSweepInstitutions(): Promise<number> {
  return pruneTestTenants(urls(), SWEEP_PREFIX);
}

/** A university as the seed makes demo-uni, on the development pool, its host `<slug>.univarse.localhost`. */
export async function makeSweepInstitution(): Promise<SweepInstitution> {
  const slug = `${SWEEP_PREFIX}${randomBytes(4).toString('hex')}`;
  const host = `${slug}.univarse.localhost`;
  const legalName = `Sweep University ${slug.slice(SWEEP_PREFIX.length).toUpperCase()}`;
  const platform = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  const shard = createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  try {
    const pool = await platform.shard.findUniqueOrThrow({ where: { name: 'pool-01' }, select: { id: true } });
    const t = await platform.tenant.create({
      data: { slug, legalName, shortName: 'SWEEP', type: 'UNIVERSITY', ownership: 'PRIVATE', status: 'ACTIVE', shardId: pool.id },
      select: { id: true },
    });
    await platform.tenantDomain.create({ data: { tenantId: t.id, hostname: host, kind: 'SUBDOMAIN', verifiedAt: new Date() } });
    await platform.tenantProduct.createMany({ data: PLAN.map((product) => ({ tenantId: t.id, product, entitled: true, enabled: product === 'core' })) });
    await provisionTenantKey(platform, keyProviderFrom(loadConfig({ ...process.env, NODE_ENV: 'test' })), t.id);
    const { profile } = TEMPLATES.university;
    await withTenantTx(shard, t.id, async (tx) => {
      await seedTenantBase(tx, t.id, legalName);
      await projectUnitTypes(tx, t.id, profile.unitTypes);
      await projectStaff(tx, t.id, staffProjection(profile));
      await projectCatalogue(tx, t.id, catalogueProjection(profile));
      await projectApprovalChain(tx, t.id, approvalChainProjection(profile));
      await projectCalendar(tx, t.id, calendarProjection(profile));
    });
    await testTree(shard, t.id, TREE, legalName);
    return { id: t.id, slug, host };
  } finally {
    await Promise.all([platform.$disconnect(), shard.$disconnect()]);
  }
}
