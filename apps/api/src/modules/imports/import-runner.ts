// Spec 0043 Q4, Q5, Q10–Q12, Q14, Q16: the worker's side of an import. Every IMPORT_INTERVAL_MS, for each served
// institution, it
//   1. reads the files of imports waiting to be read, into staged rows, STAGE_ROWS to a transaction;
//   2. checks the rows of imports whose mapping is set, and writes what it found, STAGE_ROWS to a transaction;
//   3. commits the imports asked to be committed, re-checking every row first (Q12): all at once (Q11), or in batches of
//      whole groups, each re-checked and written in its own transaction with its done mark (spec 0044 Q24, Q25), for
//      IMPORT_TURN_MS at a time, so a large one doesn't hold up the others (F1);
//   4. expires unfinished imports past their 7 days, and deletes the rows and file of finished ones past retention;
//   5. mirrors what changed to the platform (Q16).
// Postgres holds every state and the lease (as the file scan does), so a worker that dies mid-step leaves nothing a
// later pass can't finish, and two workers never run one step twice. Work runs one import at a time per process,
// never on the request path (Q17). Logs carry ids and counts, never a value from a row (Q15).
import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { TenantModels, type PlatformClient, type TenantTx } from '@univarse/db';
import { IMPORT_SERVED_STATUSES, IMPORT_WAITING_STATES, IMPORT_WORKING_STATES, lagosToday, type SourceRow } from '@univarse/domain';
import { APP_CONFIG, type AppConfig } from '../../config/config.js';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ON_SERVABLE_SHARD, PLATFORM_DB, ShardRegistry } from '../../shared/db/db.module.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { backgroundPass } from '../../shared/observability/background.js';
import { FileStorage } from '../files/file-storage.js';
import { XLSX_MIME } from '../files/file-types.js';
import type { Actor } from '../identity/actor.js';
import { holdsSomewhere } from '../identity/policy.js';
import { ProductService } from '../products/product.service.js';
import { isInvalidStored, SettingsReader } from '../settings/settings-reader.js';
import { loadGrants } from '../identity/session.service.js';
import { ImportMirror, IMPORT_MIRRORED } from './import-mirror.js';
import { heldCounts, heldProblem, ImporterRegistry, MappingProblem, type Checked, type CheckedRow, type Importer } from './importer.js';
import { cellsOf, IMPORT_RETENTION_MS, MAX_SHEETS, STAGE_ROWS, templateSheet } from './imports.service.js';
import { readCsv } from './read/csv.js';
import { ReadError, type ReadBook } from './read/sheet.js';
import { readXlsx } from './read/xlsx.js';

type JobRow = TenantModels.Prisma.ImportJobGetPayload<object>;
const LEASE_MS = 5 * 60_000;
const MAX_ATTEMPTS = 3;
const RECENT_MS = 86_400_000;
const CODE = /^[a-z][a-z0-9_.]{2,80}$/;
/**
 * Spec 0044 Q24: an importer's row limit counts the people (or units) a sheet lists; a sheet may hold a header and title
 * rows above them, in its first 20 rows (spec 0043 Q5), so the reader allows that many more.
 */
const ROWS_ABOVE_DATA = 20;

const SOURCE = { n: true, cells: true, struck: true } as const;
const sourceOf = (r: { n: number; cells: unknown; struck: number[] }) => ({ n: r.n, cells: cellsOf(r.cells), struck: r.struck });

interface Tenant {
  readonly id: string;
  readonly shardId: string;
  readonly shortName?: string;
}

/** Spec 0044 Q25: why a batched commit stops for good (the committer can no longer run it). */
class CommitterRefused extends Error {
  constructor(readonly code: 'import.committer_inactive' | 'import.committer_not_permitted') {
    super(code);
    this.name = 'CommitterRefused';
  }
}

/** ADR-020: the importer's product is off for the institution. */
class ImporterUnavailable extends Error {
  constructor() {
    super('import.importer_unavailable');
    this.name = 'ImporterUnavailable';
  }
}

/** Spec 0044 Q24: a batch whose rows no longer pass their check, or a rule its use case refused: back to the preview. */
class BatchChanged extends Error {
  constructor(
    readonly problem: string,
    readonly rows: readonly CheckedRow[],
  ) {
    super(problem);
    this.name = 'BatchChanged';
  }
}

@Injectable()
export class ImportRunner {
  private readonly logger = new Logger('Imports');
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;

  constructor(
    @Inject(PLATFORM_DB) private readonly platform: PlatformClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly shards: ShardRegistry,
    private readonly storage: FileStorage,
    private readonly audit: AuditWriter,
    private readonly registry: ImporterRegistry,
    private readonly mirror: ImportMirror,
    private readonly products: ProductService,
    private readonly settings: SettingsReader,
  ) {}

  /** One pass over every served institution. One institution's failure holds no other. */
  async pass(now = new Date()): Promise<{ steps: number; unfinished: number; expired: number; purged: number; mirrored: number }> {
    const c = { steps: 0, unfinished: 0, expired: 0, purged: 0, mirrored: 0 };
    let failed = 0;
    const served = await this.platform.tenant.findMany({
      where: { status: { in: [...IMPORT_SERVED_STATUSES] }, ...ON_SERVABLE_SHARD },
      select: { id: true, shardId: true, shortName: true },
    });
    for (const t of served) {
      try {
        const ran = await this.runDue(t, now);
        c.steps += ran.steps;
        c.unfinished += ran.unfinished;
        c.expired += await this.expire(t, now);
        c.purged += await this.purge(t, now);
        c.mirrored += await this.mirrorRecent(t, now);
      } catch (err) {
        failed++;
        this.logger.warn({ event: 'imports.pass_tenant_failed', tenantId: t.id, error: err instanceof Error ? err.name : 'unknown' }, 'An import pass failed for an institution; the next pass tries again');
      }
    }
    if (failed) throw new Error(`${String(failed)} import pass(es) failed`);
    return c;
  }

