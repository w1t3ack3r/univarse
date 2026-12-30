// Spec 0043 (P2-S2): the import framework's use cases on the request path. An import is started from an uploaded
// file, read by the worker, mapped by the person, checked by the worker, previewed, and committed by the worker; every
// step is audited, and nothing about a row ever reaches a log (Q15). Heavy work never runs here (Q17).
import { Injectable } from '@nestjs/common';
import {
  IMPORT_RETENTION_MAX_DAYS,
  importNoteMessage,
  type CommitImportBody,
  type ConfirmImportNamesBody,
  type CreateImportBody,
  type ImportMappingBody,
  type ImportRowsQuery,
  type ImportsQuery,
} from '@univarse/contracts';
import { TenantModels, type TenantTx } from '@univarse/db';
import { headerSignature, isCalendarDate, lagosToday, suggestHeaderRow } from '@univarse/domain';
import type { z } from 'zod';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { stale } from '../../shared/http/etag.js';
import { decodeCursor, encodeCursor } from '../../shared/http/cursor.js';
import { RateLimiter } from '../../shared/infra/rate-limiter.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { REFUSALS } from '../identity/access.guard.js';
import { isPrivileged, type Actor } from '../identity/actor.js';
import { holdsSomewhere, INSTITUTION, PolicyService } from '../identity/policy.js';
import { ProductService } from '../products/product.service.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { toCsv } from './csv-write.js';
import { heldCounts, heldProblem, ImporterRegistry, type Held, type Importer, type ImportPreview } from './importer.js';
import type { ReadSheet } from './read/sheet.js';
import { writeXlsx } from './xlsx-write.js';

type JobRow = TenantModels.Prisma.ImportJobGetPayload<object>;
type Mapping = Omit<z.infer<typeof ImportMappingBody>, 'saveAs'>;

/** The rows of an import written in one transaction: by a read, a check or a batched commit's plan, or confirming every name. 50,000 in one came near its 10 seconds on a quiet PC, and passed them on a busy one. */
export const STAGE_ROWS = 5000;

/**
 * Q14: an unfinished import expires; a finished one's rows and file go after the retention. This is the most they're ever
 * kept (docs/16 §5): the clean-up applies the institution's own, shorter time (spec 0050 Q6, A8).
 */
export const IMPORT_EXPIRY_MS = 7 * 86_400_000;
export const IMPORT_RETENTION_MS = IMPORT_RETENTION_MAX_DAYS * 86_400_000;
const TERMINAL = new Set(['DONE', 'FAILED', 'CANCELLED', 'EXPIRED']);
/** Q2: a workbook with more sheets than this is refused (each is staged). */
export const MAX_SHEETS = 30;
/**
 * docs/06 §7: `import`, 30 an hour per user. Starting an import and committing it each count, so a workbook of several
 * sheets fits with room for a retry (spec 0047 C10). Exports keep their own 10 an hour.
 */
export const IMPORTS_PER_HOUR = 30;
const IMPORT_LIMIT = [{ limit: IMPORTS_PER_HOUR, windowSec: 3600 }] as const;

const notFound = () => new ProblemError(404, 'resource.not_found', 'Not found');
const wrongState = () => new ProblemError(409, 'import.wrong_state', 'The import has moved on');

export interface SheetInfo {
  readonly index: number;
  readonly name: string;
  readonly hidden: boolean;
  readonly rows: number;
  readonly formulasWithoutValue: number;
}

