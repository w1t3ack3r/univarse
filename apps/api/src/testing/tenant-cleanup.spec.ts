// A test institution's rows live in the shared development database: a table missing from the clean-up leaves them there
// for good, and nothing else notices (most have no foreign key to an institution). The purge's list is every tenant table.
import { expect, it } from 'vitest';
import { PURGE_TABLE_ORDER } from '../cli/purge.js';
import { AFTER_UNITS, TENANT_TABLES } from './tenant-cleanup.js';

it('a test institution’s clean-up covers every table the purge does', () => {
  // The units go leaf by leaf, with their code reservations.
  const covered = new Set<string>([...TENANT_TABLES, ...AFTER_UNITS, 'org_unit', 'org_unit_code']);
  expect(PURGE_TABLE_ORDER.filter((t) => !covered.has(t))).toEqual([]);
});
