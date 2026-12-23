// Spec 0049: what the calendar's use cases share.
import type { CalendarProblem } from '@univarse/domain';
import { lagosDayCloses, lagosDayOpens } from '@univarse/domain';
import { ProblemError } from '../../shared/errors/problem.js';
import { hasFreshStepUp, type Actor } from '../identity/actor.js';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const notFound = (code = 'resource.not_found') => new ProblemError(404, code, 'Not found');
export const problem = (status: number, code: string, message: string) => new ProblemError(status, code, message, message);
export const refuse = (p: CalendarProblem, status = 422) => problem(status, p.code, p.message);

/** Q6, Q10, Q11, T44: a consequential change needs a fresh step-up, decided here because it depends on the clock. */
export function requireStepUp(actor: Actor, now: Date): void {
  if (!hasFreshStepUp(actor, now)) throw new ProblemError(428, 'auth.step_up_required', 'Confirm your identity to continue');
}

/** The unique index a write broke, by its name, or null if the error isn't that. */
export function brokenIndex(err: unknown): string | null {
  const e = err as { code?: unknown; meta?: { driverAdapterError?: { cause?: { constraint?: { index?: unknown } } } } } | null;
  if (e?.code !== 'P2002') return null;
  const index = e.meta?.driverAdapterError?.cause?.constraint?.index;
  return typeof index === 'string' ? index : null;
}

/** A `date` column's day, `YYYY-MM-DD` (Prisma reads it as UTC midnight). */
export const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
/** A day for a `date` column. */
export const dateOf = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

/** Q7: a time given as an instant, or as a day (opening at 00:00, closing at 23:59:59 Lagos time). */
export const openingOf = (b: { opensAt?: string | undefined; opensOn?: string | undefined }): Date | undefined =>
  b.opensAt !== undefined ? new Date(b.opensAt) : b.opensOn !== undefined ? lagosDayOpens(b.opensOn) : undefined;
export const closingOf = (b: { closesAt?: string | undefined; closesOn?: string | undefined }): Date | undefined =>
  b.closesAt !== undefined ? new Date(b.closesAt) : b.closesOn !== undefined ? lagosDayCloses(b.closesOn) : undefined;

export const VIEW = 'calendar.view';
export const MANAGE = 'calendar.manage';