  /** The steps due now: a step's lease free or lapsed. `unfinished`: the commits whose turn ended with batches left. */
  async runDue(t: Tenant, now = new Date()): Promise<{ steps: number; unfinished: number }> {
    const due = await this.shards.tx(t.shardId, t.id, (tx) =>
      tx.importJob.findMany({
        where: { state: { in: ['READING', 'VALIDATING', 'COMMITTING'] }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
        orderBy: { updatedAt: 'asc' },
        select: { id: true, state: true },
        take: 20,
      }),
    );
    let unfinished = 0;
    for (const j of due) if (await this.step(t, j.id, j.state, now, this.config.IMPORT_TURN_MS)) unfinished++;
    return { steps: due.length, unfinished };
  }

  /** One step of one import, under a lease. True when a batched commit's turn ended with batches left. Tests call it directly, to the end. */
  async step(t: Tenant, id: string, state: JobRow['state'], now = new Date(), turnMs = Infinity): Promise<boolean> {
    const turnEnds = performance.now() + turnMs;
    let unfinished = false;
    const token = randomUUID();
    const claimed = await this.shards.tx(t.shardId, t.id, async (tx) => {
      const k = await tx.$executeRaw`
        UPDATE import_job SET lease_token = ${token}::uuid, lease_until = ${new Date(now.getTime() + LEASE_MS)}, attempts = attempts + 1, updated_at = ${now}
        WHERE id = ${id}::uuid AND state = ${state}::"ImportState" AND (lease_until IS NULL OR lease_until < ${now})`;
      return k === 1 ? tx.importJob.findUnique({ where: { id } }) : null;
    });
    if (!claimed) return false;
    const importer = this.registry.get(claimed.importer);
    try {
      if (!importer) throw new Error('unknown importer');
      // ADR-020: an importer of a product that's off doesn't run; the import ends, saying so.
      if (importer.product && !(await this.products.isActive(t.id, importer.product))) throw new ImporterUnavailable();
      if (state === 'READING') await this.read(t, claimed, importer, token, now);
      else if (state === 'VALIDATING') await this.check(t, claimed, importer, token, now);
      else if (state === 'COMMITTING' && importer.mode === 'batched')
        unfinished = await this.commitBatched(t, claimed, importer, token, now, turnEnds);
      else if (state === 'COMMITTING') await this.commit(t, claimed, importer, token, now);
    } catch (err) {
      if (err instanceof ReadError)
        await this.finish(
          t,
          id,
          token,
          {
            state: 'FAILED',
            failure: err.code,
            endedAt: now,
            purgeAfter: new Date(now.getTime() + IMPORT_RETENTION_MS),
          },
          now,
        );
      else if (err instanceof CommitterRefused) await this.stopForGood(t, id, token, err.code, now);
      else if (err instanceof ImporterUnavailable)
        await this.finish(t, id, token, { state: 'FAILED', failure: 'import.importer_unavailable', endedAt: now, purgeAfter: new Date(now.getTime() + IMPORT_RETENTION_MS) }, now);
      else if (
        state === 'COMMITTING' &&
        importer?.mode === 'batched' &&
        (err instanceof BatchChanged || (err instanceof ProblemError && CODE.test(err.code)))
      ) {
        // Spec 0044 Q24: this batch wrote nothing; the batches before it stay. Back to the preview, saying why.
        await this.backToPreview(
          t,
          claimed,
          token,
          err instanceof BatchChanged ? err.problem : err.code,
          err instanceof BatchChanged ? err.rows : [],
          now,
        );
      } else if (err instanceof MappingProblem)
        await this.finish(
          t,
          id,
          token,
          { state: 'MAPPING', commitProblem: 'import.mapping_invalid' },
          now,
        );
      else if (state === 'COMMITTING' && err instanceof ProblemError && CODE.test(err.code)) {
        // Q12: the data changed under the commit in a way the check didn't see (a rule the use case refused); nothing
        // was written (one transaction): back to the preview, saying why.
        await this.finish(t, id, token, { state: 'PREVIEW_READY', commitProblem: err.code }, now);
      } else if (claimed.attempts >= MAX_ATTEMPTS) {
        this.logger.warn({ event: 'imports.step_failed', tenantId: t.id, importId: id, step: state, error: err instanceof Error ? err.name : 'unknown' }, 'An import step failed for the last time');
        await this.finish(t, id, token, { state: 'FAILED', failure: 'import.failed', endedAt: now, purgeAfter: new Date(now.getTime() + IMPORT_RETENTION_MS) }, now);
      } else {
        this.logger.warn({ event: 'imports.step_retry', tenantId: t.id, importId: id, step: state, error: err instanceof Error ? err.name : 'unknown' }, 'An import step failed; a later pass tries again');
        await this.finish(t, id, token, {}, now);
      }
    }
    await this.mirrorOne(t, id, now);
    return unfinished;
  }

  /**
   * Q2, Q4, Q5: the file, read into staged rows (every non-blank row of every sheet). They're staged in several
   * transactions, each under the lease, and nothing uses them before the last one ends the step; so a read that stops
   * part-way is simply done again, after clearing what it left.
   */
  private async read(t: Tenant, job: JobRow, importer: Importer, token: string, now: Date): Promise<void> {
    const file = await this.shards.tx(t.shardId, t.id, (tx) => tx.fileObject.findUnique({ where: { id: job.fileId } }));
    if (!file || file.state !== 'CLEAN' || !file.cleanKey || !file.sha256) throw new ReadError('import.file.malformed');
    const got = await this.storage.readBounded(this.storage.clean, file.cleanKey, Number(file.sizeBytes));
    // The bytes are the ones scanned and hashed at upload, or nothing is read.
    if (got.kind !== 'ok' || !createHash('sha256').update(got.bytes).digest().equals(Buffer.from(job.fileSha256))) throw new Error('import file changed or missing');
    const limits = { maxRows: importer.maxRows + ROWS_ABOVE_DATA };
    const book: ReadBook = file.detectedType === XLSX_MIME ? await readXlsx(new Uint8Array(got.bytes), limits) : readCsv(new Uint8Array(got.bytes), limits);
    if (book.sheets.length > MAX_SHEETS) throw new ReadError('import.file.too_many_sheets');
    // One delete, whatever was left: it's quick (under a second for 50,000 rows), and choosing rows in parts isn't.
    if (!(await this.underLease(t, job.id, token, now, (tx) => tx.importRow.deleteMany({ where: { importId: job.id } })))) return;
    const rows = book.sheets.flatMap((s, sheet) => s.rows.map((r) => ({ tenantId: t.id, importId: job.id, sheet, n: r.n, cells: [...r.cells], struck: [...(s.struck.get(r.n) ?? [])] })));
    const staged = await this.inParts(t, job.id, token, now, rows, async (tx, some) => {
      for (let k = 0; k < some.length; k += 1000) await tx.importRow.createMany({ data: some.slice(k, k + 1000) });
    });
    if (!staged) return;
    await this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.holds(tx, job.id, token))) return;
      const sheets = book.sheets.map((s, index) => ({ index, name: s.name, hidden: s.hidden, rows: s.rows.length, formulasWithoutValue: s.formulasWithoutValue }));
      // Q-B2: the importer's own template, filled in, needs no mapping: it's checked straight away.
      const own = importer.template?.layout
        ? templateSheet(
            book.sheets,
            importer.template.headings ?? importer.fields.map((f) => f.label),
          )
        : null;
      const mapping =
        own !== null && importer.template?.layout
          ? {
              sheet: own,
              headerRow: 1,
              layout: importer.layout.parse(
                importer.template.layout,
              ) as TenantModels.Prisma.InputJsonValue,
              fromTemplate: true,
            }
          : null;
      await tx.importJob.update({
        where: { id: job.id },
        data: { state: mapping ? 'VALIDATING' : 'MAPPING', sheets, ...(mapping ? { mapping } : {}), attempts: 0, leaseToken: null, leaseUntil: null, updatedAt: now, version: { increment: 1 } },
      });
      await this.audit.write(tx, t.id, { actorType: 'SYSTEM', actorId: null, action: 'import.read', entityType: 'import_job', entityId: job.id, after: { importer: job.importer, sheets: sheets.length, rows: rows.length, template: mapping !== null } });
    });
  }

  /** One transaction of a read, a check or a plan, its lease renewed. Null when the lease is lost (cancelled, or another worker has it). */
  private async underLease<T>(t: Tenant, id: string, token: string, now: Date, run: (tx: TenantTx) => Promise<T>): Promise<T | null> {
    return this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.holds(tx, id, token))) return null;
      await tx.importJob.update({ where: { id }, data: { leaseUntil: this.leaseFrom(now) }, select: { id: true } });
      return run(tx);
    });
  }

  /** `write` for every STAGE_ROWS of the rows, each in its own transaction. False when the lease is lost. */
  private async inParts<R>(t: Tenant, id: string, token: string, now: Date, rows: readonly R[], write: (tx: TenantTx, some: R[]) => Promise<void>): Promise<boolean> {
    for (let i = 0; i < rows.length; i += STAGE_ROWS) {
      const some = rows.slice(i, i + STAGE_ROWS);
      const written = await this.underLease(t, id, token, now, async (tx) => {
        await write(tx, some);
        return true;
      });
      if (!written) return false;
    }
    return true;
  }

  /**
   * Q5–Q9, Q13: every row below the header checked, as the person who made the import sees the tree. The check is one
   * transaction; what it found is written in several, as a read is. Nobody sees the rows before the last one ends the step,
   * a check done again writes every row again, and a commit checks them all itself (Q12).
   */
  private async check(t: Tenant, job: JobRow, importer: Importer, token: string, now: Date): Promise<void> {
    const { sheet, headerRow, layout } = this.mapping(job);
    const found = await this.underLease(t, job.id, token, now, async (tx) => {
      // Rows a stopped batched commit already wrote stay as they are (spec 0044 Q24).
      const done = new Set(
        (
          await tx.importRow.findMany({
            where: { importId: job.id, sheet, doneAt: { not: null } },
            select: { n: true },
          })
        ).map((r) => r.n),
      );
      const rows = (await this.sourceRows(tx, job.id, sheet, headerRow)).filter(
        (r) => !done.has(r.n),
      );
      const actor = await this.actor(tx, t.id, job.createdBy, null);
      const ctx = {
        tx,
        tenantId: t.id,
        actor,
        now,
        takesEffect: lagosToday(now),
        confirmed: await this.confirmations(tx, job.id, sheet),
        source: this.source(tx, job.id, sheet, headerRow),
      };
      return { checked: await importer.check(ctx, rows, importer.layout.parse(layout)), done: done.size };
    });
    if (!found) return;
    const { checked, done } = found;
    if (!(await this.inParts(t, job.id, token, now, checked.rows, (tx, some) => this.writeOutcomes(tx, job.id, sheet, some)))) return;
    await this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.holds(tx, job.id, token))) return;
      const c = done
        ? {
            ...checked.counts,
            rows: checked.counts.rows + done,
            toCreate: checked.counts.toCreate + done,
          }
        : checked.counts;
      await tx.importJob.update({
        where: { id: job.id },
        data: {
          state: 'PREVIEW_READY',
          rows: c.rows,
          toCreate: c.toCreate,
          existing: c.existing,
          skipped: c.skipped,
          errors: c.errors,
          ...this.toMap(checked),
          leaseToken: null,
          leaseUntil: null,
          updatedAt: now,
          version: { increment: 1 },
        },
      });
      await this.audit.write(tx, t.id, {
        actorType: 'SYSTEM',
        actorId: null,
        action: 'import.checked',
        entityType: 'import_job',
        entityId: job.id,
        after: { importer: job.importer, ...c, ...(checked.held ? { held: checked.held } : {}) },
      });
    });
  }

  /** Q10–Q12: one transaction: every row checked again; then written, or back to the preview if anything changed. */
  private async commit(t: Tenant, job: JobRow, importer: Importer, token: string, now: Date): Promise<void> {
    if (importer.mode !== 'atomic') throw new Error('batched commits come with their first importer (Q-A4)');
    if (!job.committedBy || !job.committedAt || !job.takesEffect) throw new Error('a commit without its request');
    const committedBy = job.committedBy;
    const takesEffect = job.takesEffect.toISOString().slice(0, 10);
    await this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.holds(tx, job.id, token))) return;
      const { sheet, headerRow, layout } = this.mapping(job);
      const rows = await this.sourceRows(tx, job.id, sheet, headerRow);
      // Q-A3: as the person who committed: their grants now, and the MFA and step-up their request carried.
      const actor = await this.actor(tx, t.id, committedBy, job.committedAt);
      const ctx = { tx, tenantId: t.id, actor, now, source: this.source(tx, job.id, sheet, headerRow) };
      const fresh = await importer.check(ctx, rows, importer.layout.parse(layout));
      const before = await tx.importRow.findMany({ where: { importId: job.id, sheet, outcome: 'ERROR' }, select: { n: true } });
      const wasError = new Set(before.map((r) => r.n));
      const newErrors = fresh.rows.filter((r) => r.outcome === 'ERROR' && !wasError.has(r.n));
      const problem = newErrors.length > 0 ? 'import.data_changed' : fresh.counts.toCreate === 0 ? 'import.nothing_to_commit' : fresh.counts.errors > 0 && !job.skipErrors ? 'import.has_errors' : null;
      if (problem) {
        await this.writeOutcomes(tx, job.id, sheet, fresh.rows);
        const c = fresh.counts;
        await tx.importJob.update({
          where: { id: job.id },
          data: { state: 'PREVIEW_READY', commitProblem: problem, rows: c.rows, toCreate: c.toCreate, existing: c.existing, skipped: c.skipped, errors: c.errors, leaseToken: null, leaseUntil: null, updatedAt: now, version: { increment: 1 } },
        });
        await this.audit.write(tx, t.id, { actorType: 'SYSTEM', actorId: null, action: 'import.commit.returned', entityType: 'import_job', entityId: job.id, after: { importer: job.importer, problem, newErrors: newErrors.length } });
        return;
      }
      const created = await importer.commit(ctx, fresh.plan, { importId: job.id, takesEffect, meta: undefined });
      for (const [n, ids] of created) await tx.importRow.updateMany({ where: { importId: job.id, sheet, n }, data: { createdIds: [...ids] } });
      const createdCount = [...created.values()].reduce((a, ids) => a + ids.length, 0);
      await this.writeOutcomes(tx, job.id, sheet, fresh.rows);
      const c = fresh.counts;
      await tx.importJob.update({
        where: { id: job.id },
        data: { state: 'DONE', createdCount, rows: c.rows, toCreate: c.toCreate, existing: c.existing, skipped: c.skipped, errors: c.errors, endedAt: now, purgeAfter: new Date(now.getTime() + IMPORT_RETENTION_MS), leaseToken: null, leaseUntil: null, updatedAt: now, version: { increment: 1 } },
      });
      await this.audit.write(tx, t.id, { actorType: 'USER', actorId: committedBy, action: 'import.committed', entityType: 'import_job', entityId: job.id, after: { importer: job.importer, takesEffect, created: createdCount, existing: c.existing, skipped: c.skipped, errors: c.errors } });
    });
  }

  /**
   * Spec 0044 Q24, Q25: a batched commit. First, once per commit request, every row not yet written is checked again as a
   * whole (as an all-at-once commit is), and the people to create are packed, whole, into batches of about
   * IMPORT_BATCH_ROWS rows. Then each batch, in its own transaction: the committer re-checked (their account, their
   * grants now), the batch's rows checked again, written through the records' use case, and marked done. A worker that
   * dies mid-batch wrote nothing of it; the next pass resumes at the first batch not done, so nothing is written twice.
   *
   * F1: after the batch that uses up its turn, it gives the lease back and resumes the same way. True when it did.
   */
  private async commitBatched(
    t: Tenant,
    job: JobRow,
    importer: Importer,
    token: string,
    now: Date,
    turnEnds: number,
  ): Promise<boolean> {
    if (!importer.groups || !importer.narrow) throw new Error('a batched importer without groups');
    const groupsOf = importer.groups.bind(importer);
    if (!job.committedBy || !job.committedAt || !job.takesEffect)
      throw new Error('a commit without its request');
    const committedBy = job.committedBy;
    const committedAt = job.committedAt;
    const takesEffect = job.takesEffect.toISOString().slice(0, 10);
    const { sheet, headerRow, layout: rawLayout } = this.mapping(job);
    const layout = importer.layout.parse(rawLayout);
    const shortName =
      t.shortName ??
      (await this.platform.tenant.findUnique({ where: { id: t.id }, select: { shortName: true } }))
        ?.shortName ??
      '';

    if (job.batches === null && !(await this.plan(t, job, importer, token, now, { groupsOf, committedBy, committedAt, takesEffect, shortName, sheet, headerRow, layout }))) return false;

    // Each batch, in its own transaction, until every one is written.
    for (;;) {
      const next = await this.shards.tx(t.shardId, t.id, async (tx) => {
        if (!(await this.holds(tx, job.id, token))) return 'lost' as const;
        const cur = await tx.importJob.findUniqueOrThrow({
          where: { id: job.id },
          select: {
            state: true,
            batches: true,
            batchesDone: true,
            createdCount: true,
            tally: true,
          },
        });
        if (cur.state !== 'COMMITTING' || cur.batches === null) return 'lost' as const;
        if (cur.batchesDone >= cur.batches) return 'finished' as const;
        const b = cur.batchesDone + 1;
        // Q25: the person behind the import, as they are now, before anything of this batch is written.
        const actor = await this.committer(tx, t.id, committedBy, committedAt, importer);
        const rows = (
          await tx.importRow.findMany({
            where: { importId: job.id, sheet, n: { gt: headerRow }, batch: b, doneAt: null },
            orderBy: { n: 'asc' },
            select: SOURCE,
          })
        ).map(sourceOf);
        const ctx = {
          tx,
          tenantId: t.id,
          actor,
          now,
          shortName,
          takesEffect,
          confirmed: await this.confirmations(tx, job.id, sheet),
          source: this.source(tx, job.id, sheet, headerRow),
        };
        const fresh = await importer.check(ctx, rows, layout);
        // Q24: every row of the batch is still one to create; a group taken by someone else (or refused by a rule)
        // meanwhile stops the import here. Grants that no longer cover a group stop it for good (Q25).
        const changed = fresh.rows.filter((r) => r.outcome !== 'CREATE');
        if (changed.some((r) => r.errors.some((e) => importer.authorityNotes?.has(e.code))))
          throw new CommitterRefused('import.committer_not_permitted');
        if (changed.length > 0) throw new BatchChanged('import.data_changed', changed);
        const created = await importer.commit(ctx, fresh.plan, {
          importId: job.id,
          takesEffect,
          meta: undefined,
        });
        const marks = rows.map((r) => ({ n: r.n, ids: [...(created.get(r.n) ?? [])] }));
        await tx.$executeRaw`
          UPDATE import_row AS r SET created_ids = ARRAY(SELECT jsonb_array_elements_text(v.ids))::uuid[], done_at = ${now}
          FROM jsonb_to_recordset(${JSON.stringify(marks)}::jsonb) AS v(n int, ids jsonb)
          WHERE r.import_id = ${job.id}::uuid AND r.sheet = ${sheet} AND r.n = v.n`;
        const count = marks.reduce((a, m) => a + m.ids.length, 0);
        const add = importer.tally?.(fresh.plan) ?? {};
        const tally = { ...((cur.tally ?? {}) as Record<string, number>) };
        for (const [k, v] of Object.entries(add)) tally[k] = (tally[k] ?? 0) + v;
        await tx.importJob.update({
          where: { id: job.id },
          data: {
            batchesDone: b,
            createdCount: (cur.createdCount ?? 0) + count,
            tally,
            attempts: 0,
            leaseUntil: this.leaseFrom(now),
            updatedAt: now,
            version: { increment: 1 },
          },
        });
        await this.audit.write(tx, t.id, {
          actorType: 'USER',
          actorId: committedBy,
          action: 'import.batch.committed',
          entityType: 'import_job',
          entityId: job.id,
          after: {
            importer: job.importer,
            batch: b,
            of: cur.batches,
            rows: rows.length,
            created: count,
            ...add,
          },
        });
        return b === cur.batches ? ('finished' as const) : ('next' as const);
      });
      if (next === 'lost') return false;
      if (next === 'finished') break;
      if (performance.now() >= turnEnds) {
        await this.finish(t, job.id, token, {}, now);
        return true;
      }
    }

    // Every batch written: the import is done, its audit with what it created (Q26).
    await this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.holds(tx, job.id, token))) return;
      const outcomes = await tx.importRow.groupBy({
        by: ['outcome'],
        where: { importId: job.id, sheet, n: { gt: headerRow } },
        _count: { _all: true },
      });
      const n = (o: string) => outcomes.find((x) => x.outcome === o)?._count._all ?? 0;
      const cur = await tx.importJob.findUniqueOrThrow({
        where: { id: job.id },
        select: { createdCount: true, tally: true, batchesDone: true },
      });
      const c = {
        rows: outcomes.reduce((a, x) => a + x._count._all, 0),
        toCreate: n('CREATE'),
        existing: n('EXISTS'),
        skipped: n('SKIPPED'),
        errors: n('ERROR'),
      };
      await tx.importJob.update({
        where: { id: job.id },
        data: {
          state: 'DONE',
          ...c,
          endedAt: now,
          purgeAfter: new Date(now.getTime() + IMPORT_RETENTION_MS),
          leaseToken: null,
          leaseUntil: null,
          updatedAt: now,
          version: { increment: 1 },
        },
      });
      await this.audit.write(tx, t.id, {
        actorType: 'USER',
        actorId: committedBy,
        action: 'import.committed',
        entityType: 'import_job',
        entityId: job.id,
        after: {
          importer: job.importer,
          takesEffect,
          created: cur.createdCount ?? 0,
          batches: cur.batchesDone,
          existing: c.existing,
          skipped: c.skipped,
          errors: c.errors,
          ...((cur.tally ?? {}) as Record<string, number>),
        },
      });
    });
    return false;
  }

  /**
   * Spec 0044 Q24: a batched commit's plan. The check is one transaction; what it found, and each row's batch, are written
   * in several, as a read is. No batch is written before the last one sets `batches`, so a plan that stops part-way is made
   * again. True once it's made.
   *
   * Q12: rows in error since the preview send the import back to it. Which rows those are is read from the outcomes the
   * person saw, and the new ones replace them part by part. So the reason is kept on the import with the check itself: a
   * retry goes back for it too, instead of taking errors nobody has seen for old ones.
   */
  private async plan(
    t: Tenant,
    job: JobRow,
    importer: Importer,
    token: string,
    now: Date,
    c: {
      readonly groupsOf: NonNullable<Importer['groups']>;
      readonly committedBy: string;
      readonly committedAt: Date;
      readonly takesEffect: string;
      readonly shortName: string;
      readonly sheet: number;
      readonly headerRow: number;
      readonly layout: unknown;
    },
  ): Promise<boolean> {
    const { sheet } = c;
    const found = await this.underLease(t, job.id, token, now, async (tx) => {
      const actor = await this.committer(tx, t.id, c.committedBy, c.committedAt, importer);
      const done = new Set(
        (
          await tx.importRow.findMany({
            where: { importId: job.id, sheet, doneAt: { not: null } },
            select: { n: true },
          })
        ).map((r) => r.n),
      );
      const rows = (await this.sourceRows(tx, job.id, sheet, c.headerRow)).filter(
        (r) => !done.has(r.n),
      );
      const ctx = {
        tx,
        tenantId: t.id,
        actor,
        now,
        shortName: c.shortName,
        takesEffect: c.takesEffect,
        confirmed: await this.confirmations(tx, job.id, sheet),
        source: this.source(tx, job.id, sheet, c.headerRow),
      };
      const fresh = await importer.check(ctx, rows, c.layout);
      const before = await tx.importRow.findMany({
        where: { importId: job.id, sheet, outcome: 'ERROR' },
        select: { n: true },
      });
      const wasError = new Set(before.map((r) => r.n));
      const newErrors = fresh.rows.filter((r) => r.outcome === 'ERROR' && !wasError.has(r.n)).length;
      const problem =
        job.commitProblem ??
        (newErrors > 0
          ? 'import.data_changed'
          : (heldProblem(fresh.held) ??
            (fresh.counts.toCreate === 0 && done.size === 0 ? 'import.nothing_to_commit' : fresh.counts.errors > 0 && !job.skipErrors ? 'import.has_errors' : null)));
      if (problem !== null) await tx.importJob.update({ where: { id: job.id }, data: { commitProblem: problem }, select: { id: true } });
      return { fresh, problem, newErrors, done: done.size };
    });
    if (!found) return false;
    const { fresh, problem, newErrors } = found;
    // Whole groups, in the plan's order, packed into batches of about IMPORT_BATCH_ROWS rows.
    const size = this.config.IMPORT_BATCH_ROWS;
    const batchOf = new Map<number, number>();
    let b = job.batchesDone;
    let inBatch = size;
    const groups = c.groupsOf(fresh.plan);
    for (const g of groups) {
      if (inBatch + g.rows.length > size && inBatch > 0) {
        b++;
        inBatch = 0;
      }
      for (const n of g.rows) batchOf.set(n, b);
      inBatch += g.rows.length;
    }
    // Each row's batch is written with its outcome, or cleared: a plan that stopped, or a commit that went back, may have left one.
    const written = await this.inParts(t, job.id, token, now, fresh.rows, (tx, some) => this.writeOutcomes(tx, job.id, sheet, some, problem === null ? batchOf : undefined));
    if (!written) return false;
    if (problem !== null) {
      await this.underLease(t, job.id, token, now, (tx) =>
        // A retry can't tell which errors are new: the first try's outcomes have replaced the ones the person saw.
        this.returnToPreview(tx, t, job.id, sheet, problem, now, job.commitProblem === null ? { newErrors } : {}, fresh),
      );
      return false;
    }

    const made = await this.underLease(t, job.id, token, now, async (tx) => {
      await tx.importJob.update({ where: { id: job.id }, data: { batches: b, updatedAt: now, version: { increment: 1 } } });
      await this.audit.write(tx, t.id, {
        actorType: 'SYSTEM',
        actorId: null,
        action: 'import.commit.planned',
        entityType: 'import_job',
        entityId: job.id,
        after: {
          importer: job.importer,
          batches: b - job.batchesDone,
          from: job.batchesDone + 1,
          groups: groups.length,
          written: found.done,
        },
      });
      return true;
    });
    return made === true;
  }

  /**
   * Spec 0044 Q25: the person who committed, as they are now: their account active with no hold, and still holding the
   * importer's permission somewhere. Their grants now decide each group's scope in the check.
   */
  private async committer(
    tx: TenantTx,
    tenantId: string,
    userId: string,
    committedAt: Date,
    importer: Importer,
  ) {
    const user = await tx.userAccount.findUnique({
      where: { id: userId },
      select: { status: true },
    });
    const holds = await tx.accountHold.count({ where: { userId, liftedAt: null } });
    if (user?.status !== 'ACTIVE' || holds > 0)
      throw new CommitterRefused('import.committer_inactive');
    const actor = await this.actor(tx, tenantId, userId, committedAt);
    if (!holdsSomewhere(actor, importer.permission))
      throw new CommitterRefused('import.committer_not_permitted');
    return actor;
  }

  /** Spec 0044 Q25: the commit stops for good, saying why; the batches written stay. */
  private async stopForGood(
    t: Tenant,
    id: string,
    token: string,
    code: string,
    now: Date,
  ): Promise<void> {
    await this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.holds(tx, id, token))) return;
      const cur = await tx.importJob.findUniqueOrThrow({
        where: { id },
        select: { importer: true, batchesDone: true, createdCount: true },
      });
      await tx.importJob.update({
        where: { id },
        data: {
          state: 'FAILED',
          failure: code,
          endedAt: now,
          purgeAfter: new Date(now.getTime() + IMPORT_RETENTION_MS),
          leaseToken: null,
          leaseUntil: null,
          updatedAt: now,
          version: { increment: 1 },
        },
      });
      await this.audit.write(tx, t.id, {
        actorType: 'SYSTEM',
        actorId: null,
        action: 'import.commit.stopped',
        entityType: 'import_job',
        entityId: id,
        after: {
          importer: cur.importer,
          failure: code,
          batchesWritten: cur.batchesDone,
          created: cur.createdCount ?? 0,
        },
      });
    });
  }

  /** Spec 0044 Q24: a batch's rows changed; they're marked, and the import goes back to its preview (the rest stays). */
  private async backToPreview(
    t: Tenant,
    job: JobRow,
    token: string,
    problem: string,
    changed: readonly CheckedRow[],
    now: Date,
  ): Promise<void> {
    const { sheet } = this.mapping(job);
    await this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.holds(tx, job.id, token))) return;
      const marked = changed.map((r) => ({
        ...r,
        outcome: 'ERROR' as const,
        errors: [...r.errors, { code: 'import.row.changed_meanwhile' }],
      }));
      await this.writeOutcomes(tx, job.id, sheet, marked);
      await this.returnToPreview(tx, t, job.id, sheet, problem, now, { changed: changed.length });
    });
  }

  /** Back to the preview with a problem, the counts read again from the rows, and what a whole check found to map. The next check or plan clears this one's batches. */
  private async returnToPreview(
    tx: TenantTx,
    t: Tenant,
    id: string,
    sheet: number,
    problem: string,
    now: Date,
    after: Record<string, unknown>,
    checked?: Pick<Checked<unknown>, 'held' | 'values'>,
  ): Promise<void> {
    const job = await tx.importJob.findUniqueOrThrow({
      where: { id },
      select: { importer: true, mapping: true },
    });
    const headerRow = (job.mapping as { headerRow?: number } | null)?.headerRow ?? 0;
    const outcomes = await tx.importRow.groupBy({
      by: ['outcome'],
      where: { importId: id, sheet, n: { gt: headerRow } },
      _count: { _all: true },
    });
    const n = (o: string) => outcomes.find((x) => x.outcome === o)?._count._all ?? 0;
    const c = {
      rows: outcomes.reduce((a, x) => a + x._count._all, 0),
      toCreate: n('CREATE'),
      existing: n('EXISTS'),
      skipped: n('SKIPPED'),
      errors: n('ERROR'),
    };
    await tx.importJob.update({
      where: { id },
      data: {
        state: 'PREVIEW_READY',
        commitProblem: problem,
        ...c,
        ...(checked ? this.toMap(checked) : {}),
        batches: null,
        leaseToken: null,
        leaseUntil: null,
        updatedAt: now,
        version: { increment: 1 },
      },
    });
    await this.audit.write(tx, t.id, {
      actorType: 'SYSTEM',
      actorId: null,
      action: 'import.commit.returned',
      entityType: 'import_job',
      entityId: id,
      after: { importer: job.importer, problem, ...after },
    });
  }

  private leaseFrom(now: Date): Date {
    return new Date(Math.max(now.getTime(), Date.now()) + LEASE_MS);
  }

  /** Spec 0044 Q23: what the person confirmed, by row. */
  private async confirmations(
    tx: TenantTx,
    importId: string,
    sheet: number,
  ): Promise<Map<number, unknown>> {
    const rows = await tx.importRow.findMany({
      where: { importId, sheet, confirmed: { not: TenantModels.Prisma.AnyNull } },
      select: { n: true, confirmed: true },
    });
    return new Map(rows.map((r) => [r.n, r.confirmed]));
  }

  /** What a check of every row found that holds the commit, and the values the bridge lists (spec 0044 Q23). */
  private toMap({ held, values }: Pick<Checked<unknown>, 'held' | 'values'>) {
    return {
      held: (heldCounts(held) as TenantModels.Prisma.InputJsonValue | null) ?? TenantModels.Prisma.DbNull,
      valueSummary: values ? (values as TenantModels.Prisma.InputJsonValue) : TenantModels.Prisma.DbNull,
    };
  }

  /** Q14: an unfinished import past its 7 days. */
  private async expire(t: Tenant, now: Date): Promise<number> {
    return this.shards.tx(t.shardId, t.id, async (tx) => {
      const due = await tx.importJob.findMany({ where: { state: { in: ['READING', 'MAPPING', 'VALIDATING', 'PREVIEW_READY'] }, expiresAt: { lt: now } }, select: { id: true, importer: true } });
      for (const j of due) {
        await tx.importJob.update({ where: { id: j.id }, data: { state: 'EXPIRED', endedAt: now, purgeAfter: now, leaseToken: null, leaseUntil: null, updatedAt: now, version: { increment: 1 } } });
        await this.audit.write(tx, t.id, { actorType: 'SYSTEM', actorId: null, action: 'import.expired', entityType: 'import_job', entityId: j.id, after: { importer: j.importer } });
      }
      return due.length;
    });
  }

  /** Q14: a finished import's rows and file, past the retention. Its record (who, when, counts) stays. */
  private async purge(t: Tenant, now: Date): Promise<number> {
    const kept = await this.retentionMs(t);
    return this.shards.tx(t.shardId, t.id, async (tx) => {
      // Spec 0050 A8: at the institution's time or the import's own date, whichever is first. So a shorter time covers the
      // files already held, and nothing outlives the date it was given.
      const due = await tx.importJob.findMany({ where: { OR: [{ purgeAfter: { lt: now } }, { endedAt: { lt: new Date(now.getTime() - kept) } }], rowsPurgedAt: null }, select: { id: true, fileId: true, importer: true }, take: 50 });
      for (const j of due) {
        const rows = await tx.importRow.deleteMany({ where: { importId: j.id } });
        // The file, once no other import of it is left (spec 0047 Q28: a workbook's sheets are imported one at a time):
        // deleted as its owner would, its objects removed by the file clean-up (spec 0010).
        const others = await tx.importJob.count({ where: { fileId: j.fileId, id: { not: j.id }, rowsPurgedAt: null } });
        if (others === 0) await tx.fileObject.updateMany({ where: { id: j.fileId, state: { notIn: ['DELETED'] } }, data: { state: 'DELETED', deletedAt: now, reservedBytes: 0, leaseToken: null, leaseUntil: null, updatedAt: now } });
        await tx.importJob.update({ where: { id: j.id }, data: { rowsPurgedAt: now, updatedAt: now } });
        await this.audit.write(tx, t.id, { actorType: 'SYSTEM', actorId: null, action: 'import.purged', entityType: 'import_job', entityId: j.id, after: { importer: j.importer, rows: rows.count } });
      }
      return due.length;
    });
  }

  /** Spec 0050 Q6. A stored value that can't be read as valid (the reader logs it) stops no clean-up: the most applies. */
  private async retentionMs(t: Tenant): Promise<number> {
    try {
      return (await this.settings.get({ tenantId: t.id, shardId: t.shardId }, 'imports.retentionDays')) * 86_400_000;
    } catch (err) {
      if (!isInvalidStored(err)) throw err;
      return IMPORT_RETENTION_MS;
    }
  }

  /**
   * What changed in the last day, and whatever the copy still holds as unfinished, however long ago it ended: after a
   * long stop (the worker's, or the institution's suspension) the copy would otherwise call it stuck for good.
   */
  private async mirrorRecent(t: Tenant, now: Date): Promise<number> {
    const open = await this.platform.platformTenantImport.findMany({ where: { tenantId: t.id, state: { in: [...IMPORT_WAITING_STATES, ...IMPORT_WORKING_STATES] } }, select: { id: true } });
    const rows = await this.shards.tx(t.shardId, t.id, (tx) => tx.importJob.findMany({ where: { OR: [{ updatedAt: { gt: new Date(now.getTime() - RECENT_MS) } }, { id: { in: open.map((o) => o.id) } }] }, select: IMPORT_MIRRORED }));
    for (const r of rows) await this.mirror.write(t.id, r, now);
    return rows.length;
  }

  private async mirrorOne(t: Tenant, id: string, now: Date): Promise<void> {
    const r = await this.shards.tx(t.shardId, t.id, (tx) => tx.importJob.findUnique({ where: { id }, select: IMPORT_MIRRORED }));
    if (r) await this.mirror.write(t.id, r, now).catch((err: unknown) => this.logger.warn({ event: 'imports.mirror_failed', tenantId: t.id, importId: id, error: err instanceof Error ? err.name : 'unknown' }, 'Mirroring an import failed; the next pass tries again'));
  }

  // ─── Helpers

  /** The step still holds its lease (a worker that lost it writes nothing). */
  private async holds(tx: TenantTx, id: string, token: string): Promise<boolean> {
    const r = await tx.$queryRaw<{ ok: boolean }[]>`SELECT true AS ok FROM import_job WHERE id = ${id}::uuid AND lease_token = ${token}::uuid FOR UPDATE`;
    return r.length === 1;
  }

  private async finish(t: Tenant, id: string, token: string, data: TenantModels.Prisma.ImportJobUpdateInput, now: Date): Promise<void> {
    await this.shards.tx(t.shardId, t.id, async (tx) => {
      if (!(await this.holds(tx, id, token))) return;
      const changes = Object.keys(data).length > 0;
      await tx.importJob.update({ where: { id }, data: { ...data, leaseToken: null, leaseUntil: null, updatedAt: now, ...(changes ? { version: { increment: 1 } } : {}) } });
      if (data.state === 'FAILED') await this.audit.write(tx, t.id, { actorType: 'SYSTEM', actorId: null, action: 'import.failed', entityType: 'import_job', entityId: id, after: { failure: data.failure } });
    });
  }

  private mapping(job: JobRow): { sheet: number; headerRow: number; layout: unknown } {
    const m = job.mapping as { sheet?: unknown; headerRow?: unknown; layout?: unknown } | null;
    if (!m || typeof m.sheet !== 'number' || typeof m.headerRow !== 'number') throw new MappingProblem('no mapping');
    return { sheet: m.sheet, headerRow: m.headerRow, layout: m.layout };
  }

  /** Spec 0048 Q24: any sheet's rows, every one, read when an importer asks (once each). */
  private source(tx: TenantTx, importId: string, sheet: number, headerRow: number) {
    const read = new Map<number, Promise<SourceRow[]>>();
    return {
      sheet,
      headerRow,
      rows: (index: number) => {
        const known = read.get(index);
        if (known) return known;
        const loading = tx.importRow.findMany({ where: { importId, sheet: index }, orderBy: { n: 'asc' }, select: SOURCE }).then((rows) => rows.map(sourceOf));
        read.set(index, loading);
        return loading;
      },
    };
  }

  private async sourceRows(tx: TenantTx, importId: string, sheet: number, headerRow: number) {
    const rows = await tx.importRow.findMany({ where: { importId, sheet, n: { gt: headerRow } }, orderBy: { n: 'asc' }, select: SOURCE });
    return rows.map(sourceOf);
  }

  /** Q5: every row's outcome, notes and preview, in one statement. */
  private async writeOutcomes(
    tx: TenantTx,
    importId: string,
    sheet: number,
    rows: readonly {
      n: number;
      outcome: string;
      errors: readonly unknown[];
      warnings: readonly unknown[];
      preview: unknown;
      proposal?: unknown;
    }[],
    batchOf?: ReadonlyMap<number, number>,
  ): Promise<void> {
    if (!rows.length) return;
    // In statements of 5,000 rows: one parameter per statement, whatever the file's size.
    for (let i = 0; i < rows.length; i += 5000) {
      const data = JSON.stringify(
        rows
          .slice(i, i + 5000)
          .map((r) => ({
            n: r.n,
            o: r.outcome,
            notes: { errors: r.errors, warnings: r.warnings },
            p: r.preview ?? null,
            q: r.proposal ?? null,
            b: batchOf?.get(r.n) ?? null,
          })),
      );
      await tx.$executeRaw`
        UPDATE import_row AS r SET outcome = v.o::"ImportRowOutcome", notes = v.notes, preview = v.p, proposal = v.q, batch = v.b
        FROM jsonb_to_recordset(${data}::jsonb) AS v(n int, o text, notes jsonb, p jsonb, q jsonb, b int)
        WHERE r.import_id = ${importId}::uuid AND r.sheet = ${sheet} AND r.n = v.n AND r.done_at IS NULL`;
    }
  }

  /**
   * The person the step runs for (Q13): their grants as they are now. A commit (Q-A3) carries the MFA its request
   * passed, at the moment the API accepted it; a check needs none (it decides scope by grants alone).
   */
  private async actor(tx: TenantTx, tenantId: string, userId: string, mfaAt: Date | null): Promise<Actor> {
    const { grants } = await loadGrants(tx, userId);
    const user = await tx.userAccount.findUnique({ where: { id: userId }, select: { username: true, displayName: true } });
    return { tenantId, userId, sessionId: '', username: user?.username ?? '', displayName: user?.displayName ?? '', mfaAt, restricted: false, stepUpAt: mfaAt, grants };
  }

  /** Starts the pass's loop. Off when IMPORT_INTERVAL_MS is 0. With a commit left unfinished, the next pass starts at once. */
  start(): void {
    const interval = this.config.IMPORT_INTERVAL_MS;
    if (interval <= 0) return;
    const tick = () => {
      let wait = interval;
      this.running = backgroundPass(this.logger, 'imports.pass_failed', async () => {
        if ((await this.pass()).unfinished > 0) wait = 0;
      }).finally(() => {
        if (this.timer !== null) this.timer = setTimeout(tick, wait);
      });
    };
    this.timer = setTimeout(tick, 0);
  }

  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }
}
