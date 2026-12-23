/**
 * The deterministic, idempotent seed (docs/07 §11): the three demo tenants, their plans, domains, org roots, system
 * roles and password-less demo accounts. Uses the APP roles, so it goes through RLS like the real app. Run by
 * `pnpm db:seed` (scripts/seed.ts) and by the migrate image (spec 0019), compiled.
 */
import type { ProductKey } from '@univarse/contracts';
import { createPlatformClient, createTenantShardClient, lagosDay, profileContentHash, projectApprovalChain, projectCalendar, projectCatalogue, projectStaff, projectUnitTypes, seedTenantBase, withTenantTx, type PlatformClient, type TenantTx } from '@univarse/db';
import { approvalChainProjection, calendarProjection, canonicalJson, childPath, catalogueProjection, staffProjection, TEMPLATES, templateForType, type InstitutionTemplate } from '@univarse/domain';
import { TENANTS } from './seed-tenants.js';

/** The development domain; the stack seeds `stack.univarse.localhost` (spec 0019 D6). */
export const DEV_DOMAIN = 'univarse.localhost';

export { TENANTS };

// Demo plans (spec 0003): demo-uni has a broader plan than test-poly, so product gating is visible locally.
const PLANS: Record<(typeof TENANTS)[number]['slug'], Partial<Record<ProductKey, boolean>>> = {
  'demo-uni': { core: true, admissions: true, bursary: true, academics: true, helpdesk: true },
  'test-poly': { core: true, admissions: true },
  'paused-uni': { core: true },
};

const DEMO_USERS = [
  { username: 'ADMIN001', emailLocal: 'ict.admin', displayName: 'Ngozi Adeyemi', role: 'INSTITUTION_ADMIN' },
  { username: 'STAFF001', emailLocal: 'lecturer', displayName: 'Dr. Ibrahim Musa', role: 'LECTURER' },
  { username: '25/SCI/CSC/0001', emailLocal: 'student', displayName: 'Chiamaka Okonkwo', role: 'STUDENT' },
] as const;

/**
 * Spec 0042: a small demo tree, so development and the E2E start with a structure. Each unit is written once (found
 * by its code), as the API writes one: its type, its path, its code's reservation and its CREATED change.
 */
const DEMO_TREES: Record<(typeof TENANTS)[number]['slug'], readonly { code: string; name: string; type: string; parent?: string }[]> = {
  'demo-uni': [
    { code: 'SCI', name: 'Faculty of Science', type: 'faculty' },
    { code: 'CSC', name: 'Department of Computer Science', type: 'department', parent: 'SCI' },
    { code: 'MTH', name: 'Department of Mathematics', type: 'department', parent: 'SCI' },
    { code: 'REG', name: 'Registry', type: 'administrative_department' },
  ],
  'test-poly': [
    { code: 'SICT', name: 'School of Information and Communication Technology', type: 'school' },
    { code: 'CSC', name: 'Department of Computer Science', type: 'department', parent: 'SICT' },
  ],
  'paused-uni': [],
};

async function seedTree(tx: TenantTx, tenantId: string, units: (typeof DEMO_TREES)[keyof typeof DEMO_TREES]): Promise<void> {
  const types = new Map((await tx.unitType.findMany({ select: { id: true, key: true, kind: true } })).map((t) => [t.key, t]));
  for (const u of units) {
    if (await tx.orgUnit.findUnique({ where: { tenantId_code: { tenantId, code: u.code } }, select: { id: true } })) continue;
    const type = types.get(u.type);
    if (!type) throw new Error(`Seed unit type ${u.type} is missing`);
    const parent = await tx.orgUnit.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: u.parent ?? 'ROOT' } }, select: { id: true, path: true } });
    const row = await tx.orgUnit.create({
      data: { tenantId, code: u.code, name: u.name, typeId: type.id, parentId: parent.id, path: parent.path },
      select: { id: true },
    });
    await tx.orgUnit.update({ where: { id: row.id }, data: { path: childPath(parent.path, row.id) } });
    await tx.orgUnitCode.create({ data: { tenantId, code: u.code, unitId: row.id } });
    await tx.orgUnitChange.create({ data: { tenantId, unitId: row.id, kind: 'CREATED', code: u.code, name: u.name, typeId: type.id, parentId: parent.id, state: 'ACTIVE', effectiveFrom: lagosDay() } });
  }
}

