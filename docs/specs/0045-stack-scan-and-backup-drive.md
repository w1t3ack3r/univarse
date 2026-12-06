# Spec 0045: the stack's scanner on demand, and one wording for a missing backup drive

**Status:** **Approved by the owner on 2026-12-06** (the plan and its decisions, before the build). Built in one PR.
**Phase:** tooling for the local production-like stack ([spec 0019](0019-local-production-stack.md), [ADR-030](../19-decision-log.md)) and its backups ([spec 0020](0020-local-backups-and-shred-ledger.md)).

## Why

- **The stack's ClamAV is a compose profile** (`scan`, spec 0019 D10): the deploy never starts it, so the long-running services stay within the 4 GB budget. During spec 0044's acceptance 19 (2026-12-06) the owner's uploads on the stack stayed at "Checking the file for viruses…" for two minutes and then failed closed as `SCAN_FAILED` (spec 0010 FU3: four attempts, never clean). Starting it by hand took six environment variables (the stack directory and the deployed release's five image digests) and a long compose command.
- **A missing backup drive** was said as such only by `stack:backup status` and the deploy (#214, the owner's wording of 2026-12-01). The other commands that read the backup destination would still say "no complete backup set", or fail with a file error, and send the owner to the wrong fix.

## Decisions

| # | Decision | Why |
|---|---|---|
| S1 | **`pnpm stack:scan up\|down\|status`** (`tools/stack/src/scan.ts`). `up` starts only ClamAV, with the deployed release's images (`releases/deploy-state.json`) and `--no-deps`, and waits up to 15 minutes for its health check; `down` stops only ClamAV; `status` says whether it is running and healthy. | One command for the one step the owner needs before uploads on the stack; nothing else is recreated or touched. |
| S2 | **`up` refuses when the stack isn't running** (its API container), and starts nothing. With nothing deployed it says so. | The stack's worker is what scans; a scanner on its own does nothing. |
| S3 | **`up` on a healthy ClamAV changes nothing; `down` on a stopped one says so.** Both exit 0. `status` exits 0 only when ClamAV is healthy. | Safe to repeat; `status` can be checked by a script. |
| S4 | **ClamAV still starts only for scan runs and is stopped after** (spec 0019 D10, unchanged). The deploy doesn't start it. | The memory budget is unchanged; the owner chooses when to spend it. |
| S5 | **One drive check and one wording** (`tools/stack/src/backup/config.ts`: `driveConnected`, `driveOut`) for every command that reads the backup destination: `stack:backup` (the set and `wal`), `stack:backup status`, the restore, the rehearsal and the drill (where a set is opened), and `stack:shards retire` (which reads the newest set). With the drive out each says "backup drive not connected (<destination>): connect it, then …", with what to run again, and does nothing else. | The owner's wording of 2026-12-01, now everywhere the drive matters. `retire` refuses rather than reading "no set", which would let a database that never had an institution be retired while the sets can't be seen. |
| S6 | **"Connected" means the destination's root exists** (the drive letter), not the folder: a connected drive whose folder isn't made yet is "no set yet", as before. | A drive is unplugged or not; a missing folder is the first backup's job. |

## Tests

- `scan.spec.ts` (7): the arguments; `up`'s exact compose call (the profile, `--no-deps`, the wait, the deployed images); the refusal beside a stopped stack; nothing deployed; a healthy ClamAV left alone; a ClamAV that never becomes healthy; `down` needing no deployed image and stopping only ClamAV; each `status`. Mutation-checked 3 of 3.
- The drive (S5, S6): the shared check and wording (`config.spec.ts`), the backup run taking no lock on the ledger, no WAL and no set (`backup.spec.ts`), opening a set (`artifact.spec.ts`), and `retire` (`shards.spec.ts`). Mutation-checked 4 of 4. `wal`'s check sits in the CLI's entry point, with the same tested check and wording.
- **On the stack (2026-12-06):** `status` (not running, exit 1), `up` (healthy, exit 0), `status` (healthy), `up` again (nothing changed), `down`, `status` (not running); the other twelve containers untouched.

## Docs

- [10](../10-infrastructure-and-deployment.md) §4.2: the command.
- [Spec 0019](0019-local-production-stack.md) D10: how ClamAV is started now.
- [Spec 0043](0043-import-framework.md) and [spec 0044](0044-staff.md): the owner's checks on the stack start the scanner with it.
