// Spec 0049 Q15–Q20 (PR B, Core): the session rollover. `calendar.rollover.run` (the Registrar's) for every route;
// confirming a run and confirming its activation need step-up. A dry run and a confirmation take an Idempotency-Key.
import { Body, Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { CalendarOps } from '@univarse/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Contract } from '../../openapi/contract.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { etagOf, requireIfMatch } from '../../shared/http/etag.js';
import { parse } from '../../shared/http/validate.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { CurrentActor, RequirePermission, RequireStepUp } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { Product } from '../products/product.guard.js';
import { RolloverService } from './rollover.service.js';

const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id });
const IdempotencyKey = z.uuid();
function idempotencyKey(req: FastifyRequest): string {
  const raw = req.headers['idempotency-key'];
  const parsed = IdempotencyKey.safeParse(Array.isArray(raw) ? undefined : raw);
  if (parsed.success) return parsed.data;
  throw Object.assign(new ProblemError(400, 'request.invalid', 'An Idempotency-Key header (a UUID) is required'), {
    errors: [{ path: 'Idempotency-Key', code: 'required', message: 'A UUID is required' }],
  });
}
const tagged = <T extends { version: number }>(reply: FastifyReply, view: T): T => {
  void reply.header('etag', etagOf(view.version));
  return view;
};
const replayedOn = (reply: FastifyReply, replayed: boolean) => {
  if (replayed) void reply.header('idempotent-replayed', 'true');
};

@Controller('api/v1/calendar/rollover')
@Product('core')
export class RolloverController {
  constructor(private readonly rollover: RolloverService) {}

  @Contract(CalendarOps.listRollovers)
  @Get()
  @RequirePermission('calendar.rollover.run')
  list(@CurrentTenant() tenant: TenantContext) {
    return this.rollover.list(tenant);
  }

  @Contract(CalendarOps.startRollover)
  @Post()
  @RequirePermission('calendar.rollover.run')
  async start(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const { view, replayed } = await this.rollover.start(tenant, actor, parse(CalendarOps.startRollover.body, body), idempotencyKey(req), meta(req));
    void reply.status(201);
    replayedOn(reply, replayed);
    return tagged(reply, view);
  }

  @Contract(CalendarOps.getRollover)
  @Get(':id')
  @RequirePermission('calendar.rollover.run')
  async get(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.rollover.get(tenant, actor, id));
  }

  @Contract(CalendarOps.confirmRollover)
  @Post(':id/confirm')
  @HttpCode(200)
  @RequirePermission('calendar.rollover.run')
  @RequireStepUp()
  async confirm(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const { view, replayed } = await this.rollover.confirm(tenant, actor, id, parse(CalendarOps.confirmRollover.body, body), idempotencyKey(req), meta(req));
    replayedOn(reply, replayed);
    return tagged(reply, view);
  }

  @Contract(CalendarOps.activateRollover)
  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermission('calendar.rollover.run')
  @RequireStepUp()
  async activate(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.rollover.activate(tenant, actor, id, parse(CalendarOps.activateRollover.body, body), requireIfMatch(req.headers['if-match']), meta(req)));
  }

  @Contract(CalendarOps.cancelRollover)
  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('calendar.rollover.run')
  async cancel(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.rollover.cancel(tenant, actor, id, requireIfMatch(req.headers['if-match']), meta(req)));
  }
}