/** The department the demo lecturer works in (spec 0044 Q14): the demo tree's Computer Science. */
const LECTURER_DEPARTMENT = 'CSC';

/**
 * Spec 0044 Q14: the demo lecturer's staff profile, primary unit the Computer Science department (the demo tree holds
 * it), written once. Returns the department's id, the grant's scope, or null where the institution has no such
 * department (the paused institution), so it gets no grant at all.
 */
async function seedLecturer(tx: TenantTx, tenantId: string, userId: string, staffNumber: string): Promise<string | null> {
  const dept = await tx.orgUnit.findUnique({ where: { tenantId_code: { tenantId, code: LECTURER_DEPARTMENT } }, select: { id: true } });
  if (!dept) return null;
  if (await tx.staffProfile.findUnique({ where: { tenantId_userId: { tenantId, userId } }, select: { id: true } })) return dept.id;
  const status = await tx.employmentStatus.findUniqueOrThrow({ where: { tenantId_key: { tenantId, key: 'active' } }, select: { id: true } });
  const cadre = await tx.staffCadre.findFirst({ where: { category: { key: 'academic' }, ranks: { some: {} } }, orderBy: { sortOrder: 'asc' }, select: { id: true, categoryId: true } });
  const rank = cadre ? await tx.staffRank.findFirst({ where: { cadreId: cadre.id, key: 'lecturer_i' }, select: { id: true } }) : null;
  const today = lagosDay();
  const profile = await tx.staffProfile.create({
    data: {
      tenantId,
      userId,
      staffNumber,
      title: 'Dr',
      surname: 'Musa',
      firstName: 'Ibrahim',
      categoryId: cadre?.categoryId ?? null,
      cadreId: cadre?.id ?? null,
      rankId: rank?.id ?? null,
      statusId: status.id,
      primaryUnitId: dept.id,
    },
    select: { id: true },
  });
  await tx.staffNumber.create({ data: { tenantId, number: staffNumber, staffId: profile.id } });
  await tx.staffUnit.create({ data: { tenantId, staffId: profile.id, unitId: dept.id, isPrimary: true, startsOn: today, reason: 'seed' } });
  const fields: [string, string | null][] = [
    ['staff_number', staffNumber],
    ['title', 'Dr'],
    ['surname', 'Musa'],
    ['first_name', 'Ibrahim'],
    ['category', cadre?.categoryId ?? null],
    ['cadre', cadre?.id ?? null],
    ['rank', rank?.id ?? null],
    ['status', status.id],
  ];
  await tx.staffChange.createMany({
    data: fields.filter(([, v]) => v !== null).map(([field, after]) => ({ tenantId, staffId: profile.id, field, after, effectiveOn: today, reason: 'seed' })),
  });
  return dept.id;
}

export interface SeedOptions {
  /** The platform database as the APP role, so the seed goes through RLS like the app. */
  readonly platformUrl: string;
  /** The tenant pool as the APP role. */
  readonly tenantUrl: string;
  /** Tenant subdomains are `<slug>.<domain>`. */
  readonly domain?: string;
  /** Progress lines (no secrets). */
  readonly log?: (line: string) => void;
}

/**
 * Asks for an institution's profile, only if it was never asked for or given one, of any version. The seed runs on every
 * deploy: asking for each new version would leave a request no pass completes (an institution with a profile is never
 * given another, spec 0041 Q7), shown as pending in the console for good.
 */
export async function requestProfile(platform: PlatformClient, tenantId: string, template: InstitutionTemplate): Promise<void> {
  if ((await platform.tenantProfileAssignment.count({ where: { tenantId } })) > 0) return;
  await platform.tenantProfileAssignment.createMany({
    data: [{ tenantId, template: template.id, templateVersion: template.version, contentHash: profileContentHash(canonicalJson(template.profile)), source: 'SEED' }],
    skipDuplicates: true,
  });
}

