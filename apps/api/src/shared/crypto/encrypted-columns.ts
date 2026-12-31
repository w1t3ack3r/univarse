// Every field-encrypted column in the tenant schema (spec 0006 PR B). The key sweep re-encrypts these
// on rotation and the v1 migration, and the retired-key check counts them. A test discovers every
// `*_enc` column in the catalog and fails if one is missing here. Each entry has its own static SQL
// (tagged templates only, no identifier interpolation).
import type { TenantTx } from '@univarse/db';
import { contactAad } from '../../modules/identity/contact.service.js';
import { mfaSecretAad } from '../../modules/identity/mfa.service.js';
import { exportPassphraseAad } from '../../modules/exports/export-keys.js';
import { integrationSecretAad } from '../../modules/integrations/secret-aad.js';
import { outboxAad } from '../outbox/outbox.js';

/** One encrypted value, locked for re-encryption, with the AAD it was sealed under. */
export interface LockedValue {
  readonly id: string;
  readonly value: string;
  readonly aad: string;
}

/** Count of values per cipher format and key version (`v1` rows: version = legacy key id). */
export interface VersionCount {
  readonly format: string;
  readonly version: string;
  readonly n: number;
}

export interface EncryptedColumn {
  readonly table: string;
  readonly column: string;
  /**
   * Up to `limit` values NOT on `activePrefix` (e.g. `v2:3:%`) with id > `afterId`, in id order,
   * locked FOR UPDATE SKIP LOCKED. The cursor lets a pass move past values it had to skip.
   */
  lockStale(tx: TenantTx, tenantId: string, activePrefix: string, afterId: string, limit: number): Promise<LockedValue[]>;
  /** Compare-and-swap: replaces the value only if it is still `old`. Returns rows changed (0 or 1). */
  swap(tx: TenantTx, tenantId: string, id: string, old: string, next: string): Promise<number>;
  count(tx: TenantTx, tenantId: string): Promise<VersionCount[]>;
  /** Spec 0020 B-14: up to `limit` values with their AAD, read only (no lock), for a restore's decrypt check. */
  sample(tx: TenantTx, tenantId: string, limit: number): Promise<LockedValue[]>;
}