@Injectable()
export class ImportsService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly registry: ImporterRegistry,
    private readonly policy: PolicyService,
    private readonly audit: AuditWriter,
    private readonly limiter: RateLimiter,
    private readonly products: ProductService,
  ) {}

  /** ADR-020: an importer of a product that's off for the institution doesn't exist for it. */
  private async on(tenantId: string, i: Importer | undefined): Promise<boolean> {
    return i !== undefined && (!i.product || (await this.products.isActive(tenantId, i.product)));
  }

  private async offered(tenantId: string): Promise<Importer[]> {
    const all = this.registry.all();
    const on = await Promise.all(all.map((i) => this.on(tenantId, i)));
    return all.filter((_, k) => on[k]);
  }

  // ─── Importers

  /** The importers the person may use: they hold its permission somewhere (Q13). */
  async importers(tenant: TenantContext, actor: Actor) {
    return {
      data: (await this.offered(tenant.tenantId))
        .filter((i) => holdsSomewhere(actor, i.permission))
        .map((i) => ({ key: i.key, title: i.title, maxRows: i.maxRows, fields: i.fields.map((f) => ({ ...f, synonyms: [...f.synonyms] })), layouts: [...i.layouts] })),
    };
  }

  /**
   * Q-B1: the importer's template: UniVarse's own workbook, made for this institution (its lists, its units), or the
   * headings alone as a CSV. Either one, filled in, is recognised on upload (Q-B2).
   */
  async template(tenant: TenantContext, actor: Actor, key: string, format: 'xlsx' | 'csv'): Promise<Buffer> {
    // A path parameter: an unknown key, or one the person may not use, is the route's plain 404.
    const i = this.registry.get(key);
    if (!i || !holdsSomewhere(actor, i.permission) || !(await this.on(tenant.tenantId, i))) throw notFound();
    const headings = i.template?.headings ?? i.fields.map((f) => f.label);
    if (format === 'csv' || !i.template) return toCsv([[...headings]]);
    const { template } = i;
    const sheets = await this.shards.tx(tenant.shardId, tenant.tenantId, (tx) => template.workbook({ tx, tenantId: tenant.tenantId, actor }));
    return writeXlsx(sheets);
  }

  private async usable(tenant: TenantContext, actor: Actor, key: string): Promise<Importer> {
    const i = this.registry.get(key);
    if (!i || !holdsSomewhere(actor, i.permission) || !(await this.on(tenant.tenantId, i))) throw new ProblemError(404, 'import.importer_unknown', 'Importer not found');
    return i;
  }

  // ─── An import

  async create(tenant: TenantContext, actor: Actor, body: z.infer<typeof CreateImportBody>, meta: SessionMeta, now = new Date()) {
    const importer = await this.usable(tenant, actor, body.importer);
    await this.limit(tenant, actor);
    const id = await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      // Only the person's own file, uploaded for an import (Q2), and only once it's clean.
      const file = await tx.fileObject.findFirst({ where: { id: body.fileId, uploadedById: actor.userId, ownerType: 'import' } });
      if (!file || file.state === 'DELETED' || file.state === 'ABANDONED') throw new ProblemError(404, 'import.file_not_found', 'File not found');
      if (file.state === 'INFECTED' || file.state === 'REJECTED' || file.state === 'SCAN_FAILED') throw new ProblemError(422, 'import.file_not_import', 'File not usable');
      if (file.state !== 'CLEAN' || !file.sha256) throw new ProblemError(409, 'import.file_not_ready', 'File not ready');
      const busy = await tx.importJob.count({ where: { fileId: file.id, state: { notIn: ['DONE', 'FAILED', 'CANCELLED', 'EXPIRED'] } } });
      if (busy) throw new ProblemError(409, 'import.file_in_use', 'File in use');
      const job = await tx.importJob.create({
        data: { tenantId: tenant.tenantId, importer: importer.key, fileId: file.id, fileSha256: file.sha256, createdBy: actor.userId, expiresAt: new Date(now.getTime() + IMPORT_EXPIRY_MS) },
      });
      await this.auditWrite(tx, tenant, actor, meta, 'import.created', job, { importer: importer.key, fileId: file.id });
      return job.id;
    });
    return this.view(tenant, actor, id);
  }

  async list(tenant: TenantContext, actor: Actor, q: z.infer<typeof ImportsQuery>) {
    const limit = q.limit ?? 50;
    // Q13: the person's own imports, and every import of an importer they hold across the institution.
    const offered = await this.offered(tenant.tenantId);
    const across = offered.filter((i) => this.policy.holds(actor, i.permission, INSTITUTION)).map((i) => i.key);
    const mine = offered.filter((i) => holdsSomewhere(actor, i.permission)).map((i) => i.key);
    const after = q.cursor ? decodeCursor(q.cursor) : null;
    if (q.cursor && !after) throw new ProblemError(400, 'request.invalid_cursor', 'Invalid cursor');
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (db) => {
      const rows = await db.importJob.findMany({
        where: {
          ...(q.importer ? { importer: q.importer } : {}),
          OR: [{ createdBy: actor.userId, importer: { in: mine } }, { importer: { in: across } }],
          ...(after ? { id: { lt: after } } : {}),
        },
        orderBy: { id: 'desc' },
        take: limit + 1,
      });
      const page = rows.slice(0, limit);
      const names = await this.names(db, page.map((r) => r.createdBy));
      const files = await this.fileNames(db, page.map((r) => r.fileId));
      const last = page.at(-1);
      return {
        data: page.map((r) => {
          const { sheets: _s, mapping: _m, ...rest } = this.toView(r, names, files, null);
          return rest;
        }),
        page: { nextCursor: rows.length > limit && last ? encodeCursor(last.id) : null, limit, hasMore: rows.length > limit },
      };
    });
  }

  async view(tenant: TenantContext, actor: Actor, id: string) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (db) => {
      const job = await this.visible(db, actor, id);
      const before = await db.importJob.findFirst({
        where: { importer: job.importer, fileSha256: job.fileSha256, state: 'DONE', id: { not: job.id } },
        orderBy: { committedAt: 'desc' },
        select: { id: true, committedAt: true },
      });
      return this.toView(job, await this.names(db, [job.createdBy]), await this.fileNames(db, [job.fileId]), before?.committedAt ? { id: before.id, at: before.committedAt.toISOString() } : null);
    });
  }

  /** The mapping screen's sheet: its first 50 rows, the suggested header row, and a saved mapping for its headers. */
  async sheet(tenant: TenantContext, actor: Actor, id: string, sheetParam: string) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (db) => {
      const job = await this.visible(db, actor, id);
      if (job.state === 'READING' || TERMINAL.has(job.state)) throw wrongState();
      const index = /^\d{1,3}$/.test(sheetParam) ? Number(sheetParam) : -1;
      const info = this.sheets(job).find((s) => s.index === index);
      if (!info) throw notFound();
      const importer = this.registry.get(job.importer);
      if (!importer) throw notFound();
      const rows = await db.importRow.findMany({ where: { importId: job.id, sheet: index }, orderBy: { n: 'asc' }, take: 50, select: { n: true, cells: true } });
      const asRows = rows.map((r) => ({ n: r.n, cells: cellsOf(r.cells) }));
      const suggested = suggestHeaderRow(asRows, importer.fields.flatMap((f) => [f.label, f.key, ...f.synonyms]));
      const header = asRows.find((r) => r.n === suggested);
      const saved = header
        ? await db.importMapping.findFirst({ where: { importer: job.importer, signature: headerSignature(header.cells) }, select: { id: true, name: true, mapping: true } })
        : null;
      return {
        sheet: info,
        rows: asRows,
        suggestedHeaderRow: suggested,
        savedMapping: saved ? { id: saved.id, name: saved.name, mapping: saved.mapping as Mapping } : null,
      };
    });
  }

  /** Q6: the mapping; the worker then checks every row. A preview may be checked again with a new mapping. */
  async map(tenant: TenantContext, actor: Actor, id: string, expected: number, body: z.infer<typeof ImportMappingBody>, meta: SessionMeta, now = new Date()) {
    await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const job = await this.lockVisible(tx, actor, id);
      if (job.version !== expected) throw stale();
      if (job.state !== 'MAPPING' && job.state !== 'PREVIEW_READY') throw wrongState();
      const importer = this.registry.get(job.importer);
      const sheet = this.sheets(job).find((s) => s.index === body.sheet);
      // A layout of another importer's kind doesn't fit this one.
      if (!importer || !sheet || !importer.layout.safeParse(body.layout).success)
        throw new ProblemError(422, 'import.mapping_invalid', 'Mapping invalid');
      const header = await tx.importRow.findFirst({
        where: { importId: job.id, sheet: body.sheet, n: body.headerRow },
        select: { cells: true },
      });
      if (!header) throw new ProblemError(422, 'import.mapping_invalid', 'Mapping invalid');
      const { saveAs, ...mapping } = body;
      await tx.importJob.update({
        where: { id: job.id },
        data: {
          mapping,
          state: 'VALIDATING',
          rows: null,
          toCreate: null,
          existing: null,
          skipped: null,
          errors: null,
          commitProblem: null,
          held: TenantModels.Prisma.DbNull,
          valueSummary: TenantModels.Prisma.DbNull,
          batches: null,
          attempts: 0,
          updatedAt: now,
          version: { increment: 1 },
        },
      });
      // Spec 0044 F2: the rows aren't touched here, whatever their number: none is shown until the check has written every
      // one below the header again. What an earlier mapping left on the others is never read (every reader asks for this
      // sheet, below this header). Rows a stopped batched commit wrote keep their outcome (Q24); a confirmation stays, bound
      // to its proposal.
      if (saveAs) {
        const signature = headerSignature(cellsOf(header.cells));
        await tx.importMapping.upsert({
          where: { tenantId_importer_signature: { tenantId: tenant.tenantId, importer: job.importer, signature } },
          create: { tenantId: tenant.tenantId, importer: job.importer, name: saveAs, signature, mapping, savedBy: actor.userId },
          update: { name: saveAs, mapping, savedBy: actor.userId, savedAt: now, version: { increment: 1 } },
        });
      }
      await this.auditWrite(tx, tenant, actor, meta, 'import.mapped', job, { sheet: body.sheet, headerRow: body.headerRow, layout: body.layout.kind, saved: Boolean(saveAs) });
    });
    return this.view(tenant, actor, id);
  }

  /** The preview, row by row (Q5: every source row below the header has an outcome). */
  async rows(tenant: TenantContext, actor: Actor, id: string, q: z.infer<typeof ImportRowsQuery>) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (db) => {
      const job = await this.visible(db, actor, id);
      if (!['PREVIEW_READY', 'COMMITTING', 'DONE'].includes(job.state) || job.rowsPurgedAt) throw wrongState();
      const m = job.mapping as Mapping | null;
      if (!m) throw wrongState();
      const limit = q.limit ?? 50;
      const after = q.cursor ? decodeCursor(q.cursor) : null;
      if (q.cursor && !after) throw new ProblemError(400, 'request.invalid_cursor', 'Invalid cursor');
      const rows = await db.importRow.findMany({
        where: { importId: job.id, sheet: m.sheet, n: { gt: m.headerRow }, outcome: q.outcome ? q.outcome : { not: null }, ...(after ? { id: { gt: after } } : {}) },
        orderBy: { id: 'asc' },
        take: limit + 1,
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const kind: ImportPreview = this.registry.get(job.importer)?.preview ?? 'unit';
      return {
        data: page.map((r) => {
          const notes = (r.notes ?? { errors: [], warnings: [] }) as {
            errors: { code: string; detail?: string }[];
            warnings: { code: string; detail?: string }[];
          };
          const as = (k: ImportPreview) => (k === kind ? (r.preview ?? null) : null) as never;
          return {
            n: r.n,
            outcome: r.outcome ?? 'SKIPPED',
            cells: cellsOf(r.cells),
            unit: as('unit'),
            staff: as('staff'),
            programme: as('programme'),
            course: as('course'),
            curriculum: as('curriculum'),
            errors: notes.errors,
            warnings: notes.warnings,
          };
        }),
        page: { nextCursor: rows.length > limit && last ? encodeCursor(last.id) : null, limit, hasMore: rows.length > limit },
      };
    });
  }

  /** Spec 0044 Q23: each distinct value of the mapped catalogue fields, and what it resolves to (the bridge's list). */
  async values(tenant: TenantContext, actor: Actor, id: string) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (db) => {
      const job = await this.visible(db, actor, id);
      if (!['PREVIEW_READY', 'COMMITTING', 'DONE'].includes(job.state) || job.rowsPurgedAt)
        throw wrongState();
      return { data: (Array.isArray(job.valueSummary) ? job.valueSummary : []) as never[] };
    });
  }

  /**
   * Spec 0044 Q23: the person confirms the proposed name splits, every one or the rows given. A row is confirmed as its
   * proposal stands now, so a later mapping that proposes another split asks again. No check runs again: the counts that
   * hold the commit are read from the rows.
   *
   * F3: every one, STAGE_ROWS to a transaction, each whole in itself (its rows, what's left to confirm, its audit). One that
   * stops part-way leaves the rest to confirm, and the commit still held.
   */
  async confirmNames(
    tenant: TenantContext,
    actor: Actor,
    id: string,
    expected: number,
    body: z.infer<typeof ConfirmImportNamesBody>,
    meta: SessionMeta,
    now = new Date(),
  ) {
    const chosen = 'all' in body ? null : [...new Set(body.rows)];
    let version = expected;
    let after = 0;
    for (let more = true; more; version++) {
      more = await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        const job = await this.lockVisible(tx, actor, id);
        if (job.version !== version) throw stale();
        if (job.state !== 'PREVIEW_READY') throw wrongState();
        const importer = this.registry.get(job.importer);
        const m = job.mapping as Mapping | null;
        if (!importer || !m) throw wrongState();
        const note = importer.confirmNote ?? '';
        const part = chosen ? { rows: chosen, more: false } : await this.namesToConfirm(tx, job.id, m, after);
        after = part.rows.at(-1) ?? after;
        const confirmed = await tx.$executeRaw`
          UPDATE import_row SET confirmed = proposal,
            preview = CASE WHEN preview IS NULL THEN NULL ELSE jsonb_set(preview, '{confirmed}', 'true'::jsonb) END,
            notes = CASE WHEN notes IS NULL THEN NULL ELSE jsonb_set(notes, '{warnings}', COALESCE((SELECT jsonb_agg(w) FROM jsonb_array_elements(notes->'warnings') w WHERE w->>'code' <> ${note}), '[]'::jsonb)) END
          WHERE import_id = ${job.id}::uuid AND sheet = ${m.sheet} AND n > ${m.headerRow} AND proposal IS NOT NULL AND done_at IS NULL AND n = ANY(${part.rows}::int[])`;
        const [left] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM import_row
          WHERE import_id = ${job.id}::uuid AND sheet = ${m.sheet} AND n > ${m.headerRow} AND outcome = 'CREATE' AND done_at IS NULL AND proposal IS NOT NULL AND confirmed IS DISTINCT FROM proposal`;
        const held = heldCounts({ ...(job.held as Held | null), names: left?.n ?? 0 });
        await tx.importJob.update({
          where: { id: job.id },
          data: {
            held: (held as TenantModels.Prisma.InputJsonValue | null) ?? TenantModels.Prisma.DbNull,
            updatedAt: now,
            version: { increment: 1 },
          },
        });
        await this.auditWrite(tx, tenant, actor, meta, 'import.names.confirmed', job, {
          rows: confirmed,
          all: chosen === null,
          stillToConfirm: left?.n ?? 0,
        });
        return part.more;
      });
    }
    return this.view(tenant, actor, id);
  }

  /** The next STAGE_ROWS rows after `after` whose proposed name isn't confirmed, and whether there may be more. */
  private async namesToConfirm(tx: TenantTx, importId: string, m: Mapping, after: number): Promise<{ rows: number[]; more: boolean }> {
    const found = await tx.$queryRaw<{ n: number }[]>`
      SELECT n FROM import_row
      WHERE import_id = ${importId}::uuid AND sheet = ${m.sheet} AND n > ${Math.max(m.headerRow, after)} AND proposal IS NOT NULL AND done_at IS NULL AND confirmed IS DISTINCT FROM proposal
      ORDER BY n LIMIT ${STAGE_ROWS}`;
    return { rows: found.map((r) => r.n), more: found.length === STAGE_ROWS };
  }

  /** Q15: the rows in error, with their values and messages, as a CSV the person downloads. Audited. */
  async report(tenant: TenantContext, actor: Actor, id: string, meta: SessionMeta): Promise<{ name: string; body: Buffer }> {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const job = await this.lockVisible(tx, actor, id, false);
      const m = job.mapping as Mapping | null;
      if (!m || !['PREVIEW_READY', 'COMMITTING', 'DONE'].includes(job.state) || job.rowsPurgedAt) throw wrongState();
      const header = await tx.importRow.findFirst({ where: { importId: job.id, sheet: m.sheet, n: m.headerRow }, select: { cells: true } });
      const rows = await tx.importRow.findMany({ where: { importId: job.id, sheet: m.sheet, n: { gt: m.headerRow }, outcome: 'ERROR' }, orderBy: { n: 'asc' } });
      const lines = [
        ['Row', 'Why it can’t be imported', ...(header ? cellsOf(header.cells) : [])],
        ...rows.map((r) => {
          const notes = (r.notes ?? { errors: [] }) as { errors: { code: string; detail?: string }[] };
          const why = notes.errors.map((e) => (e.detail ? `${importNoteMessage(e.code)} (${e.detail})` : importNoteMessage(e.code))).join(' ');
          return [String(r.n), why, ...cellsOf(r.cells)];
        }),
      ];
      await this.auditWrite(tx, tenant, actor, meta, 'import.report.downloaded', job, { rows: rows.length });
      return { name: `import-${job.id.slice(0, 8)}-errors.csv`, body: toCsv(lines) };
    });
  }

  /** Q10: the commit, with step-up (the route's) and an Idempotency-Key; the worker writes it (Q11). */
  async commit(tenant: TenantContext, actor: Actor, id: string, expected: number, body: z.infer<typeof CommitImportBody>, key: string, meta: SessionMeta, now = new Date()) {
    const replay = await this.shards.tx(tenant.shardId, tenant.tenantId, (tx) => tx.importJob.findUnique({ where: { tenantId_commitKey: { tenantId: tenant.tenantId, commitKey: key } }, select: { id: true, committedBy: true } }));
    if (replay) {
      if (replay.id !== id || replay.committedBy !== actor.userId) throw new ProblemError(409, 'import.key_reused', 'Key reused');
      return { view: await this.view(tenant, actor, id), replayed: true };
    }
    await this.limit(tenant, actor);
    if (!isCalendarDate(body.takesEffect)) throw new ProblemError(422, 'org.unit.effective_date_invalid', 'Invalid date');
    if (body.takesEffect > lagosToday(now)) throw new ProblemError(422, 'org.unit.effective_date_future', 'Future date');
    try {
      await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        const job = await this.lockVisible(tx, actor, id);
        // Q-A5: the route is for a signed-in person, so the importer's privileged write asks for MFA here (step-up is the route's).
        const importer = this.registry.get(job.importer);
        if (importer && isPrivileged(importer.permission) && actor.mfaAt === null) throw REFUSALS.mfa_required();
        if (job.version !== expected) throw stale();
        if (job.state !== 'PREVIEW_READY') throw wrongState();
        // What waits for the person holds the commit, skipped rows or not (spec 0044 Q23, spec 0047 Q28).
        const held = heldProblem(job.held as Held | null);
        if (held) throw new ProblemError(422, held, 'Something waits for an answer');
        if ((job.errors ?? 0) > 0 && !body.skipRowsInError)
          throw new ProblemError(422, 'import.has_errors', 'Rows in error');
        if ((job.toCreate ?? 0) === 0)
          throw new ProblemError(422, 'import.nothing_to_commit', 'Nothing to commit');
        // Q-A3: the worker acts as the person committing, with the MFA and step-up this request carried, at this moment.
        await tx.importJob.update({
          where: { id: job.id },
          data: {
            state: 'COMMITTING',
            commitKey: key,
            committedBy: actor.userId,
            committedAt: now,
            takesEffect: new Date(`${body.takesEffect}T00:00:00Z`),
            skipErrors: body.skipRowsInError,
            commitProblem: null,
            batches: null,
            attempts: 0,
            leaseUntil: null,
            leaseToken: null,
            updatedAt: now,
            version: { increment: 1 },
          },
        });
        await this.auditWrite(tx, tenant, actor, meta, 'import.commit.requested', job, {
          takesEffect: body.takesEffect,
          skipRowsInError: body.skipRowsInError,
          toCreate: job.toCreate,
          errors: job.errors,
        });
      });
    } catch (err) {
      // Q11: one commit per importer per institution at a time (a unique index); the same key raced in: its replay.
      // The busy index's name (`import_job_one_commit_key`) also holds "commit_key", so it's told apart first.
      const target = uniqueTarget(err);
      if (target?.includes('one_commit')) throw new ProblemError(409, 'import.commit_busy', 'Another commit is running');
      if (target?.includes('commit_key')) return { view: await this.view(tenant, actor, id), replayed: true };
      if (target !== null) throw new ProblemError(409, 'import.commit_busy', 'Another commit is running');
      throw err;
    }
    return { view: await this.view(tenant, actor, id), replayed: false };
  }

  async cancel(tenant: TenantContext, actor: Actor, id: string, meta: SessionMeta, now = new Date()) {
    await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const job = await this.lockVisible(tx, actor, id);
      // Spec 0044 Q25: a batched commit may be cancelled while it runs: it stops before its next batch (this lock waits for
      // a batch being written), and the batches written stay.
      const batched = this.registry.get(job.importer)?.mode === 'batched';
      if (
        !['READING', 'MAPPING', 'VALIDATING', 'PREVIEW_READY'].includes(job.state) &&
        !(batched && job.state === 'COMMITTING')
      )
        throw wrongState();
      await tx.importJob.update({
        where: { id: job.id },
        data: { state: 'CANCELLED', endedAt: now, purgeAfter: new Date(now.getTime() + IMPORT_RETENTION_MS), leaseUntil: null, leaseToken: null, updatedAt: now, version: { increment: 1 } },
      });
      await this.auditWrite(
        tx,
        tenant,
        actor,
        meta,
        'import.cancelled',
        job,
        job.state === 'COMMITTING'
          ? { batchesWritten: job.batchesDone, created: job.createdCount ?? 0 }
          : {},
      );
    });
    return this.view(tenant, actor, id);
  }

  // ─── Saved mappings

  async mappings(tenant: TenantContext, actor: Actor) {
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (db) => {
      const keys = this.registry.all().filter((i) => holdsSomewhere(actor, i.permission)).map((i) => i.key);
      const rows = await db.importMapping.findMany({ where: { importer: { in: keys } }, orderBy: { savedAt: 'desc' } });
      const names = await this.names(db, rows.map((r) => r.savedBy));
      return { data: rows.map((r) => ({ id: r.id, importer: r.importer, name: r.name, savedAt: r.savedAt.toISOString(), savedBy: { id: r.savedBy, displayName: names.get(r.savedBy) ?? '' } })) };
    });
  }

  async forgetMapping(tenant: TenantContext, actor: Actor, id: string, meta: SessionMeta): Promise<void> {
    if (!UUID.test(id)) throw notFound();
    await this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const m = await tx.importMapping.findUnique({ where: { id } });
      const importer = m ? this.registry.get(m.importer) : undefined;
      if (!m || !importer || !holdsSomewhere(actor, importer.permission)) throw notFound();
      await tx.importMapping.delete({ where: { id } });
      await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: 'import.mapping.forgotten', entityType: 'import_mapping', entityId: id, after: { importer: m.importer }, ...SessionService.auditMeta(meta) });
    });
  }

  // ─── Helpers

  /** Q13: the creator, or anyone holding the importer's permission across the institution. Otherwise 404. */
  private canSee(actor: Actor, job: Pick<JobRow, 'createdBy' | 'importer'>): boolean {
    const importer = this.registry.get(job.importer);
    if (!importer) return false;
    if (job.createdBy === actor.userId) return holdsSomewhere(actor, importer.permission);
    return this.policy.holds(actor, importer.permission, INSTITUTION);
  }

  private async visible(db: TenantTx, actor: Actor, id: string): Promise<JobRow> {
    if (!UUID.test(id)) throw notFound();
    const job = await db.importJob.findUnique({ where: { id } });
    if (!job || !this.canSee(actor, job) || !(await this.on(job.tenantId, this.registry.get(job.importer)))) throw notFound();
    return job;
  }

  private async lockVisible(tx: TenantTx, actor: Actor, id: string, lock = true): Promise<JobRow> {
    if (!UUID.test(id)) throw notFound();
    if (lock) await tx.$queryRaw`SELECT 1 FROM import_job WHERE id = ${id}::uuid FOR UPDATE`;
    return this.visible(tx, actor, id);
  }

  private sheets(job: JobRow): SheetInfo[] {
    return Array.isArray(job.sheets) ? (job.sheets as unknown as SheetInfo[]) : [];
  }

  private async limit(tenant: TenantContext, actor: Actor): Promise<void> {
    const r = await this.limiter.hit(`${tenant.tenantId}:import:user:${actor.userId}`, IMPORT_LIMIT);
    if (!r.allowed) throw Object.assign(new ProblemError(429, 'request.rate_limited', 'Too many imports. Try again later.'), { retryAfterSec: r.retryAfterSec });
  }

  private async names(db: TenantTx, ids: readonly string[]): Promise<Map<string, string>> {
    const users = await db.userAccount.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, displayName: true } });
    return new Map(users.map((u) => [u.id, u.displayName]));
  }

  private async fileNames(db: TenantTx, ids: readonly string[]): Promise<Map<string, string>> {
    const files = await db.fileObject.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, originalName: true } });
    return new Map(files.map((f) => [f.id, f.originalName]));
  }

  private toView(job: JobRow, names: ReadonlyMap<string, string>, files: ReadonlyMap<string, string>, before: { id: string; at: string } | null) {
    const counts = job.rows === null ? null : { rows: job.rows, toCreate: job.toCreate ?? 0, existing: job.existing ?? 0, skipped: job.skipped ?? 0, errors: job.errors ?? 0 };
    return {
      id: job.id,
      importer: job.importer,
      state: job.state,
      fileId: job.fileId,
      fileName: files.get(job.fileId) ?? '',
      createdAt: job.createdAt.toISOString(),
      createdBy: { id: job.createdBy, displayName: names.get(job.createdBy) ?? '' },
      sheets: job.sheets === null ? null : this.sheets(job),
      mapping: (job.mapping ?? null) as (Mapping & { fromTemplate?: boolean }) | null,
      counts,
      sameFileBefore: before,
      takesEffect: job.takesEffect ? job.takesEffect.toISOString().slice(0, 10) : null,
      committedAt: job.state === 'DONE' && job.committedAt ? job.committedAt.toISOString() : null,
      createdCount: job.createdCount,
      failure: job.failure ?? job.commitProblem,
      expiresAt: job.expiresAt.toISOString(),
      version: job.version,
      held: heldCounts(job.held as Held | null),
      batches: job.batches === null ? null : { total: job.batches, done: job.batchesDone },
    };
  }

  private async auditWrite(tx: TenantTx, tenant: TenantContext, actor: Actor, meta: SessionMeta, action: string, job: Pick<JobRow, 'id' | 'importer'>, after: Record<string, unknown>): Promise<void> {
    await this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action, entityType: 'import_job', entityId: job.id, after: { importer: job.importer, ...after }, ...SessionService.auditMeta(meta) });
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Q-B2: the sheet that is the importer's template filled in: visible, and headed in its first row by exactly the
 * template's headings, in order (case and spacing aside). The first such sheet, or null.
 */
export function templateSheet(sheets: readonly Pick<ReadSheet, 'hidden' | 'rows'>[], headings: readonly string[]): number | null {
  const want = headerSignature(headings);
  const i = sheets.findIndex((s) => !s.hidden && s.rows[0]?.n === 1 && headerSignature(s.rows[0].cells) === want);
  return i < 0 ? null : i;
}

/** A row's cells as stored (a JSON array of strings). */
export function cellsOf(v: unknown): string[] {
  return Array.isArray(v) ? v.map((c) => (typeof c === 'string' ? c : '')) : [];
}

function uniqueTarget(err: unknown): string | null {
  const e = err as { code?: unknown; meta?: { target?: unknown; constraint?: unknown; driverAdapterError?: { cause?: { constraint?: { fields?: unknown } } } }; message?: unknown };
  if (e.code !== 'P2002') return null;
  return JSON.stringify([e.meta?.target, e.meta?.constraint, e.meta?.driverAdapterError?.cause?.constraint?.fields, e.message]);
}