/** Deterministic and idempotent: running it twice changes nothing the first run set up (docs/07 §11). */
export async function seed({ platformUrl, tenantUrl, domain = DEV_DOMAIN, log = () => undefined }: SeedOptions): Promise<void> {
  const platform = createPlatformClient(platformUrl);
  const shardClient = createTenantShardClient(tenantUrl);

  // Spec 0039: the platform migration registers the bootstrap's pool; the app's role only reads shards now.
  const shard = await platform.shard.findUniqueOrThrow({ where: { name: 'pool-01' }, select: { id: true } });

  for (const t of TENANTS) {
    const tenant = await platform.tenant.upsert({
      where: { slug: t.slug },
      update: { status: t.status },
      create: { ...t, shardId: shard.id },
    });
    // Entitlements are platform-owned (spec 0003 P9). The seed only creates a missing row: re-seeding used to reset
    // the plan, which would now undo a grant or revocation made in the console at every deploy (spec 0033).
    for (const [product, entitled] of Object.entries(PLANS[t.slug])) {
      await platform.tenantProduct.upsert({
        where: { tenantId_product: { tenantId: tenant.id, product } },
        update: {}, // spec 0033: the seed runs on every deploy, and the console owns this from then on
        create: { tenantId: tenant.id, product, entitled, enabled: entitled && product === 'core' },
      });
    }
    // Spec 0041 Q5: the seed asks for its institutions' profiles; the worker's pass assigns them (the snapshot, its
    // audit and ASSIGNED), as for every institution live without one. An existing row is never touched.
    const template = TEMPLATES[templateForType(t.type)];
    await requestProfile(platform, tenant.id, template);
    const hostname = `${t.slug}.${domain}`;
    await platform.tenantDomain.upsert({
      where: { hostname },
      update: {},
      create: { tenantId: tenant.id, hostname, kind: 'SUBDOMAIN', verifiedAt: new Date() },
    });

    await withTenantTx(shardClient, tenant.id, async (tx) => {
      // The base a provisioned institution gets too (spec 0034 Q5); then, for the demo tenants only, their accounts.
      const roleIds = await seedTenantBase(tx, tenant.id, t.legalName);
      // Spec 0042 Q-A9: the template's unit types, as the pass would project them from the same profile (it then finds
      // them there and changes nothing), so the demo tree can be written in this same run.
      await projectUnitTypes(tx, tenant.id, template.profile.unitTypes);
      // Spec 0044 Q2: and its staff groups, as the pass would.
      await projectStaff(tx, tenant.id, staffProjection(template.profile));
      // Spec 0047 Q3, Q4: and its academic lists.
      await projectCatalogue(tx, tenant.id, catalogueProjection(template.profile));
      await projectApprovalChain(tx, tenant.id, approvalChainProjection(template.profile));
      // Spec 0049 Q8: and its calendar's period and window types.
      await projectCalendar(tx, tenant.id, calendarProjection(template.profile));
      await seedTree(tx, tenant.id, DEMO_TREES[t.slug]);

      // Demo accounts: NO passwords. Activate via /api/v1/auth/activation/* (code arrives in Mailpit).
      for (const u of DEMO_USERS) {
        const user = await tx.userAccount.upsert({
          where: { tenantId_username: { tenantId: tenant.id, username: u.username } },
          update: {},
          create: {
            tenantId: tenant.id,
            username: u.username,
            email: `${u.emailLocal}@${t.slug}.test`,
            displayName: u.displayName,
          },
        });
        const roleId = roleIds.get(u.role);
        if (!roleId) throw new Error(`Seed role ${u.role} was not created`);
        // Spec 0044 Q14: the demo lecturer works in a real department, and their grant is on it, never the root.
        const scope = u.role === 'LECTURER' ? await seedLecturer(tx, tenant.id, user.id, u.username) : null;
        if (u.role === 'LECTURER' && scope === null) continue;
        const exists = await tx.roleAssignment.findFirst({ where: { userId: user.id, roleId, revokedAt: null } });
        if (!exists) {
          await tx.roleAssignment.create({
            data: { tenantId: tenant.id, userId: user.id, roleId, scopeType: scope === null ? 'INSTITUTION' : 'ORG_UNIT', scopeId: scope, reason: 'seed' },
          });
        }
      }
    });
    log(`  ✓ ${t.slug} (${t.status}) → ${hostname}`);
  }

  await Promise.all([platform.$disconnect(), shardClient.$disconnect()]);
}
