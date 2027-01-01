import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ProblemError } from '../../shared/errors/problem.js';

const IdempotencyKey = z.uuid();

/** Spec 0034 Q12: required on create. A missing or malformed key is refused before anything is read. */
export function idempotencyKey(req: FastifyRequest): string {
  const raw = req.headers['idempotency-key'];
  const parsed = IdempotencyKey.safeParse(Array.isArray(raw) ? undefined : raw);
  if (!parsed.success) {
    throw Object.assign(new ProblemError(400, 'request.invalid', 'An Idempotency-Key header (a UUID) is required'), {
      errors: [{ path: 'Idempotency-Key', code: 'required', message: 'A UUID is required' }],
    });
  }
  return parsed.data;
}

/** A key answers again only for the request it was first used for. */
export const keyReused = () => new ProblemError(409, 'request.key_reused', 'That Idempotency-Key was used for another request');
