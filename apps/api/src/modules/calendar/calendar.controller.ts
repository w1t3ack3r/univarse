// Spec 0049 (P2-S6 PR A, Core): the academic calendar. Everyone with `calendar.view` (every seeded role) reads it; the
// Registry (`calendar.manage`, at the institution) sets it. Activating a session and starting a semester need step-up on the
// route; a window's or an override's change needs it once it has opened, decided by the use case on the server's clock.
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { CalendarOps } from '@univarse/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Contract } from '../../openapi/contract.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { etagOf, requireIfMatch } from '../../shared/http/etag.js';
import { parse } from '../../shared/http/validate.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { CurrentActor, RequirePermission, RequireScopedPermission, RequireStepUp } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { Product } from '../products/product.guard.js';
import { CalendarService } from './calendar.service.js';

/** A type's key from the path: a malformed one is 404, as an unknown one would be. */
function typeKey(key: string): string {
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) throw new ProblemError(404, 'resource.not_found', 'Not found');
  return key;
}
const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id });
const ifMatch = (req: FastifyRequest) => requireIfMatch(req.headers['if-match']);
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
function created(reply: FastifyReply, replayed: boolean): void {
  void reply.status(201);
  if (replayed) void reply.header('idempotent-replayed', 'true');
}

