// Spec 0047 (P2-S4, ADR-041): the catalogue's routes, Core's. Each declares its permission. A read of programmes or the
// lists needs the permission somewhere and no more (Q24); every write, and every accreditation record, is decided by the
// use case on what it loads (404 outside the caller's scope).
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { CatalogueOps } from '@univarse/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Contract } from '../../openapi/contract.js';
import { parse } from '../../shared/http/validate.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { CurrentActor, RequirePermission, RequireScopedPermission, RequireStepUp } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { Product } from '../products/product.guard.js';
import { AccreditationService } from './accreditation.service.js';
import { created, idempotencyKey, ifMatch, meta, tagged } from './catalogue-http.js';
import { EquivalencesService } from './equivalences.service.js';
import { ProgrammesService } from './programmes.service.js';
import { CatalogueSettingsService } from './settings.service.js';

@Controller('api/v1')
@Product('core')
export class CatalogueController {
  constructor(
    private readonly settings: CatalogueSettingsService,
    private readonly programmes: ProgrammesService,
    private readonly accreditation: AccreditationService,
    private readonly equivalences: EquivalencesService,
  ) {}

  // ─── The lists

  @Contract(CatalogueOps.getCatalogueSettings)
  @Get('catalogue/settings')
  @RequireScopedPermission('catalogue.programme.view')
  getSettings(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.settings.view(tenant, actor);
  }

