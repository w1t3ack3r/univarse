// Spec 0051 Q21 to Q24: every institution's bulk imports, as the worker copied them (spec 0043 Q16), read through the
// console's role. Counts, states, fixed codes and times: the copy holds nothing else. Reading only: the console has no
// way into an institution's own import, so nothing here cancels, retries or opens one.
import { Inject, Injectable } from '@nestjs/common';
import { DEFAULT_PAGE_LIMIT, importFailure, type PlatformImport, type PlatformImports, type PlatformOps } from '@univarse/contracts';
import type { PlatformClient, PlatformModels } from '@univarse/db';
import { IMPORT_FAILED_FOR_MS, IMPORT_SERVED_STATUSES, IMPORT_STUCK_MS, IMPORT_WAITING_STATES, IMPORT_WORKING_STATES, importGroup, isImportStuck, SERVABLE_SHARD_STATUSES, type ImportGroup } from '@univarse/domain';
import type { z } from 'zod';
import { ProblemError } from '../../shared/errors/problem.js';
import { decodeCursor, encodeCursor } from '../../shared/http/cursor.js';
import { literal } from '../../shared/http/search.js';
import { CONSOLE_DB } from '../platform-config.js';

type Query = z.infer<typeof PlatformOps.imports.query>;
type Where = PlatformModels.Prisma.PlatformTenantImportWhereInput;

const SELECT = {
  id: true,
  importer: true,
  state: true,
  failure: true,
  rows: true,
  toCreate: true,
  createdCount: true,
  existing: true,
  skipped: true,
  errors: true,
  batches: true,
  batchesDone: true,
  createdAt: true,
  changedAt: true,
  endedAt: true,
  tenant: { select: { id: true, slug: true, shortName: true, status: true, shard: { select: { status: true } } } },
} as const;
type Row = PlatformModels.Prisma.PlatformTenantImportGetPayload<{ select: typeof SELECT }>;

/** The worker touches only these institutions' imports (the import runner's own rule). */
const SERVED = { status: { in: [...IMPORT_SERVED_STATUSES] }, shard: { status: { in: [...SERVABLE_SHARD_STATUSES] } } };
const isServed = (t: Row['tenant']) => (IMPORT_SERVED_STATUSES as readonly string[]).includes(t.status) && (SERVABLE_SHARD_STATUSES as readonly string[]).includes(t.shard.status);
const stuckWhere = (now: Date): Where => ({ state: { in: [...IMPORT_WORKING_STATES] }, changedAt: { lte: new Date(now.getTime() - IMPORT_STUCK_MS) }, tenant: SERVED });

/** `importGroup`, as a filter. A test holds the two together. */
function groupWhere(group: ImportGroup, now: Date): Where {
  switch (group) {
    case 'attention':
      return { OR: [{ state: 'FAILED' }, stuckWhere(now)] };
    case 'working':
      return { state: { in: [...IMPORT_WORKING_STATES] }, NOT: stuckWhere(now) };
    case 'waiting':
      return { state: { in: [...IMPORT_WAITING_STATES] } };
    case 'finished':
      return { state: { in: ['DONE', 'CANCELLED', 'EXPIRED'] } };
  }
}

function view(r: Row, now: Date): PlatformImport {
  // The copy's own check holds `state` to these names.
  const facts = { state: r.state as PlatformImport['state'], changedAt: r.changedAt, served: isServed(r.tenant) };
  const group = importGroup(facts, now);
  return {
    id: r.id,
    institution: { id: r.tenant.id, slug: r.tenant.slug, name: r.tenant.shortName },
    importer: r.importer,
    state: facts.state,
    group,
    paused: !facts.served && (group === 'waiting' || group === 'working'),
    failure: r.failure === null ? null : importFailure(r.failure),
    rows: r.rows,
    toCreate: r.toCreate,
    created: r.createdCount,
    existing: r.existing,
    skipped: r.skipped,
    errors: r.errors,
    batches: r.batches,
    batchesDone: r.batchesDone,
    startedAt: r.createdAt.toISOString(),
    changedAt: r.changedAt.toISOString(),
    endedAt: r.endedAt?.toISOString() ?? null,
  };
}

@Injectable()
export class PlatformImportsView {
  constructor(@Inject(CONSOLE_DB) private readonly db: PlatformClient) {}

  /** Newest first, by when each was started: that never changes, so a page can't shift under the reader as imports move. */
  async list(q: Query, tenantId?: string, now = new Date()): Promise<PlatformImports> {
    if (tenantId !== undefined && !(await this.db.tenant.findUnique({ where: { id: tenantId }, select: { id: true } }))) throw new ProblemError(404, 'resource.not_found', 'Not found');
    const limit = q.limit ?? DEFAULT_PAGE_LIMIT;
    let after: { id: string; createdAt: Date } | null = null;
    if (q.cursor) {
      const id = decodeCursor(q.cursor);
      after = id ? await this.db.platformTenantImport.findFirst({ where: { id, ...(tenantId ? { tenantId } : {}) }, select: { id: true, createdAt: true } }) : null;
      if (!after) throw new ProblemError(400, 'request.invalid_cursor', 'Invalid cursor');
    }
    const term = q.q ? { contains: literal(q.q), mode: 'insensitive' as const } : null;
    const rows = await this.db.platformTenantImport.findMany({
      where: {
        ...(tenantId ? { tenantId } : {}),
        ...(q.importer ? { importer: q.importer } : {}),
        AND: [
          q.state ? { state: q.state } : {},
          q.group ? groupWhere(q.group, now) : {},
          // Spec 0051 A9: practice imports are out of the page unless asked for. An institution's own list is its own.
          tenantId === undefined && q.sandboxes !== 'true' ? { tenant: { kind: 'INSTITUTION' } } : {},
          term ? { tenant: { OR: [{ legalName: term }, { shortName: term }, { slug: term }] } } : {},
          after ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] } : {},
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: SELECT,
    });
    const data = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    const last = data.at(-1);
    return { data: data.map((r) => view(r, now)), page: { nextCursor: hasMore && last ? encodeCursor(last.id) : null, limit, hasMore } };
  }

  /**
   * Q23, for the inbox: what failed in the last 7 days, and what stopped moving, for as long as it hasn't moved (a
   * stuck import that left the inbox by its age would look dealt with). The longest waiting first.
   */
  async attention(now: Date): Promise<(PlatformImport & { reason: 'failed' | 'stuck' })[]> {
    const rows = await this.db.platformTenantImport.findMany({
      where: { tenant: { kind: 'INSTITUTION' }, OR: [{ state: 'FAILED', changedAt: { gt: new Date(now.getTime() - IMPORT_FAILED_FOR_MS) } }, stuckWhere(now)] },
      orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
      select: SELECT,
    });
    return rows.map((r) => ({ ...view(r, now), reason: isImportStuck({ state: r.state as PlatformImport['state'], changedAt: r.changedAt, served: isServed(r.tenant) }, now) ? ('stuck' as const) : ('failed' as const) }));
  }
}