@Controller('api/v1/calendar')
@Product('core')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Contract(CalendarOps.getCalendar)
  @Get()
  @RequireScopedPermission('calendar.view')
  overview(@CurrentTenant() tenant: TenantContext) {
    return this.calendar.overview(tenant);
  }

  @Contract(CalendarOps.getCalendarTypes)
  @Get('types')
  @RequireScopedPermission('calendar.view')
  types(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.calendar.types(tenant, actor);
  }

  @Contract(CalendarOps.savePeriodType)
  @Put('period-types/:key')
  @RequirePermission('calendar.manage')
  async savePeriodType(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('key') key: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.savePeriodType(tenant, actor, typeKey(key), parse(CalendarOps.savePeriodType.body, body), ifMatch(req), meta(req)));
  }

  @Contract(CalendarOps.saveWindowType)
  @Put('window-types/:key')
  @RequirePermission('calendar.manage')
  async saveWindowType(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('key') key: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.saveWindowType(tenant, actor, typeKey(key), parse(CalendarOps.saveWindowType.body, body), ifMatch(req), meta(req)));
  }

  @Contract(CalendarOps.listSessions)
  @Get('sessions')
  @RequireScopedPermission('calendar.view')
  sessions(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.calendar.listSessions(tenant, actor);
  }

  @Contract(CalendarOps.createSession)
  @Post('sessions')
  @RequirePermission('calendar.manage')
  async createSession(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const { view, replayed } = await this.calendar.createSession(tenant, actor, parse(CalendarOps.createSession.body, body), idempotencyKey(req), meta(req));
    created(reply, replayed);
    return tagged(reply, view);
  }

  @Contract(CalendarOps.getSession)
  @Get('sessions/:id')
  @RequireScopedPermission('calendar.view')
  async session(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.session(tenant, actor, id));
  }

  @Contract(CalendarOps.updateSession)
  @Patch('sessions/:id')
  @RequirePermission('calendar.manage')
  async updateSession(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.updateSession(tenant, actor, id, parse(CalendarOps.updateSession.body, body), ifMatch(req), meta(req)));
  }

  @Contract(CalendarOps.deleteSession)
  @Delete('sessions/:id')
  @HttpCode(204)
  @RequirePermission('calendar.manage')
  async deleteSession(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    await this.calendar.deleteSession(tenant, actor, id, ifMatch(req), meta(req));
  }

  @Contract(CalendarOps.scheduleSession)
  @Post('sessions/:id/schedule')
  @HttpCode(200)
  @RequirePermission('calendar.manage')
  async schedule(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.scheduleSession(tenant, actor, id, ifMatch(req), meta(req)));
  }

  @Contract(CalendarOps.activateSession)
  @Post('sessions/:id/activate')
  @HttpCode(200)
  @RequirePermission('calendar.manage')
  @RequireStepUp()
  async activate(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.activateSession(tenant, actor, id, ifMatch(req), meta(req)));
  }

  @Contract(CalendarOps.archiveSession)
  @Post('sessions/:id/archive')
  @HttpCode(200)
  @RequirePermission('calendar.manage')
  async archive(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.archiveSession(tenant, actor, id, ifMatch(req), meta(req)));
  }

  @Contract(CalendarOps.createPeriod)
  @Post('sessions/:id/periods')
  @RequirePermission('calendar.manage')
  async createPeriod(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const view = await this.calendar.createPeriod(tenant, actor, id, parse(CalendarOps.createPeriod.body, body), meta(req));
    void reply.status(201);
    return view;
  }

  @Contract(CalendarOps.updatePeriod)
  @Patch('periods/:id')
  @RequirePermission('calendar.manage')
  updatePeriod(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.calendar.updatePeriod(tenant, actor, id, parse(CalendarOps.updatePeriod.body, body), ifMatch(req), meta(req));
  }

  @Contract(CalendarOps.deletePeriod)
  @Delete('periods/:id')
  @HttpCode(204)
  @RequirePermission('calendar.manage')
  async deletePeriod(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    await this.calendar.deletePeriod(tenant, actor, id, ifMatch(req), meta(req));
  }

  @Contract(CalendarOps.startPeriod)
  @Post('periods/:id/start')
  @HttpCode(200)
  @RequirePermission('calendar.manage')
  @RequireStepUp()
  startPeriod(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest) {
    return this.calendar.startPeriod(tenant, actor, id, ifMatch(req), meta(req));
  }

  @Contract(CalendarOps.createWindow)
  @Post('sessions/:id/windows')
  @RequirePermission('calendar.manage')
  async createWindow(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const { view, replayed } = await this.calendar.createWindow(tenant, actor, id, parse(CalendarOps.createWindow.body, body), idempotencyKey(req), meta(req));
    created(reply, replayed);
    return tagged(reply, view);
  }

  @Contract(CalendarOps.getWindow)
  @Get('windows/:id')
  @RequireScopedPermission('calendar.view')
  async window(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.window(tenant, actor, id));
  }

  @Contract(CalendarOps.updateWindow)
  @Patch('windows/:id')
  @RequirePermission('calendar.manage')
  async updateWindow(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.updateWindow(tenant, actor, id, parse(CalendarOps.updateWindow.body, body), ifMatch(req), meta(req)));
  }

  @Contract(CalendarOps.deleteWindow)
  @Delete('windows/:id')
  @HttpCode(204)
  @RequirePermission('calendar.manage')
  async deleteWindow(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    await this.calendar.deleteWindow(tenant, actor, id, ifMatch(req), meta(req));
  }

  @Contract(CalendarOps.closeWindow)
  @Post('windows/:id/close')
  @HttpCode(200)
  @RequirePermission('calendar.manage')
  @RequireStepUp()
  async closeWindow(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.closeWindow(tenant, actor, id, parse(CalendarOps.closeWindow.body, body).reason, ifMatch(req), meta(req)));
  }

  @Contract(CalendarOps.setOverride)
  @Post('windows/:id/overrides')
  @HttpCode(200)
  @RequirePermission('calendar.manage')
  async setOverride(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.setOverride(tenant, actor, id, parse(CalendarOps.setOverride.body, body), ifMatch(req), meta(req)));
  }

  @Contract(CalendarOps.removeOverride)
  @Post('overrides/:id/remove')
  @HttpCode(200)
  @RequirePermission('calendar.manage')
  async removeOverride(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.calendar.removeOverride(tenant, actor, id, parse(CalendarOps.removeOverride.body, body), ifMatch(req), meta(req)));
  }

  @Contract(CalendarOps.getWindowApplies)
  @Get('windows/:id/applies')
  @RequireScopedPermission('calendar.view')
  applies(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    // The window is found first: an unknown one is 404 whatever the query (spec 0011 OA2).
    return this.calendar.applies(tenant, actor, id, () => parse(CalendarOps.getWindowApplies.query, query).programmeId);
  }

  @Contract(CalendarOps.getProgrammeWindows)
  @Get('applies')
  @RequireScopedPermission('calendar.view')
  programmeWindows(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Query() query: unknown) {
    const q = parse(CalendarOps.getProgrammeWindows.query, query);
    return this.calendar.programmeWindows(tenant, actor, q.programmeId, q.sessionId);
  }
}