export const ENCRYPTED_COLUMNS: readonly EncryptedColumn[] = [
  {
    table: 'mfa_factor',
    column: 'secret_enc',
    async lockStale(tx, tenantId, activePrefix, afterId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string; user_id: string }[]>`
        SELECT id::text, secret_enc AS value, user_id::text FROM mfa_factor
        WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid AND secret_enc NOT LIKE ${activePrefix}
        ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: mfaSecretAad(tenantId, r.user_id) }));
    },
    swap: (tx, tenantId, id, old, next) =>
      tx.$executeRaw`UPDATE mfa_factor SET secret_enc = ${next}
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND secret_enc = ${old}`,
    count: (tx, tenantId) =>
      tx.$queryRaw<VersionCount[]>`
        SELECT split_part(secret_enc, ':', 1) AS format, split_part(secret_enc, ':', 2) AS version, count(*)::int AS n
        FROM mfa_factor WHERE tenant_id = ${tenantId}::uuid GROUP BY 1, 2`,
    async sample(tx, tenantId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string; user_id: string }[]>`
        SELECT id::text, secret_enc AS value, user_id::text FROM mfa_factor
        WHERE tenant_id = ${tenantId}::uuid ORDER BY id LIMIT ${limit}`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: mfaSecretAad(tenantId, r.user_id) }));
    },
  },
  {
    // NULL once delivered (spec 0002 B2): only pending and dead events hold a payload.
    table: 'outbox_event',
    column: 'payload_enc',
    async lockStale(tx, tenantId, activePrefix, afterId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
        SELECT id::text, payload_enc AS value FROM outbox_event
        WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid AND payload_enc IS NOT NULL AND payload_enc NOT LIKE ${activePrefix}
        ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: outboxAad(tenantId, r.id) }));
    },
    swap: (tx, tenantId, id, old, next) =>
      tx.$executeRaw`UPDATE outbox_event SET payload_enc = ${next}
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND payload_enc = ${old}`,
    count: (tx, tenantId) =>
      tx.$queryRaw<VersionCount[]>`
        SELECT split_part(payload_enc, ':', 1) AS format, split_part(payload_enc, ':', 2) AS version, count(*)::int AS n
        FROM outbox_event WHERE tenant_id = ${tenantId}::uuid AND payload_enc IS NOT NULL GROUP BY 1, 2`,
    async sample(tx, tenantId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
        SELECT id::text, payload_enc AS value FROM outbox_event
        WHERE tenant_id = ${tenantId}::uuid AND payload_enc IS NOT NULL ORDER BY id LIMIT ${limit}`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: outboxAad(tenantId, r.id) }));
    },
  },
  {
    // Spec 0032 Q12: NULL once blanked, and for an account that had no address.
    table: 'contact_change',
    column: 'new_address_enc',
    async lockStale(tx, tenantId, activePrefix, afterId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
        SELECT id::text, new_address_enc AS value FROM contact_change
        WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid AND new_address_enc IS NOT NULL AND new_address_enc NOT LIKE ${activePrefix}
        ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: contactAad(tenantId, r.id, 'new') }));
    },
    swap: (tx, tenantId, id, old, next) =>
      tx.$executeRaw`UPDATE contact_change SET new_address_enc = ${next}
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND new_address_enc = ${old}`,
    count: (tx, tenantId) =>
      tx.$queryRaw<VersionCount[]>`
        SELECT split_part(new_address_enc, ':', 1) AS format, split_part(new_address_enc, ':', 2) AS version, count(*)::int AS n
        FROM contact_change WHERE tenant_id = ${tenantId}::uuid AND new_address_enc IS NOT NULL GROUP BY 1, 2`,
    async sample(tx, tenantId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
        SELECT id::text, new_address_enc AS value FROM contact_change
        WHERE tenant_id = ${tenantId}::uuid AND new_address_enc IS NOT NULL ORDER BY id LIMIT ${limit}`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: contactAad(tenantId, r.id, 'new') }));
    },
  },
  {
    // Spec 0032 Q12: NULL once blanked, and for an account that had no address.
    table: 'contact_change',
    column: 'old_address_enc',
    async lockStale(tx, tenantId, activePrefix, afterId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
        SELECT id::text, old_address_enc AS value FROM contact_change
        WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid AND old_address_enc IS NOT NULL AND old_address_enc NOT LIKE ${activePrefix}
        ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: contactAad(tenantId, r.id, 'old') }));
    },
    swap: (tx, tenantId, id, old, next) =>
      tx.$executeRaw`UPDATE contact_change SET old_address_enc = ${next}
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND old_address_enc = ${old}`,
    count: (tx, tenantId) =>
      tx.$queryRaw<VersionCount[]>`
        SELECT split_part(old_address_enc, ':', 1) AS format, split_part(old_address_enc, ':', 2) AS version, count(*)::int AS n
        FROM contact_change WHERE tenant_id = ${tenantId}::uuid AND old_address_enc IS NOT NULL GROUP BY 1, 2`,
    async sample(tx, tenantId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
        SELECT id::text, old_address_enc AS value FROM contact_change
        WHERE tenant_id = ${tenantId}::uuid AND old_address_enc IS NOT NULL ORDER BY id LIMIT ${limit}`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: contactAad(tenantId, r.id, 'old') }));
    },
  },
  {
    // Spec 0038 Q8: NULL once the export's archive is sealed, or it has failed. While it waits, a rotation re-seals it.
    table: 'data_export',
    column: 'passphrase_enc',
    async lockStale(tx, tenantId, activePrefix, afterId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
        SELECT id::text, passphrase_enc AS value FROM data_export
        WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid AND passphrase_enc IS NOT NULL AND passphrase_enc NOT LIKE ${activePrefix}
        ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: exportPassphraseAad(tenantId, r.id) }));
    },
    swap: (tx, tenantId, id, old, next) =>
      tx.$executeRaw`UPDATE data_export SET passphrase_enc = ${next}
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND passphrase_enc = ${old}`,
    count: (tx, tenantId) =>
      tx.$queryRaw<VersionCount[]>`
        SELECT split_part(passphrase_enc, ':', 1) AS format, split_part(passphrase_enc, ':', 2) AS version, count(*)::int AS n
        FROM data_export WHERE tenant_id = ${tenantId}::uuid AND passphrase_enc IS NOT NULL GROUP BY 1, 2`,
    async sample(tx, tenantId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string }[]>`
        SELECT id::text, passphrase_enc AS value FROM data_export
        WHERE tenant_id = ${tenantId}::uuid AND passphrase_enc IS NOT NULL ORDER BY id LIMIT ${limit}`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: exportPassphraseAad(tenantId, r.id) }));
    },
  },
  {
    // Spec 0050 Q11: a payment provider's keys. Nothing else in the API reads one back (B7).
    table: 'integration_secret',
    column: 'value_enc',
    async lockStale(tx, tenantId, activePrefix, afterId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string; connection_id: string; field: string }[]>`
        SELECT id::text, value_enc AS value, connection_id::text, field FROM integration_secret
        WHERE tenant_id = ${tenantId}::uuid AND id > ${afterId}::uuid AND value_enc NOT LIKE ${activePrefix}
        ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: integrationSecretAad(tenantId, r.connection_id, r.field) }));
    },
    swap: (tx, tenantId, id, old, next) =>
      tx.$executeRaw`UPDATE integration_secret SET value_enc = ${next}
        WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid AND value_enc = ${old}`,
    count: (tx, tenantId) =>
      tx.$queryRaw<VersionCount[]>`
        SELECT split_part(value_enc, ':', 1) AS format, split_part(value_enc, ':', 2) AS version, count(*)::int AS n
        FROM integration_secret WHERE tenant_id = ${tenantId}::uuid GROUP BY 1, 2`,
    async sample(tx, tenantId, limit) {
      const rows = await tx.$queryRaw<{ id: string; value: string; connection_id: string; field: string }[]>`
        SELECT id::text, value_enc AS value, connection_id::text, field FROM integration_secret
        WHERE tenant_id = ${tenantId}::uuid ORDER BY id LIMIT ${limit}`;
      return rows.map((r) => ({ id: r.id, value: r.value, aad: integrationSecretAad(tenantId, r.connection_id, r.field) }));
    },
  },
];
