// Spec 0047 (P2-S4, ADR-041): courses and their equivalences, Core's. A read needs the permission somewhere and no more
// (Q24); every write is decided by the use case on what it loads (404 outside the caller's scope). An equivalence is decided
// with an institution-wide grant and a fresh step-up, never by the person who proposed it.
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { CourseOps } from '@univarse/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Contract } from '../../openapi/contract.js';
import { parse } from '../../shared/http/validate.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { CurrentActor, RequirePermission, RequireScopedPermission } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { Product } from '../products/product.guard.js';
import { created, idempotencyKey, ifMatch, meta, tagged } from './catalogue-http.js';
import { CoursesService } from './courses.service.js';
import { EquivalencesService } from './equivalences.service.js';

@Controller('api/v1')
@Product('core')
export class CoursesController {
  constructor(
    private readonly courses: CoursesService,
    private readonly equivalences: EquivalencesService,
  ) {}

  // ─── Courses

  @Contract(CourseOps.listCourses)
  @Get('courses')
  @RequireScopedPermission('catalogue.course.view')
  list(@CurrentTenant() tenant: TenantContext, @Query() query: unknown) {
    return this.courses.list(tenant, parse(CourseOps.listCourses.query, query));
  }

  @Contract(CourseOps.getCourse)
  @Get('courses/:id')
  @RequireScopedPermission('catalogue.course.view')
  async get(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const { asAt } = parse(CourseOps.getCourse.query, query);
    return tagged(reply, await this.courses.view(tenant, actor, id, asAt ?? null));
  }

  @Contract(CourseOps.getCourseHistory)
  @Get('courses/:id/history')
  @RequireScopedPermission('catalogue.course.view')
  history(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.courses.history(tenant, actor, id);
  }

  @Contract(CourseOps.createCourse)
  @Post('courses')
  @RequireScopedPermission('catalogue.course.manage')
  async create(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const { view, replayed } = await this.courses.create(tenant, actor, parse(CourseOps.createCourse.body, body), key, meta(req));
    created(reply, replayed);
    return tagged(reply, view);
  }

  @Contract(CourseOps.updateCourse)
  @Patch('courses/:id')
  @RequireScopedPermission('catalogue.course.manage')
  async update(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CourseOps.updateCourse.body, body);
    return tagged(reply, await this.courses.update(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CourseOps.retireCourse)
  @Post('courses/:id/retire')
  @HttpCode(200)
  @RequireScopedPermission('catalogue.course.manage')
  async retire(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CourseOps.retireCourse.body, body);
    return tagged(reply, await this.courses.retire(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CourseOps.reactivateCourse)
  @Post('courses/:id/reactivate')
  @HttpCode(200)
  @RequireScopedPermission('catalogue.course.manage')
  async reactivate(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CourseOps.reactivateCourse.body, body);
    return tagged(reply, await this.courses.reactivate(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  // ─── Equivalences

  @Contract(CourseOps.listEquivalences)
  @Get('equivalences')
  @RequireScopedPermission('catalogue.course.view')
  listEquivalences(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.equivalences.list(tenant, actor, parse(CourseOps.listEquivalences.query, query));
  }

  @Contract(CourseOps.getEquivalence)
  @Get('equivalences/:id')
  @RequireScopedPermission('catalogue.course.view')
  async getEquivalence(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.equivalences.view(tenant, actor, id));
  }

  @Contract(CourseOps.proposeEquivalence)
  @Post('equivalences')
  @RequireScopedPermission('catalogue.equivalence.propose')
  async propose(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const { view, replayed } = await this.equivalences.propose(tenant, actor, parse(CourseOps.proposeEquivalence.body, body), key, meta(req));
    created(reply, replayed);
    return tagged(reply, view);
  }

  @Contract(CourseOps.withdrawEquivalence)
  @Post('equivalences/:id/withdraw')
  @HttpCode(200)
  @RequireScopedPermission('catalogue.equivalence.propose')
  async withdraw(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.equivalences.withdraw(tenant, actor, id, ifMatch(req), meta(req)));
  }

  @Contract(CourseOps.proposeEquivalenceEnd)
  @Post('equivalences/:id/propose-end')
  @HttpCode(200)
  @RequireScopedPermission('catalogue.equivalence.propose')
  async proposeEnd(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CourseOps.proposeEquivalenceEnd.body, body);
    return tagged(reply, await this.equivalences.proposeEnd(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CourseOps.approveEquivalence)
  @Post('equivalences/:id/approve')
  @HttpCode(200)
  @RequirePermission('catalogue.equivalence.approve')
  async approve(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CourseOps.approveEquivalence.body, body);
    return tagged(reply, await this.equivalences.approve(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CourseOps.rejectEquivalence)
  @Post('equivalences/:id/reject')
  @HttpCode(200)
  @RequirePermission('catalogue.equivalence.approve')
  async reject(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const { reason } = parse(CourseOps.rejectEquivalence.body, body);
    return tagged(reply, await this.equivalences.reject(tenant, actor, id, ifMatch(req), reason, meta(req)));
  }
}
