// Spec 0044 (P2-S3): the staff routes. Each declares its permission. The routes on a person or a unit are scoped
// (spec 0040 Q14): the guard admits a caller holding the permission somewhere, and the use case decides against the
// loaded staff member's current units (Q22) or the loaded unit, 404 if out of scope. The catalogues, offices and
// governance bodies are the institution's (Q18). Step-up: by the permission's flag (appointments, grants, catalogues,
// bodies), by the route (invitations), or by what a change does (statuses, numbers, held email changes).
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { CatalogueList, StaffOps } from '@univarse/contracts';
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
import { AppointmentsService } from './appointments.service.js';
import { StaffCatalogueService } from './catalogue.service.js';
import { GovernanceService } from './governance.service.js';
import { StaffGrantsService } from './grants.service.js';
import { StaffService } from './staff.service.js';

const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id });
const IdempotencyKey = z.uuid();

/** Required on create. A missing or malformed key is refused before anything is read. */
function idempotencyKey(req: FastifyRequest): string {
  const raw = req.headers['idempotency-key'];
  const parsed = IdempotencyKey.safeParse(Array.isArray(raw) ? undefined : raw);
  if (!parsed.success) {
    throw Object.assign(new ProblemError(400, 'request.invalid', 'An Idempotency-Key header (a UUID) is required'), {
      errors: [{ path: 'Idempotency-Key', code: 'required', message: 'A UUID is required' }],
    });
  }
  return parsed.data;
}

const withEtag = <T extends { version: number }>(reply: FastifyReply, view: T): T => {
  void reply.header('etag', etagOf(view.version));
  return view;
};

@Controller('api/v1')
@Product('core')
export class StaffController {
  constructor(
    private readonly staff: StaffService,
    private readonly appointments: AppointmentsService,
    private readonly grants: StaffGrantsService,
    private readonly catalogue: StaffCatalogueService,
    private readonly governance: GovernanceService,
  ) {}

  // ─── Staff

  @Contract(StaffOps.listStaff)
  @Get('staff')
  @RequireScopedPermission('staff.profile.view')
  list(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.staff.list(tenant, actor, parse(StaffOps.listStaff.query, query));
  }

  @Contract(StaffOps.createStaff)
  @Post('staff')
  @RequireScopedPermission('staff.profile.manage')
  async create(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const { view, replayed } = await this.staff.create(tenant, actor, parse(StaffOps.createStaff.body, body), key, meta(req));
    void reply.status(201);
    if (replayed) void reply.header('idempotent-replayed', 'true');
    return withEtag(reply, view);
  }

  @Contract(StaffOps.getStaffDesk)
  @Get('staff/desk')
  @RequireScopedPermission('staff.profile.view')
  desk(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.staff.desk(tenant, actor);
  }

  @Contract(StaffOps.listStaffRoleOptions)
  @Get('staff/roles')
  // A read of the role catalogue: not behind identity.role.assign, whose step-up would block a page's load.
  @RequireScopedPermission('staff.profile.view')
  roleOptions(@CurrentTenant() tenant: TenantContext) {
    return this.grants.roleOptions(tenant);
  }

  @Contract(StaffOps.listStaffEmailChanges)
  @Get('staff/email-changes')
  @RequireScopedPermission('staff.profile.manage')
  emailChanges(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.staff.listEmailChanges(tenant, actor);
  }

  @Contract(StaffOps.approveStaffEmailChange)
  @Post('staff/email-changes/:id/approve')
  @HttpCode(200)
  @RequireScopedPermission('staff.profile.manage')
  approveEmail(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest) {
    return this.staff.decideEmailChange(tenant, actor, id, true, meta(req));
  }

  @Contract(StaffOps.rejectStaffEmailChange)
  @Post('staff/email-changes/:id/reject')
  @HttpCode(200)
  @RequireScopedPermission('staff.profile.manage')
  rejectEmail(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest) {
    return this.staff.decideEmailChange(tenant, actor, id, false, meta(req));
  }

  @Contract(StaffOps.getStaffCatalogues)
  @Get('staff/catalogues')
  @RequireScopedPermission('staff.profile.view')
  catalogues(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.catalogue.catalogues(tenant, actor);
  }

