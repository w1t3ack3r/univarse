// Spec 0047: what the catalogue's controllers read from a request and put on a reply.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ProblemError } from '../../shared/errors/problem.js';
import { etagOf, requireIfMatch } from '../../shared/http/etag.js';

export const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id });
export const ifMatch = (req: FastifyRequest) => requireIfMatch(req.headers['if-match']);
const IdempotencyKey = z.uuid();

export function idempotencyKey(req: FastifyRequest): string {
  const raw = req.headers['idempotency-key'];
  const parsed = IdempotencyKey.safeParse(Array.isArray(raw) ? undefined : raw);
  if (parsed.success) return parsed.data;
  throw Object.assign(new ProblemError(400, 'request.invalid', 'An Idempotency-Key header (a UUID) is required'), {
    errors: [{ path: 'Idempotency-Key', code: 'required', message: 'A UUID is required' }],
  });
}

export const tagged = <T extends { version: number }>(reply: FastifyReply, view: T): T => {
  void reply.header('etag', etagOf(view.version));
  return view;
};

/** 201 for what was created, and for the same request sent again, which says so. */
export function created(reply: FastifyReply, replayed: boolean): void {
  void reply.status(201);
  if (replayed) void reply.header('idempotent-replayed', 'true');
}
