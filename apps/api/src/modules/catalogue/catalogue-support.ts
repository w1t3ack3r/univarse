// Spec 0047: what the catalogue's use cases share.
import type { TenantTx } from '@univarse/db';
import { effectiveDateProblem, lagosToday, type CatalogueProblem, type UnitState, type UnitTypeKind } from '@univarse/domain';
import { ProblemError } from '../../shared/errors/problem.js';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const notFound = (code = 'resource.not_found') => new ProblemError(404, code, 'Not found');
export const problem = (status: number, code: string, message: string) => new ProblemError(status, code, message, message);
/** A cursor that doesn't decode, or names nothing here (shared/http/cursor.ts). */
export const badCursor = () => problem(400, 'request.invalid', 'That cursor isn’t one of ours.');
export const refuse = (p: CatalogueProblem, status = 422) => problem(status, p.code, p.message);
/** A `date` column's value as `YYYY-MM-DD`. */
export const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
export const dayOrNull = (d: Date | null): string | null => (d === null ? null : dayOf(d));

/** Q11: the change's day: real, today in Lagos or earlier, and never before the change before it (spec 0042 Q7's rule). */
export function effectiveDay(given: string | undefined, now: Date, notBefore: string | null): string {
  const today = lagosToday(now);
  const day = given ?? today;
  const p = effectiveDateProblem(day, today, notBefore);
  if (p) throw problem(422, p.code.replace('org.unit.', 'catalogue.'), p.message);
  return day;
}

/**
 * The lists and what uses them change one after the other: a programme's write reads the lists under the shared lock, and
 * a list's edit takes it alone, so no programme is written against a level or a family that's being taken away.
 */
export const lockListsShared = (tx: TenantTx, tenantId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`catalogue-lists:${tenantId}`}, 0))`;
export const lockListsAlone = (tx: TenantTx, tenantId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`catalogue-lists:${tenantId}`}, 0))`;

export interface HeldUnit {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
  readonly path: string;
  readonly state: UnitState;
  readonly kind: UnitTypeKind | null;
}

/**
 * The units, their rows held against being archived or moved meanwhile (Q27: archiving takes the row alone and then counts
 * what the unit has). Locked in id order. An unknown or malformed id is 404.
 */
export async function holdUnits(tx: TenantTx, ids: readonly string[]): Promise<HeldUnit[]> {
  const wanted = [...new Set(ids.map((i) => i.toLowerCase()))];
  if (wanted.some((i) => !UUID.test(i))) throw notFound('catalogue.unit_not_found');
  if (wanted.length === 0) return [];
  const held = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM org_unit WHERE id = ANY (${wanted}::uuid[]) ORDER BY id FOR SHARE`;
  if (held.length !== wanted.length) throw notFound('catalogue.unit_not_found');
  const rows = await tx.orgUnit.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, code: true, path: true, state: true, unitType: { select: { kind: true } } } });
  return rows.map((u) => ({ id: u.id, name: u.name, code: u.code, path: u.path, state: u.state, kind: u.unitType?.kind ?? null }));
}

/** The unique index a write broke, by its name, or null if the error isn't that. */
export function brokenIndex(err: unknown): string | null {
  const e = err as { code?: unknown; meta?: { driverAdapterError?: { cause?: { constraint?: { index?: unknown } } } } } | null;
  if (e?.code !== 'P2002') return null;
  const index = e.meta?.driverAdapterError?.cause?.constraint?.index;
  return typeof index === 'string' ? index : null;
}