  @Contract(StaffOps.saveStaffCatalogueEntry)
  @Put('staff/catalogues/:list/:key')
  @RequirePermission('staff.catalogue.manage')
  async saveEntry(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('list') list: string, @Param('key') key: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    // The contract's 404 for a list that isn't one (a path value is never a 400).
    const known = CatalogueList.safeParse(list);
    if (!known.success) throw new ProblemError(404, 'resource.not_found', 'Not found');
    const l = known.data;
    const parsed = parse(StaffOps.saveStaffCatalogueEntry.body, body);
    return withEtag(reply, await this.catalogue.saveEntry(tenant, actor, l, key, requireIfMatch(req.headers['if-match']), parsed, meta(req)));
  }

  @Contract(StaffOps.inviteStaffBulk)
  @Post('staff/invite')
  @HttpCode(200)
  @RequireScopedPermission('staff.profile.manage')
  @RequireStepUp()
  inviteBulk(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest) {
    const b = parse(StaffOps.inviteStaffBulk.body, body);
    return this.staff.invite(tenant, actor, b.unitId !== undefined ? { unitId: b.unitId } : { staffIds: b.staffIds ?? [] }, meta(req));
  }

  @Contract(StaffOps.getStaff)
  @Get('staff/:id')
  @RequireScopedPermission('staff.profile.view')
  async get(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    return withEtag(reply, await this.staff.view(tenant, actor, id));
  }

  @Contract(StaffOps.updateStaff)
  @Patch('staff/:id')
  @RequireScopedPermission('staff.profile.manage')
  async update(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(StaffOps.updateStaff.body, body);
    return withEtag(reply, await this.staff.update(tenant, actor, id, requireIfMatch(req.headers['if-match']), parsed, meta(req)));
  }

  @Contract(StaffOps.getStaffHistory)
  @Get('staff/:id/history')
  @RequireScopedPermission('staff.profile.manage')
  history(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.staff.history(tenant, actor, id);
  }

  @Contract(StaffOps.addStaffUnit)
  @Post('staff/:id/units')
  @HttpCode(200)
  @RequireScopedPermission('staff.profile.manage')
  async addUnit(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return withEtag(reply, await this.staff.addUnit(tenant, actor, id, parse(StaffOps.addStaffUnit.body, body), meta(req)));
  }

  @Contract(StaffOps.endStaffUnit)
  @Post('staff/:id/units/:unitId/end')
  @HttpCode(200)
  @RequireScopedPermission('staff.profile.manage')
  async endUnit(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Param('unitId') unitId: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return withEtag(reply, await this.staff.endUnit(tenant, actor, id, unitId, parse(StaffOps.endStaffUnit.body, body), meta(req)));
  }

  @Contract(StaffOps.changeStaffEmail)
  @Post('staff/:id/email')
  @HttpCode(200)
  @RequireScopedPermission('staff.profile.manage')
  changeEmail(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.staff.changeEmail(tenant, actor, id, parse(StaffOps.changeStaffEmail.body, body), meta(req));
  }

  @Contract(StaffOps.inviteStaff)
  @Post('staff/:id/invite')
  @HttpCode(200)
  @RequireScopedPermission('staff.profile.manage')
  @RequireStepUp()
  invite(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest) {
    return this.staff.invite(tenant, actor, { staffIds: [id] }, meta(req));
  }

  @Contract(StaffOps.listStaffRoles)
  @Get('staff/:id/roles')
  @RequireScopedPermission('staff.profile.manage')
  roles(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.grants.list(tenant, actor, id);
  }

  @Contract(StaffOps.grantStaffRole)
  @Post('staff/:id/roles')
  @RequireScopedPermission('identity.role.assign')
  grant(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.grants.grant(tenant, actor, id, parse(StaffOps.grantStaffRole.body, body), meta(req));
  }

  @Contract(StaffOps.revokeStaffRole)
  @Post('staff/:id/roles/:grantId/revoke')
  @HttpCode(200)
  @RequireScopedPermission('identity.role.assign')
  revoke(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Param('grantId') grantId: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.grants.revoke(tenant, actor, id, grantId, parse(StaffOps.revokeStaffRole.body, body), meta(req));
  }

  // ─── Appointments

  @Contract(StaffOps.listAppointments)
  @Get('appointments')
  @RequireScopedPermission('staff.profile.view')
  appointmentsList(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.appointments.list(tenant, actor, parse(StaffOps.listAppointments.query, query));
  }

