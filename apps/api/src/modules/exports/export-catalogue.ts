// Spec 0038 Q7, Q-B3: what the institution's export holds, table by table and column by column. Every tenant table and
// every column is here, either exported or left out with its reason; `export-catalogue.int.spec.ts` reads the
// database's own catalogue and fails on any that isn't, so a new column can't slip into an export (or out of one)
// unclassified. Nothing here lets anyone sign in: no password, token, code or recovery hash, authenticator secret,
// session, challenge or outbox payload.
//
// Each table's SELECT is its own static SQL (tagged templates, no identifier interpolation), as encrypted-columns.ts.
import type { TenantTx } from '@univarse/db';
import { contactAad } from '../identity/contact.service.js';

/** Why a whole table, or one column, stays out. */
export type Exclusion = 'secret' | 'session' | 'plumbing';

export interface ExportedTable {
  readonly table: string;
  /** The columns written, in this order, by their database names. */
  readonly columns: readonly string[];
  /** The columns left out, each with why. */
  readonly excluded: Readonly<Record<string, Exclusion>>;
  /** Encrypted columns that are decrypted into the export, under the name without `_enc`, with their AAD. */
  readonly decrypted?: Readonly<Record<string, (tenantId: string, row: Record<string, unknown>) => string>>;
  /** Up to `limit` rows after `afterId`, in id order, every exported column. Read inside the export's snapshot. */
  page(tx: TenantTx, tenantId: string, afterId: string, limit: number): Promise<Record<string, unknown>[]>;
}

/** Tables left out entirely, with why. */
export const EXCLUDED_TABLES: Readonly<Record<string, Exclusion>> = {
  session: 'session',
  mfa_challenge: 'session',
  recovery_code: 'secret',
  // Spec 0050 Q11: a payment provider's keys. Which are set shows on the page; their values never leave.
  integration_secret: 'secret',
  one_time_token: 'secret',
  // Delivery bookkeeping; a pending payload may hold a code (spec 0002 B2).
  outbox_event: 'plumbing',
  // Spec 0043 Q14: an import's staged copy of a file the institution already holds, deleted 30 days after the import.
  import_row: 'plumbing',
};

const ZERO = '00000000-0000-0000-0000-000000000000';
export const FIRST_ID = ZERO;

