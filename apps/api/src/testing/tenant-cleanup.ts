// Development's database is shared by the tests and the owner's own work. A test that provisions an institution leaves
// rows on both sides: the platform's (its job, key, host and products) and its tenant database's (its roles, settings,
// accounts, audit and outbox). This removes exactly the institutions it's given, as the two migrators: the tenant side
// one institution at a time under its own RLS context (the migrator doesn't bypass RLS), then the platform side. The
// platform audit chain keeps its rows: it's append-only, and holds a tenant id with no foreign key.
import { createPlatformClient, createTenantShardClient, withTenantTx } from '@univarse/db';

/** Children before parents, as the tenant database's foreign keys need. */
export const TENANT_TABLES = [
  'data_export',
  // Spec 0050: the payment connections, their secrets first, and how messages are signed.
  'integration_secret',
  'integration_connection',
  'messaging_identity',
  'letterhead_version',
  // Spec 0043: an import's staged rows, the imports (before their files) and saved mappings.
  'import_row',
  'import_job',
  'import_mapping',
  'contact_change',
  'notice_dismissal',
  'mfa_challenge',
  'mfa_factor',
  'one_time_token',
  'recovery_code',
  'session',
  // Spec 0044: the staff records (children first; an acting cover before the appointment it covers, below).
  'governance_membership',
  'staff_email_change',
  'staff_change',
  'staff_number',
  'staff_unit',
  'account_hold',
  'appointment_change',
  'role_assignment',
  'appointment',
  'office_unit_type',
  'office',
  'governance_body',
  'staff_profile',
  'staff_rank',
  'staff_cadre',
  'staff_category',
  'staff_grade',
  'employment_type',
  'employment_status',
  // Spec 0049: the calendar, before the units and programmes its overrides name; the rollover's runs and the history first.
  'rollover_operation',
  'rollover_run',
  'calendar_window_change',
  'calendar_window_override',
  'calendar_window',
  'academic_period',
  'academic_session',
  'calendar_window_type',
  'calendar_period_type',
  // Spec 0048: curricula, before the courses and programmes they name; the chain. Documents first: they hold files.
  'curriculum_document',
  'curriculum_decision',
  'curriculum_submission',
  'curriculum_regulator_decision',
  'approval_stage',
  'approval_chain',
  'curriculum_rule',
  'curriculum_requirement',
  'curriculum_entry',
  'curriculum_group',
  'curriculum_version',
  // Spec 0047: the catalogue (a programme's code reservations go with it).
  'course_equivalence_decision',
  'course_equivalence_programme',
  'course_equivalence_course',
  'course_equivalence',
  'course_change',
  'course_contact_hours',
  'course_tag_link',
  'course',
  'accreditation_record',
  'programme_change',
  'programme_progression',
  'programme_option',
  'programme_entry_route',
  'programme_participant',
  'programme',
  'programme_code',
  'teaching_subject',
  'qualification_level',
  'qualification',
  'entry_mode',
  'course_level',
  'course_tag',
  'file_object',
  'outbox_event',
  'setting',
  'institution_profile',
  'audit_event',
  'sequence',
  'user_account',
  'role',
  'org_unit_change',
] as const;

/** Spec 0042: after the units (leaves first; their code reservations go with them), the types they used. */
export const AFTER_UNITS = ['org_unit_type_rule', 'org_unit_type'] as const;

/** A large import's institution holds 50,000 staff, which take longer to delete than a use case's 10 seconds. */
const CLEANUP_TX_MS = 120_000;

export interface CleanupUrls {
  readonly platformMigratorUrl: string | undefined;
  readonly tenantMigratorUrl: string | undefined;
}

/**
 * Removes the test institutions whose slug starts with `prefix`. A prefix is required and must look like a test's
 * (`e2e-`, `prov-`, `susp-`, `exp-`, `plc-`, `ded-`, `prof-`, `org-`, `imp-`, `stf-`, `sim-`, `cat-`, `crs-`,
 * `key-`, `iso-`, `cache-`, `bk-`, `cur-`, `sbx-`, `swp-`: the route sweep's own), or be a test drill's whole slug, whose year is in the 9000s: nothing else is ever pruned, a
 * drill someone ran least of all. Returns how many were removed.
 */
export async function pruneTestTenants(urls: CleanupUrls, prefix: string): Promise<number> {
  if (!/^((e2e|prov|susp|ntc|inc|exp|prg|plc|ded|prof|org|imp|stf|sim|cat|crs|key|iso|cache|bk|cur|swp|sbx)-[a-z0-9-]*|shred-drill-9\d{7})$/.test(prefix))
    throw new Error(`refusing to prune tenants by the prefix "${prefix}"`);
  if (!urls.platformMigratorUrl || !urls.tenantMigratorUrl) return 0;
  const platform = createPlatformClient(urls.platformMigratorUrl);
  const shard = createTenantShardClient(urls.tenantMigratorUrl);
  try {
    const tenants = await platform.tenant.findMany({ where: { slug: { startsWith: prefix } }, select: { id: true } });
    if (tenants.length === 0) return 0;
    for (const t of tenants) {
      await withTenantTx(shard, t.id, async (tx) => {
        for (const table of TENANT_TABLES) {
          if (table === 'appointment') await tx.$executeRawUnsafe(`DELETE FROM appointment WHERE tenant_id = $1::uuid AND covers_appointment_id IS NOT NULL`, t.id);
          await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, t.id);
        }
        // A unit's parent can't go before its children (RESTRICT): leaves first, until none is left.
        for (;;) {
          const n = await tx.$executeRaw`
            DELETE FROM org_unit o WHERE o.tenant_id = ${t.id}::uuid
              AND NOT EXISTS (SELECT 1 FROM org_unit c WHERE c.tenant_id = o.tenant_id AND c.parent_id = o.id)`;
          if (n === 0) break;
        }
        for (const table of AFTER_UNITS) await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, t.id);
      }, { timeoutMs: CLEANUP_TX_MS });
    }
    const ids = tenants.map((t) => t.id);
    await platform.$transaction(async (tx) => {
      await tx.provisioningJob.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.platformTenantSuspension.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.platformNoticeDelivery.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.platformIncidentTenant.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.platformOffboardingWarning.deleteMany({ where: { offboarding: { tenantId: { in: ids } } } });
      await tx.platformTenantOffboarding.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.platformTenantExport.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.platformTenantPurge.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.tenantProfileAssignment.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.tenantProduct.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.keyDestruction.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.keyReencryption.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.tenantDataKey.deleteMany({ where: { tenantId: { in: ids } } });
      // Spec 0051: sandboxes before the institutions they're of.
      await tx.tenantSandbox.deleteMany({ where: { tenantId: { in: ids } } });
      await tx.tenant.deleteMany({ where: { id: { in: ids }, kind: 'SANDBOX' } });
      await tx.tenant.deleteMany({ where: { id: { in: ids } } });
    });
    return ids.length;
  } finally {
    await Promise.all([platform.$disconnect(), shard.$disconnect()]);
  }
}