  @Contract(StaffOps.makeAppointment)
  @Post('appointments')
  @RequireScopedPermission('staff.appointment.manage')
  async appoint(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const { row, replayed } = await this.appointments.make(tenant, actor, parse(StaffOps.makeAppointment.body, body), key, meta(req));
    void reply.status(201);
    if (replayed) void reply.header('idempotent-replayed', 'true');
    return row;
  }

  @Contract(StaffOps.endAppointment)
  @Post('appointments/:id/end')
  @HttpCode(200)
  @RequireScopedPermission('staff.appointment.manage')
  endAppointment(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.appointments.end(tenant, actor, id, parse(StaffOps.endAppointment.body, body), meta(req));
  }

  @Contract(StaffOps.extendAppointment)
  @Post('appointments/:id/extend')
  @HttpCode(200)
  @RequireScopedPermission('staff.appointment.manage')
  extendAppointment(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.appointments.extend(tenant, actor, id, parse(StaffOps.extendAppointment.body, body), meta(req));
  }

  @Contract(StaffOps.cancelAppointment)
  @Post('appointments/:id/cancel')
  @HttpCode(200)
  @RequireScopedPermission('staff.appointment.manage')
  cancelAppointment(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.appointments.cancel(tenant, actor, id, parse(StaffOps.cancelAppointment.body, body), meta(req));
  }

  // ─── Offices

  @Contract(StaffOps.listVacancies)
  @Get('offices/vacancies')
  @RequireScopedPermission('staff.profile.view')
  vacancies(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.appointments.vacancies(tenant, actor);
  }

  @Contract(StaffOps.listOffices)
  @Get('offices')
  @RequireScopedPermission('staff.profile.view')
  offices(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.catalogue.offices(tenant, actor);
  }

  @Contract(StaffOps.saveOffice)
  @Put('offices/:key')
  @RequirePermission('staff.catalogue.manage')
  async saveOffice(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('key') key: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(StaffOps.saveOffice.body, body);
    return withEtag(reply, await this.catalogue.saveOffice(tenant, actor, key, requireIfMatch(req.headers['if-match']), parsed, meta(req)));
  }

  // ─── Governance bodies

  @Contract(StaffOps.listGovernanceBodies)
  @Get('governance-bodies')
  @RequireScopedPermission('staff.profile.view')
  bodies(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.governance.list(tenant, actor);
  }

  @Contract(StaffOps.createGovernanceBody)
  @Post('governance-bodies')
  @RequirePermission('governance.body.manage')
  async createBody(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const { view, replayed } = await this.governance.create(tenant, actor, parse(StaffOps.createGovernanceBody.body, body), key, meta(req));
    void reply.status(201);
    if (replayed) void reply.header('idempotent-replayed', 'true');
    return withEtag(reply, view);
  }

  @Contract(StaffOps.getGovernanceBody)
  @Get('governance-bodies/:id')
  @RequireScopedPermission('staff.profile.view')
  async body(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    return withEtag(reply, await this.governance.view(tenant, actor, id));
  }

  @Contract(StaffOps.updateGovernanceBody)
  @Patch('governance-bodies/:id')
  @RequirePermission('governance.body.manage')
  async updateBody(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(StaffOps.updateGovernanceBody.body, body);
    return withEtag(reply, await this.governance.update(tenant, actor, id, requireIfMatch(req.headers['if-match']), parsed, meta(req)));
  }

  @Contract(StaffOps.addGovernanceMember)
  @Post('governance-bodies/:id/members')
  @RequirePermission('governance.body.manage')
  async addMember(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const { row, replayed } = await this.governance.addMember(tenant, actor, id, parse(StaffOps.addGovernanceMember.body, body), key, meta(req));
    void reply.status(201);
    if (replayed) void reply.header('idempotent-replayed', 'true');
    return row;
  }

  @Contract(StaffOps.endGovernanceMember)
  @Post('governance-bodies/:id/members/:memberId/end')
  @HttpCode(200)
  @RequirePermission('governance.body.manage')
  endMember(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Param('memberId') memberId: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.governance.endMember(tenant, actor, id, memberId, parse(StaffOps.endGovernanceMember.body, body), meta(req));
  }
}