  @Contract(CatalogueOps.saveQualification)
  @Put('catalogue/settings/qualifications/:key')
  @RequirePermission('catalogue.settings.manage')
  async saveQualification(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('key') key: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.saveQualification.body, body);
    return tagged(reply, await this.settings.saveQualification(tenant, actor, key, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CatalogueOps.saveEntryMode)
  @Put('catalogue/settings/entry-modes/:key')
  @RequirePermission('catalogue.settings.manage')
  async saveEntryMode(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('key') key: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.saveEntryMode.body, body);
    return tagged(reply, await this.settings.saveEntryMode(tenant, actor, key, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CatalogueOps.saveCourseLevel)
  @Put('catalogue/settings/course-levels/:key')
  @RequirePermission('catalogue.settings.manage')
  async saveCourseLevel(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('key') key: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.saveCourseLevel.body, body);
    return tagged(reply, await this.settings.saveSimple(tenant, actor, 'course_level', key, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CatalogueOps.saveCourseTag)
  @Put('catalogue/settings/course-tags/:key')
  @RequirePermission('catalogue.settings.manage')
  async saveCourseTag(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('key') key: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.saveCourseTag.body, body);
    return tagged(reply, await this.settings.saveSimple(tenant, actor, 'course_tag', key, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CatalogueOps.saveTeachingSubject)
  @Put('catalogue/settings/teaching-subjects/:key')
  @RequirePermission('catalogue.settings.manage')
  async saveTeachingSubject(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('key') key: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.saveTeachingSubject.body, body);
    return tagged(reply, await this.settings.saveTeachingSubject(tenant, actor, key, ifMatch(req), parsed, meta(req)));
  }

  // ─── Programmes

  @Contract(CatalogueOps.getCatalogueDesk)
  @Get('catalogue/desk')
  @RequireScopedPermission('catalogue.programme.view')
  async desk(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    // One answer, extended by PR D2 (the owner, 2026-12-09): each count is its own service's, as its list is.
    const [programmes, equivalencesToDecide] = await Promise.all([this.programmes.desk(tenant, actor), this.equivalences.toDecideCount(tenant, actor)]);
    return { ...programmes, equivalencesToDecide };
  }

  @Contract(CatalogueOps.listProgrammes)
  @Get('programmes')
  @RequireScopedPermission('catalogue.programme.view')
  list(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.programmes.list(tenant, actor, parse(CatalogueOps.listProgrammes.query, query));
  }

  @Contract(CatalogueOps.getProgramme)
  @Get('programmes/:id')
  @RequireScopedPermission('catalogue.programme.view')
  async get(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const { asAt } = parse(CatalogueOps.getProgramme.query, query);
    return tagged(reply, await this.programmes.view(tenant, actor, id, asAt ?? null));
  }

  @Contract(CatalogueOps.getProgrammeHistory)
  @Get('programmes/:id/history')
  @RequireScopedPermission('catalogue.programme.view')
  history(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.programmes.history(tenant, actor, id);
  }

  @Contract(CatalogueOps.createProgramme)
  @Post('programmes')
  @RequireScopedPermission('catalogue.programme.manage')
  async create(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const { view, replayed } = await this.programmes.create(tenant, actor, parse(CatalogueOps.createProgramme.body, body), key, meta(req));
    created(reply, replayed);
    return tagged(reply, view);
  }

  @Contract(CatalogueOps.updateProgramme)
  @Patch('programmes/:id')
  @RequireScopedPermission('catalogue.programme.manage')
  async update(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.updateProgramme.body, body);
    return tagged(reply, await this.programmes.update(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  /** Q7: another unit's head gains authority over the programme. */
  @Contract(CatalogueOps.changeProgrammeOwner)
  @Post('programmes/:id/owner')
  @HttpCode(200)
  @RequireScopedPermission('catalogue.programme.manage')
  @RequireStepUp()
  async changeOwner(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.changeProgrammeOwner.body, body);
    return tagged(reply, await this.programmes.changeOwner(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CatalogueOps.changeProgrammeStatus)
  @Post('programmes/:id/status')
  @HttpCode(200)
  @RequireScopedPermission('catalogue.programme.manage')
  @RequireStepUp()
  async changeStatus(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.changeProgrammeStatus.body, body);
    return tagged(reply, await this.programmes.changeStatus(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CatalogueOps.changeProgrammeCode)
  @Post('programmes/:id/code')
  @HttpCode(200)
  @RequireScopedPermission('catalogue.programme.manage')
  @RequireStepUp()
  async changeCode(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.changeProgrammeCode.body, body);
    return tagged(reply, await this.programmes.changeCode(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CatalogueOps.setProgrammeParticipants)
  @Put('programmes/:id/participants')
  @RequireScopedPermission('catalogue.programme.manage')
  async setParticipants(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.setProgrammeParticipants.body, body);
    return tagged(reply, await this.programmes.setParticipants(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CatalogueOps.setProgrammeEntryRoutes)
  @Put('programmes/:id/entry-routes')
  @RequireScopedPermission('catalogue.programme.manage')
  async setEntryRoutes(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.setProgrammeEntryRoutes.body, body);
    return tagged(reply, await this.programmes.setEntryRoutes(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CatalogueOps.setProgrammeOptions)
  @Put('programmes/:id/options')
  @RequireScopedPermission('catalogue.programme.manage')
  async setOptions(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.setProgrammeOptions.body, body);
    return tagged(reply, await this.programmes.setOptions(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CatalogueOps.setProgrammeProgressions)
  @Put('programmes/:id/progressions')
  @RequireScopedPermission('catalogue.programme.manage')
  async setProgressions(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CatalogueOps.setProgrammeProgressions.body, body);
    return tagged(reply, await this.programmes.setProgressions(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  // ─── Accreditation

  @Contract(CatalogueOps.getProgrammeAccreditation)
  @Get('programmes/:id/accreditation')
  @RequireScopedPermission('catalogue.accreditation.view')
  programmeAccreditation(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.accreditation.ofProgramme(tenant, actor, id);
  }

  @Contract(CatalogueOps.listAccreditation)
  @Get('accreditation')
  @RequireScopedPermission('catalogue.accreditation.view')
  listAccreditation(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.accreditation.list(tenant, actor, parse(CatalogueOps.listAccreditation.query, query));
  }

  @Contract(CatalogueOps.recordAccreditation)
  @Post('accreditation')
  @RequireScopedPermission('catalogue.accreditation.manage')
  async recordAccreditation(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const { row, replayed } = await this.accreditation.record(tenant, actor, parse(CatalogueOps.recordAccreditation.body, body), key, meta(req));
    created(reply, replayed);
    return row;
  }

  @Contract(CatalogueOps.voidAccreditation)
  @Post('accreditation/:id/void')
  @HttpCode(200)
  @RequireScopedPermission('catalogue.accreditation.manage')
  voidAccreditation(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { reason } = parse(CatalogueOps.voidAccreditation.body, body);
    return this.accreditation.void(tenant, actor, id, reason, meta(req));
  }
}