export const EXPORTED_TABLES: readonly ExportedTable[] = [
  {
    table: 'org_unit',
    columns: ['id', 'tenant_id', 'code', 'name', 'description', 'type_id', 'parent_id', 'path', 'state', 'code_locked_at', 'created_at', 'updated_at', 'version'],
    // The request key a create was retried with (spec 0042 Q-A2): meaningless outside the API. (The old `kind`, `type`
    // and `status`, left out since spec 0043 Q18's first step, were dropped by its second.)
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, code, name, description, type_id::text, parent_id::text, path, state::text,
        code_locked_at, created_at, updated_at, version
      FROM org_unit WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  // Spec 0042: the institution's unit types, their rules, every code it has used, and its structure's history.
  {
    table: 'org_unit_type',
    columns: ['id', 'tenant_id', 'key', 'name', 'kind', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, kind::text, sort_order, status::text, created_at, updated_at, version
      FROM org_unit_type WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'org_unit_type_rule',
    columns: ['id', 'tenant_id', 'parent_type_id', 'child_type_id'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, parent_type_id::text, child_type_id::text
      FROM org_unit_type_rule WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'org_unit_code',
    columns: ['id', 'tenant_id', 'code', 'unit_id', 'created_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, code, unit_id::text, created_at
      FROM org_unit_code WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'org_unit_change',
    columns: ['id', 'tenant_id', 'seq', 'unit_id', 'kind', 'code', 'name', 'description', 'type_id', 'parent_id', 'state', 'effective_from', 'actor_id', 'reason', 'created_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, seq, unit_id::text, kind::text, code, name, description, type_id::text, parent_id::text, state::text,
        to_char(effective_from, 'YYYY-MM-DD') AS effective_from, actor_id::text, reason, created_at
      FROM org_unit_change WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'user_account',
    columns: ['id', 'tenant_id', 'username', 'email', 'email_verified_at', 'phone', 'display_name', 'password_reset_required', 'status', 'failed_login_count', 'locked_until', 'last_login_at', 'created_at', 'updated_at', 'version'],
    excluded: { password_hash: 'secret' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, username, email, email_verified_at, phone, display_name, password_reset_required, status::text,
        failed_login_count, locked_until, last_login_at, created_at, updated_at, version
      FROM user_account WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'contact_change',
    columns: ['id', 'tenant_id', 'user_id', 'channel', 'kind', 'status', 'requested_by', 'new_address', 'old_address', 'old_address_wrong', 'attempts', 'expires_at', 'confirmed_at', 'undo_until', 'undo_attempts', 'undone_at', 'blanked_at', 'created_at'],
    excluded: { code_hash: 'secret', undo_hash: 'secret', new_address_hash: 'secret', old_address_hash: 'secret' },
    decrypted: {
      new_address_enc: (tenantId, row) => contactAad(tenantId, String(row.id), 'new'),
      old_address_enc: (tenantId, row) => contactAad(tenantId, String(row.id), 'old'),
    },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, user_id::text, channel::text, kind::text, status::text, requested_by::text, new_address_enc, old_address_enc,
        old_address_wrong, attempts, expires_at, confirmed_at, undo_until, undo_attempts, undone_at, blanked_at, created_at
      FROM contact_change WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'mfa_factor',
    columns: ['id', 'tenant_id', 'user_id', 'type', 'label', 'confirmed_at', 'last_used_at', 'last_used_step', 'created_at'],
    excluded: { secret_enc: 'secret' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, user_id::text, type::text, label, confirmed_at, last_used_at, last_used_step, created_at
      FROM mfa_factor WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'role',
    columns: ['id', 'tenant_id', 'key', 'name', 'description', 'is_system', 'permissions', 'grantable_at', 'direct_grant', 'grantable_unit_kinds', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, description, is_system, permissions, grantable_at::text[] AS grantable_at, direct_grant,
        grantable_unit_kinds::text[] AS grantable_unit_kinds, created_at, updated_at, version
      FROM role WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'role_assignment',
    columns: ['id', 'tenant_id', 'user_id', 'role_id', 'scope_type', 'scope_id', 'valid_from', 'valid_to', 'granted_by_id', 'reason', 'revoked_at', 'revoked_effective_at', 'revoked_by_id', 'revoke_reason', 'appointment_id', 'created_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, user_id::text, role_id::text, scope_type::text, scope_id::text, valid_from, valid_to, granted_by_id::text,
        reason, revoked_at, revoked_effective_at, revoked_by_id::text, revoke_reason, appointment_id::text, created_at
      FROM role_assignment WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  // Spec 0044: the staff records. Each request key a create was retried with is meaningless outside the API.
  {
    table: 'staff_category',
    columns: ['id', 'tenant_id', 'key', 'name', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, sort_order, status::text, created_at, updated_at, version
      FROM staff_category WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'staff_cadre',
    columns: ['id', 'tenant_id', 'category_id', 'key', 'name', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, category_id::text, key, name, sort_order, status::text, created_at, updated_at, version
      FROM staff_cadre WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'staff_rank',
    columns: ['id', 'tenant_id', 'cadre_id', 'key', 'name', 'other_titles', 'position', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, cadre_id::text, key, name, other_titles, position, status::text, created_at, updated_at, version
      FROM staff_rank WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'staff_grade',
    columns: ['id', 'tenant_id', 'key', 'name', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, sort_order, status::text, created_at, updated_at, version
      FROM staff_grade WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'employment_type',
    columns: ['id', 'tenant_id', 'key', 'name', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, sort_order, status::text, created_at, updated_at, version
      FROM employment_type WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'employment_status',
    columns: ['id', 'tenant_id', 'key', 'name', 'status_class', 'is_final', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, status_class::text, is_final, sort_order, status::text, created_at, updated_at, version
      FROM employment_status WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'staff_profile',
    columns: ['id', 'tenant_id', 'user_id', 'staff_number', 'title', 'surname', 'first_name', 'other_names', 'category_id', 'cadre_id', 'rank_id', 'grade_id', 'employment_type_id', 'status_id', 'primary_unit_id', 'last_invited_at', 'created_at', 'updated_at', 'version'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, user_id::text, staff_number, title, surname, first_name, other_names, category_id::text, cadre_id::text, rank_id::text, grade_id::text, employment_type_id::text, status_id::text, primary_unit_id::text, last_invited_at, created_at, updated_at, version
      FROM staff_profile WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'staff_number',
    columns: ['id', 'tenant_id', 'number', 'staff_id', 'created_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, number, staff_id::text, created_at
      FROM staff_number WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'staff_unit',
    columns: ['id', 'tenant_id', 'staff_id', 'unit_id', 'is_primary', 'starts_on', 'recorded_at', 'added_by_id', 'reason', 'ends_on', 'ended_recorded_at', 'ended_by_id', 'end_reason'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, staff_id::text, unit_id::text, is_primary, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, recorded_at, added_by_id::text, reason, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, ended_recorded_at, ended_by_id::text, end_reason
      FROM staff_unit WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'staff_change',
    columns: ['id', 'tenant_id', 'seq', 'staff_id', 'field', 'before', 'after', 'effective_on', 'recorded_at', 'actor_id', 'reason'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, seq, staff_id::text, field, before, after, to_char(effective_on, 'YYYY-MM-DD') AS effective_on, recorded_at, actor_id::text, reason
      FROM staff_change WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'account_hold',
    columns: ['id', 'tenant_id', 'user_id', 'reason', 'effective_on', 'placed_at', 'placed_by_id', 'restore_to', 'lifted_at', 'lifted_by_id', 'lift_reason'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, user_id::text, reason::text, to_char(effective_on, 'YYYY-MM-DD') AS effective_on, placed_at, placed_by_id::text, restore_to::text, lifted_at, lifted_by_id::text, lift_reason
      FROM account_hold WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'staff_email_change',
    columns: ['id', 'tenant_id', 'staff_id', 'new_email', 'state', 'requested_by_id', 'requested_at', 'decided_by_id', 'decided_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, staff_id::text, new_email, state::text, requested_by_id::text, requested_at, decided_by_id::text, decided_at, version
      FROM staff_email_change WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'office',
    columns: ['id', 'tenant_id', 'key', 'name', 'scope', 'on_programme', 'single_holder', 'role_id', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, scope::text, on_programme, single_holder, role_id::text, sort_order, status::text, created_at, updated_at, version
      FROM office WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'office_unit_type',
    columns: ['id', 'tenant_id', 'office_id', 'unit_type_id'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, office_id::text, unit_type_id::text
      FROM office_unit_type WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'appointment',
    columns: ['id', 'tenant_id', 'office_id', 'staff_id', 'unit_id', 'programme_id', 'starts_on', 'ends_on', 'ended_at', 'acting', 'covers_appointment_id', 'cancelled_at', 'reason', 'appointed_by_id', 'created_at', 'updated_at', 'version'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, office_id::text, staff_id::text, unit_id::text, programme_id::text, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, ended_at, acting, covers_appointment_id::text, cancelled_at, reason, appointed_by_id::text, created_at, updated_at, version
      FROM appointment WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'appointment_change',
    columns: ['id', 'tenant_id', 'seq', 'appointment_id', 'kind', 'ends_on', 'ended_at', 'recorded_at', 'actor_id', 'reason'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, seq, appointment_id::text, kind::text, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, ended_at, recorded_at, actor_id::text, reason
      FROM appointment_change WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'governance_body',
    columns: ['id', 'tenant_id', 'key', 'name', 'kind', 'function', 'scope', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, kind::text, function, scope::text, sort_order, status::text, created_at, updated_at, version
      FROM governance_body WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'governance_membership',
    columns: ['id', 'tenant_id', 'body_id', 'staff_id', 'unit_id', 'position', 'ex_officio', 'starts_on', 'ends_on', 'reason', 'added_by_id', 'recorded_at', 'ended_by_id', 'ended_at', 'end_reason'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, body_id::text, staff_id::text, unit_id::text, position::text, ex_officio, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, reason, added_by_id::text, recorded_at, ended_by_id::text, ended_at, end_reason
      FROM governance_membership WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  // Spec 0047: the institution's academic lists, its programmes with their history, and their accreditation.
  {
    table: 'qualification',
    columns: ['id', 'tenant_id', 'key', 'abbreviation', 'name', 'family', 'award', 'regulators', 'offered', 'sort_order', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, abbreviation, name, family, award, regulators, offered, sort_order, created_at, updated_at, version
      FROM qualification WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'qualification_level',
    columns: ['id', 'tenant_id', 'qualification_id', 'position', 'label'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, qualification_id::text, position, label
      FROM qualification_level WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'entry_mode',
    columns: ['id', 'tenant_id', 'key', 'name', 'families', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, families, sort_order, status::text, created_at, updated_at, version
      FROM entry_mode WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'course_level',
    columns: ['id', 'tenant_id', 'key', 'name', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, sort_order, status::text, created_at, updated_at, version
      FROM course_level WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'course_tag',
    columns: ['id', 'tenant_id', 'key', 'name', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, sort_order, status::text, created_at, updated_at, version
      FROM course_tag WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'teaching_subject',
    columns: ['id', 'tenant_id', 'key', 'name', 'code', 'unit_id', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, code, unit_id::text, sort_order, status::text, created_at, updated_at, version
      FROM teaching_subject WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'programme',
    columns: ['id', 'tenant_id', 'code', 'name', 'description', 'qualification_id', 'study_mode', 'owner_id', 'normal_semesters', 'min_semesters', 'max_semesters', 'graduation_units', 'first_session', 'status', 'code_locked_at', 'created_at', 'updated_at', 'version'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, code, name, description, qualification_id::text, study_mode::text, owner_id::text, normal_semesters, min_semesters, max_semesters, graduation_units, first_session, status::text, code_locked_at, created_at, updated_at, version
      FROM programme WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'programme_code',
    columns: ['id', 'tenant_id', 'code', 'programme_id', 'created_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, code, programme_id::text, created_at
      FROM programme_code WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'programme_participant',
    columns: ['id', 'tenant_id', 'programme_id', 'unit_id'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, programme_id::text, unit_id::text
      FROM programme_participant WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'programme_entry_route',
    columns: ['id', 'tenant_id', 'programme_id', 'entry_mode_id', 'entry_level', 'duration_semesters'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, programme_id::text, entry_mode_id::text, entry_level, duration_semesters
      FROM programme_entry_route WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'programme_option',
    columns: ['id', 'tenant_id', 'programme_id', 'name', 'code', 'first_subject_id', 'second_subject_id', 'double_major', 'sort_order', 'status', 'created_at', 'updated_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, programme_id::text, name, code, first_subject_id::text, second_subject_id::text, double_major, sort_order, status::text, created_at, updated_at
      FROM programme_option WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'programme_progression',
    columns: ['id', 'tenant_id', 'from_programme_id', 'to_programme_id', 'conditions'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, from_programme_id::text, to_programme_id::text, conditions
      FROM programme_progression WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'programme_change',
    columns: ['id', 'tenant_id', 'seq', 'programme_id', 'kinds', 'code', 'name', 'description', 'qualification_id', 'study_mode', 'owner_id', 'normal_semesters', 'min_semesters', 'max_semesters', 'graduation_units', 'first_session', 'status', 'parts', 'effective_from', 'actor_id', 'reason', 'created_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, seq, programme_id::text, kinds::text[] AS kinds, code, name, description, qualification_id::text, study_mode::text, owner_id::text, normal_semesters, min_semesters, max_semesters, graduation_units, first_session, status::text, parts, to_char(effective_from, 'YYYY-MM-DD') AS effective_from, actor_id::text, reason, created_at
      FROM programme_change WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'accreditation_record',
    columns: ['id', 'tenant_id', 'programme_id', 'regulator', 'decision', 'decided_on', 'reference', 'valid_from', 'valid_to', 'review_on', 'conditions', 'recorded_by_id', 'created_at', 'voided_at', 'voided_by_id', 'void_reason'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, programme_id::text, regulator, decision::text, to_char(decided_on, 'YYYY-MM-DD') AS decided_on, reference, to_char(valid_from, 'YYYY-MM-DD') AS valid_from, to_char(valid_to, 'YYYY-MM-DD') AS valid_to, to_char(review_on, 'YYYY-MM-DD') AS review_on, conditions, recorded_by_id::text, created_at, voided_at, voided_by_id::text, void_reason
      FROM accreditation_record WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'course',
    columns: ['id', 'tenant_id', 'code', 'title', 'description', 'credit_units', 'level_id', 'usual_semester', 'owner_id', 'status', 'code_locked_at', 'created_at', 'updated_at', 'version'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, code, title, description, credit_units, level_id::text, usual_semester, owner_id::text, status::text, code_locked_at, created_at, updated_at, version
      FROM course WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'course_tag_link',
    columns: ['id', 'tenant_id', 'course_id', 'tag_id'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, course_id::text, tag_id::text
      FROM course_tag_link WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'course_contact_hours',
    columns: ['id', 'tenant_id', 'course_id', 'component', 'hours', 'per'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, course_id::text, component::text, hours::text, per::text
      FROM course_contact_hours WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'course_change',
    columns: ['id', 'tenant_id', 'seq', 'course_id', 'kinds', 'code', 'title', 'description', 'credit_units', 'level_id', 'usual_semester', 'owner_id', 'status', 'parts', 'effective_from', 'actor_id', 'reason', 'created_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, seq, course_id::text, kinds::text[] AS kinds, code, title, description, credit_units, level_id::text, usual_semester, owner_id::text, status::text, parts, to_char(effective_from, 'YYYY-MM-DD') AS effective_from, actor_id::text, reason, created_at
      FROM course_change WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'course_equivalence',
    columns: ['id', 'tenant_id', 'status', 'one_way', 'applies_from', 'ends_from', 'created_at', 'updated_at', 'version'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, status::text, one_way, applies_from, ends_from, created_at, updated_at, version
      FROM course_equivalence WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'course_equivalence_course',
    columns: ['id', 'tenant_id', 'equivalence_id', 'course_id', 'side'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, equivalence_id::text, course_id::text, side::text
      FROM course_equivalence_course WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'course_equivalence_programme',
    columns: ['id', 'tenant_id', 'equivalence_id', 'programme_id'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, equivalence_id::text, programme_id::text
      FROM course_equivalence_programme WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'course_equivalence_decision',
    columns: ['id', 'tenant_id', 'equivalence_id', 'kind', 'status', 'ends_from', 'reason', 'proposed_by_id', 'proposed_at', 'decided_by_id', 'decided_at', 'body', 'decided_on', 'reference', 'rejection_reason'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, equivalence_id::text, kind::text, status::text, ends_from, reason, proposed_by_id::text, proposed_at, decided_by_id::text, decided_at, body, to_char(decided_on, 'YYYY-MM-DD') AS decided_on, reference, rejection_reason
      FROM course_equivalence_decision WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  // Spec 0049: the academic calendar, Core's.
  {
    table: 'calendar_period_type',
    columns: ['id', 'tenant_id', 'key', 'name', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, sort_order, status::text, created_at, updated_at, version
      FROM calendar_period_type WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'calendar_window_type',
    columns: ['id', 'tenant_id', 'key', 'name', 'needs_period', 'sort_order', 'status', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, name, needs_period, sort_order, status::text, created_at, updated_at, version
      FROM calendar_window_type WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'academic_session',
    columns: ['id', 'tenant_id', 'name', 'start_day', 'end_day', 'status', 'scheduled_at', 'activated_at', 'activated_by_id', 'completed_at', 'archived_at', 'created_by_id', 'created_at', 'updated_at', 'version'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, name, to_char(start_day, 'YYYY-MM-DD') AS start_day, to_char(end_day, 'YYYY-MM-DD') AS end_day, status::text, scheduled_at, activated_at, activated_by_id::text, completed_at, archived_at, created_by_id::text, created_at, updated_at, version
      FROM academic_session WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'academic_period',
    columns: ['id', 'tenant_id', 'session_id', 'type_key', 'number', 'name', 'start_day', 'end_day', 'status', 'started_at', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, session_id::text, type_key, number, name, to_char(start_day, 'YYYY-MM-DD') AS start_day, to_char(end_day, 'YYYY-MM-DD') AS end_day, status::text, started_at, created_at, updated_at, version
      FROM academic_period WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'calendar_window',
    columns: ['id', 'tenant_id', 'session_id', 'period_id', 'type_key', 'opens_at', 'closes_at', 'created_by_id', 'created_at', 'updated_at', 'version'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, session_id::text, period_id::text, type_key, opens_at, closes_at, created_by_id::text, created_at, updated_at, version
      FROM calendar_window WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'calendar_window_override',
    columns: ['id', 'tenant_id', 'window_id', 'unit_id', 'programme_id', 'opens_at', 'closes_at', 'reason', 'created_by_id', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, window_id::text, unit_id::text, programme_id::text, opens_at, closes_at, reason, created_by_id::text, created_at, updated_at, version
      FROM calendar_window_override WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'calendar_window_change',
    columns: ['id', 'tenant_id', 'window_id', 'override_id', 'kind', 'unit_id', 'programme_id', 'old_opens_at', 'old_closes_at', 'new_opens_at', 'new_closes_at', 'reason', 'by_id', 'at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, window_id::text, override_id::text, kind::text, unit_id::text, programme_id::text, old_opens_at, old_closes_at, new_opens_at, new_closes_at, reason, by_id::text, at
      FROM calendar_window_change WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    // Spec 0049 PR B: the rollover's runs, their dry runs and who confirmed what. A worker's claim and the requests' keys
    // are meaningless outside the API.
    table: 'rollover_run',
    columns: ['id', 'tenant_id', 'source_session_id', 'target_name', 'target_session_id', 'status', 'plan', 'plan_digest', 'started_by_id', 'confirmed_by_id', 'confirmed_at', 'runner_id', 'activation_by_id', 'activation_at', 'activation_digest', 'ended_at', 'failure', 'failed_operation', 'lease_until', 'attempts', 'created_at', 'updated_at', 'version'],
    excluded: { creation_key: 'plumbing', confirm_key: 'plumbing', lease_token: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, source_session_id::text, target_name, target_session_id::text, status::text, plan, plan_digest, started_by_id::text, confirmed_by_id::text, confirmed_at,
        runner_id::text, activation_by_id::text, activation_at, activation_digest, ended_at, failure, failed_operation, lease_until, attempts, created_at, updated_at, version
      FROM rollover_run WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'rollover_operation',
    columns: ['id', 'tenant_id', 'run_id', 'position', 'key', 'status', 'result', 'failure', 'done_at', 'created_at', 'updated_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, run_id::text, position, key, status::text, result, failure, done_at, created_at, updated_at
      FROM rollover_operation WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  // Spec 0048: curricula, Academics'.
  {
    table: 'curriculum_version',
    columns: ['id', 'tenant_id', 'programme_id', 'label', 'cohort', 'edition', 'notes', 'copied_from_id', 'status', 'submitted_at', 'published_at', 'created_by_id', 'created_at', 'updated_at', 'version'],
    excluded: { creation_key: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, programme_id::text, label, cohort, edition, notes, copied_from_id::text, status::text, submitted_at, published_at, created_by_id::text, created_at, updated_at, version
      FROM curriculum_version WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'curriculum_group',
    columns: ['id', 'tenant_id', 'version_id', 'key', 'name', 'level', 'semester', 'period_type', 'min_courses', 'max_courses', 'min_units', 'max_units', 'option_ids', 'sort_order'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, version_id::text, key, name, level, semester, period_type, min_courses, max_courses, min_units, max_units, option_ids::text[] AS option_ids, sort_order
      FROM curriculum_group WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'curriculum_entry',
    columns: ['id', 'tenant_id', 'version_id', 'course_id', 'level', 'semester', 'period_type', 'kind', 'group_key', 'option_ids', 'sort_order', 'published_code', 'published_title', 'published_units'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, version_id::text, course_id::text, level, semester, period_type, kind::text, group_key, option_ids::text[] AS option_ids, sort_order, published_code, published_title, published_units
      FROM curriculum_entry WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'curriculum_rule',
    columns: ['id', 'tenant_id', 'version_id', 'course_id', 'kind', 'condition'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, version_id::text, course_id::text, kind::text, condition
      FROM curriculum_rule WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'curriculum_requirement',
    columns: ['id', 'tenant_id', 'version_id', 'kind', 'level', 'semester', 'period_type', 'duration_amount', 'duration_per', 'course_id', 'conditions', 'sort_order'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, version_id::text, kind::text, level, semester, period_type, duration_amount, duration_per::text, course_id::text, conditions, sort_order
      FROM curriculum_requirement WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'approval_chain',
    columns: ['id', 'tenant_id', 'key', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, updated_at, version FROM approval_chain WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'approval_stage',
    columns: ['id', 'tenant_id', 'chain_id', 'position', 'holder_kind', 'holder_key', 'enabled'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, chain_id::text, position, holder_kind::text, holder_key, enabled
      FROM approval_stage WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'curriculum_submission',
    columns: ['id', 'tenant_id', 'version_id', 'number', 'submitted_by_id', 'submitted_at', 'stages', 'stage', 'status', 'closed_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, version_id::text, number, submitted_by_id::text, submitted_at, stages, stage, status::text, closed_at
      FROM curriculum_submission WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'curriculum_decision',
    columns: ['id', 'tenant_id', 'submission_id', 'stage', 'kind', 'decided_by_id', 'decided_at', 'comment', 'body_decided_on', 'body_reference'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, submission_id::text, stage, kind::text, decided_by_id::text, decided_at, comment, to_char(body_decided_on, 'YYYY-MM-DD') AS body_decided_on, body_reference
      FROM curriculum_decision WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'curriculum_regulator_decision',
    columns: ['id', 'tenant_id', 'version_id', 'regulator', 'outcome', 'decided_on', 'reference', 'conditions', 'recorded_by_id', 'recorded_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, version_id::text, regulator, outcome::text, to_char(decided_on, 'YYYY-MM-DD') AS decided_on, reference, conditions, recorded_by_id::text, recorded_at
      FROM curriculum_regulator_decision WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    // Spec 0048 D2a: which file is on which decision; the files themselves are file_object's.
    table: 'curriculum_document',
    columns: ['id', 'tenant_id', 'version_id', 'decision_id', 'regulator_decision_id', 'file_id', 'position', 'created_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, version_id::text, decision_id::text, regulator_decision_id::text, file_id::text, position, created_at
      FROM curriculum_document WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    // Q14: the institution receives its audit chain, hashes included, so it can check the chain itself.
    table: 'audit_event',
    columns: ['id', 'tenant_id', 'seq', 'occurred_at', 'actor_type', 'actor_id', 'action', 'entity_type', 'entity_id', 'before', 'after', 'reason', 'ip', 'user_agent', 'request_id', 'prev_hash', 'hash'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, seq, occurred_at, actor_type, actor_id::text, action, entity_type, entity_id::text, before, after, reason,
        ip, user_agent, request_id, prev_hash, hash
      FROM audit_event WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'setting',
    columns: ['id', 'tenant_id', 'key', 'scope_key', 'value', 'updated_by', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, key, scope_key, value, updated_by::text, created_at, updated_at, version
      FROM setting WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    // Spec 0041 Q4: the profile the institution was assigned, as it was. Its own configuration, so it goes with it.
    table: 'institution_profile',
    columns: ['id', 'tenant_id', 'template', 'template_version', 'content_hash', 'profile', 'source', 'assigned_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, template, template_version, content_hash, profile, source::text, assigned_at
      FROM institution_profile WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'file_object',
    columns: ['id', 'tenant_id', 'bucket_key', 'original_name', 'mime', 'size_bytes', 'sha256', 'scan_status', 'classification', 'owner_type', 'owner_id', 'uploaded_by_id', 'created_at', 'state', 'detected_type', 'rejection_reason', 'scan_signature', 'scan_attempts', 'next_scan_at', 'lease_until', 'quarantine_key', 'clean_key', 'reserved_bytes', 'upload_expires_at', 'completed_at', 'scanned_at', 'deleted_at', 'updated_at', 'traceparent'],
    // A worker's claim on a scan: meaningless outside it.
    excluded: { lease_token: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, bucket_key, original_name, mime, size_bytes, sha256, scan_status::text, classification::text, owner_type,
        owner_id::text, uploaded_by_id::text, created_at, state::text, detected_type, rejection_reason, scan_signature, scan_attempts, next_scan_at,
        lease_until, quarantine_key, clean_key, reserved_bytes, upload_expires_at, completed_at, scanned_at, deleted_at, updated_at, traceparent
      FROM file_object WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'sequence',
    columns: ['id', 'tenant_id', 'name', 'next_value', 'updated_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, name, next_value, updated_at
      FROM sequence WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'notice_dismissal',
    columns: ['id', 'tenant_id', 'user_id', 'notice_id', 'dismissed_at'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, user_id::text, notice_id::text, dismissed_at
      FROM notice_dismissal WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'data_export',
    columns: ['id', 'tenant_id', 'state', 'requested_by', 'requested_at', 'attempts', 'lease_until', 'object_key', 'size_bytes', 'sha256', 'tables', 'rows', 'files', 'started_at', 'ready_at', 'expires_at', 'failed_at', 'expired_at', 'last_error', 'updated_at', 'version'],
    excluded: { passphrase_enc: 'secret', lease_token: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, state::text, requested_by::text, requested_at, attempts, lease_until, object_key, size_bytes, sha256, tables,
        rows, files, started_at, ready_at, expires_at, failed_at, expired_at, last_error, updated_at, version
      FROM data_export WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    // Spec 0043: the institution's imports, as records: who, when, which file, the mapping, the counts.
    table: 'import_job',
    columns: ['id', 'tenant_id', 'importer', 'file_id', 'file_sha256', 'state', 'created_by', 'created_at', 'sheets', 'mapping', 'rows', 'to_create', 'existing', 'skipped', 'errors', 'takes_effect', 'skip_errors', 'committed_by', 'committed_at', 'created_count', 'failure', 'commit_problem', 'attempts', 'lease_until', 'expires_at', 'ended_at', 'purge_after', 'rows_purged_at', 'updated_at', 'version', 'batches', 'batches_done', 'held', 'tally'],
    // A worker's claim on a step, and the commit request's key: meaningless outside the API. Spec 0044: the values the
    // rows hold, summarised for the bridge, are the rows' (not exported either).
    excluded: { lease_token: 'plumbing', commit_key: 'plumbing', value_summary: 'plumbing' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, importer, file_id::text, file_sha256, state::text, created_by::text, created_at, sheets, mapping, rows, to_create, existing,
        skipped, errors, takes_effect, skip_errors, committed_by::text, committed_at, created_count, failure, commit_problem, attempts, lease_until, expires_at,
        ended_at, purge_after, rows_purged_at, updated_at, version, batches, batches_done, held, tally
      FROM import_job WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'import_mapping',
    columns: ['id', 'tenant_id', 'importer', 'name', 'signature', 'mapping', 'saved_by', 'saved_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, importer, name, signature, mapping, saved_by::text, saved_at, version
      FROM import_mapping WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  // Spec 0050: the payment connections' public values, and how the institution's messages are signed.
  {
    table: 'integration_connection',
    columns: ['id', 'tenant_id', 'provider', 'mode', 'public_values', 'removed_at', 'updated_by_id', 'created_at', 'updated_at', 'version'],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, provider, mode::text, public_values, removed_at, updated_by_id::text, created_at, updated_at, version
      FROM integration_connection WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  {
    table: 'messaging_identity',
    columns: ['id', 'tenant_id', 'sender_id', 'sender_status', 'sender_requested_at', 'email_name', 'reply_to', 'reply_to_confirmed_at', 'pending_reply_to', 'pending_expires_at', 'pending_attempts', 'updated_by_id', 'created_at', 'updated_at', 'version'],
    excluded: { pending_code_hash: 'secret' },
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, sender_id, sender_status::text, sender_requested_at, email_name::text, reply_to, reply_to_confirmed_at, pending_reply_to,
        pending_expires_at, pending_attempts, updated_by_id::text, created_at, updated_at, version
      FROM messaging_identity WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
  // Every version with its own logo, so an old document's letterhead can be drawn again from the export.
  {
    table: 'letterhead_version',
    columns: [
      'id', 'tenant_id', 'status', 'number', 'motto', 'address', 'phones', 'email', 'website', 'registered_name', 'colour', 'logo', 'logo_mime', 'logo_sha256', 'template',
      'updated_by_id', 'published_by_id', 'published_at', 'created_at', 'updated_at', 'version',
    ],
    excluded: {},
    page: (tx, tenantId, afterId, limit) => tx.$queryRaw`
      SELECT id::text, tenant_id::text, status::text, number, motto, address, phones, email, website, registered_name, colour, logo, logo_mime, logo_sha256, template,
        updated_by_id::text, published_by_id::text, published_at, created_at, updated_at, version
      FROM letterhead_version WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid ORDER BY id LIMIT ${limit}`,
  },
];

/** A row as one JSON line: dates as ISO 8601, binary as hex, large integers as strings; encrypted values decrypted. */
export function jsonValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  if (Array.isArray(v)) return v.map(jsonValue);
  return v;
}
