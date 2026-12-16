// Spec 0048: what the curriculum module's use cases share. Its own, not the catalogue's (ADR-041: Academics reads the
// catalogue only through its exported directory).
import type { CurriculumProblem } from '@univarse/domain';
import { ProblemError } from '../../shared/errors/problem.js';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const notFound = (code = 'resource.not_found') => new ProblemError(404, code, 'Not found');
export const problem = (status: number, code: string, message: string) => new ProblemError(status, code, message, message);
export const refuse = (p: CurriculumProblem, status = 422) => problem(status, p.code, p.message);
export const badCursor = () => problem(400, 'request.invalid', 'That cursor isn’t one of ours.');

/** The unique index a write broke, by its name, or null if the error isn't that. */
export function brokenIndex(err: unknown): string | null {
  const e = err as { code?: unknown; meta?: { driverAdapterError?: { cause?: { constraint?: { index?: unknown } } } } } | null;
  if (e?.code !== 'P2002') return null;
  const index = e.meta?.driverAdapterError?.cause?.constraint?.index;
  return typeof index === 'string' ? index : null;
}

export const VIEW = 'curriculum.version.view';
export const PREPARE = 'curriculum.version.prepare';
