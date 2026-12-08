# Spec 0046: a process that can't start always exits

**Status:** **Asked for by the owner on 2026-12-07,** before the next release. Decisions X1 to X6 approved by the owner on 2026-12-07; merged in [#225](https://github.com/w1t3ack3r/univarse/pull/225).
**Phase:** reliability of the API image's three processes: the API, the worker and the platform API ([spec 0013](0013-container-images-scan-sign.md), [spec 0019](0019-local-production-stack.md), [spec 0027](0027-console-shell.md)).

## Why

- **A worker that refused to start sometimes never exited.** The image smoke gives it a plaintext `VAULT_ADDR`, which it must refuse (spec 0019 C1). It did, and logged why, then stayed "running". This stopped three CI runs on unrelated branches: 2026-12-02, 2026-12-05 (after which the check got its 60-second limit, spec 0044 A19) and 2026-12-07.
- **The cause is in Node, and open there** ([nodejs/node issue 54918](https://github.com/nodejs/node/issues/54918), "Deadlock at process shutdown"). `process.exit` makes the main thread wait for V8's background threads. If one of them is compiling and needs a garbage collection, it waits for the main thread, and neither ever moves. A process that has just started is compiling the most, so a failed start is when it happens.
- **Reproduced on the released image `0722cf7`:** 3 of 300 refusing workers hung. In the one inspected, the main thread was joining a V8 worker thread, which was itself waiting.
- **On the stack it would matter more than in CI.** Docker restarts a container that exits (`restart: unless-stopped`), not one that hangs. A worker whose start failed once could stay up doing nothing (no emails, imports, exports or scans) until someone restarted it.

## Decisions

| # | Decision | Why |
|---|---|---|
| X1 | **A failed start is logged, then the process idles for half a second, then exits 1** (`apps/api/src/shared/startup.ts`). | While the main thread is idle it runs the collection a background thread asks for, and with no new work the compiling ends. The exit then has no one to wait for. Node has no fix yet, and no setting that only affects the exit. |
| X2 | **All three processes use it, for everything up to "started":** an invalid configuration, building the application, and listening. | They share the image and the risk, and any of them can fail at any of those steps. |
| X3 | **Nest no longer ends the process itself** (`abortOnError: false`): the error comes back to the entry point. | Nest calls `process.exit(1)` at once, which is the hang. |
| X4 | **The failure is one JSON line, `startup.failed`,** through the process's own logger. Nest's own error line stays, before it. | An invalid configuration was printed as Node's raw stack. It's now scrubbed like every other line (spec 0012 OB1, OB4). Names are logged, never values, as before. |
| X5 | **The worker's normal stop ends the same way,** with exit 0. The API and the platform API stop without `process.exit`, so they're unchanged. | The same call with the same bug, though Docker kills a container that takes over 10 seconds to stop. |
| X6 | **It lowers the risk; it isn't a fix.** The smoke's 60-second limit stays. Remove this once Node's fix is in the version we run. | The bug is Node's. Code running during the half second could in theory start it again. |

**Out of scope:** the one-off commands (`keys`, `purge` and the others). Someone is watching them, and nothing restarts them.

## Tests

- **`startup.spec.ts` (4):** a failed start is logged, then settles, then exits 1; a good one ends nothing; a normal stop settles, then exits 0; by default it is `process.exit`, after the half second.
- **`startup.int.spec.ts` (6), on the compiled processes:** the API and the worker refused while being built; all three with an invalid configuration; the API with its port taken. Each exits 1 with one `startup.failed` line; the refusals and the invalid configurations are also checked to print no value from the environment.
- **Mutation-checked 4 of 4:** Nest ending the API or the worker by itself, no pause, no log line. The platform API's `abortOnError` has no test of its own: nothing in its configuration fails that late.
- **The refusing worker, run over and over in its image (2026-12-07),** hardened, six at a time (the first 60 released runs four at a time):

| Image | Starts | Hung |
|---|---|---|
| Released (`0722cf7`) | 300 | 3 |
| Built from this change | 600 | 0 |

  At the released image's rate, 600 starts without a hang would happen by chance about once in 400 tries.
- **The worker's normal stop in the same image:** exit 0, in 1.1 seconds (0.6 before).

## Docs

- [02](../02-architecture.md) §11: a refused start.
- [13](../13-ci-cd-and-workflow.md): the smoke run's refusal checks.
