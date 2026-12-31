# Restore rehearsal, 2026-12-30

Written by `pnpm stack:restore-rehearsal` (spec 0020 B2-6), for the owner to commit. It holds slugs, ids, counts, hashes and times only.

Two institutions' slugs were replaced by hand with `institution-a` and `institution-b` before committing, because this repository is public. Nothing else was changed.

| | |
| --- | --- |
| Set | `20261230T104519Z-1cbf` |
| Release | `releases/2026-12-29-56fbd3d.json` |
| Target | the set's position 7/46000060 |
| Tools | `56fbd3d` |
| RTO | 72 s, from the first unseal to the last check |
| RPO reached | 4.1 min: the newest shipped WAL segment's age when the restore began |
| Peak memory | 119 MiB, the restore's containers together |

## The checks (D10)

| Check | Result | Detail |
| --- | --- | --- |
| files | PASS | 14 objects written through the filer, each read back over S3 with its SHA-256 equal |
| migrations and RLS | PASS | migrate --check-only: no pending migration, rls:check passes |
| audit chains at the checkpoint | PASS | every chain verifies, and holds its recorded head |
| row counts | PASS | equal to the set's, platform and 9 tenants |
| data keys unwrap | PASS | 9 of 9 |
| recovery | PASS | the ledger's destructions made to hold |
| control: decryption before recovery | PASS | 4 empty, 2 ok, 3 key_destroyed |
| decryption after recovery | PASS | 4 empty, 2 ok, 3 key_destroyed |
| data keys unwrap after recovery | PASS | 9 of 9 |
| audit chains after recovery | PASS | every chain verifies, with recovery's own events |
| the real ledger unchanged | PASS | its heads are as before |

## Decryption, per tenant

| Tenant | Before recovery | After recovery |
| --- | --- | --- |
| `institution-a` | empty (0 sampled) | empty (0 sampled) |
| `demo-uni` | ok (4 sampled) | ok (4 sampled) |
| `institution-b` | ok (1 sampled) | ok (1 sampled) |
| `exit-test` | empty (0 sampled) | empty (0 sampled) |
| `paused-uni` | empty (0 sampled) | empty (0 sampled) |
| `shred-drill-20261027` | key_destroyed (3 sampled) | key_destroyed (3 sampled) |
| `shred-drill-20261028` | key_destroyed (3 sampled) | key_destroyed (3 sampled) |
| `shred-drill-20261029` | key_destroyed (3 sampled) | key_destroyed (3 sampled) |
| `test-poly` | empty (0 sampled) | empty (0 sampled) |
