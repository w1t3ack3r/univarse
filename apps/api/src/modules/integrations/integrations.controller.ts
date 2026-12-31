import { Body, Controller, Get, HttpCode, Param, Post, Put, Req, Res } from '@nestjs/common';
import { IntegrationsOps, MessagingOps } from '@univarse/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Contract } from '../../openapi/contract.js';
import { etagOf } from '../../shared/http/etag.js';
import { parse } from '../../shared/http/validate.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { CurrentActor, RequirePermission } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { Product } from '../products/product.guard.js';
import { IntegrationsService } from './integrations.service.js';
import { MessagingService } from './messaging.service.js';

const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id });
const tagged = <T extends { version: number }>(reply: FastifyReply, view: T): T => {
  void reply.header('etag', etagOf(view.version));
  return view;
};

/** Spec 0050 Q8 to Q14: payment connections. Reading shows no part of a secret; both writes need step-up (the permission's flag). */
@Controller('api/v1/integrations')
@Product('core')
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Contract(IntegrationsOps.listConnections)
  @Get()
  @RequirePermission('settings.tenant.view')
  list(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.integrations.list(tenant, actor);
  }

  @Contract(IntegrationsOps.putConnection)
  @Put(':provider')
  @RequirePermission('settings.integration.manage')
  async put(
    @CurrentTenant() tenant: TenantContext,
    @CurrentActor() actor: Actor,
    @Param('provider') provider: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return tagged(reply, await this.integrations.put(tenant, actor, provider, parse(IntegrationsOps.putConnection.body, body), req.headers['if-match'], meta(req)));
  }

  @Contract(IntegrationsOps.removeConnection)
  @Post(':provider/remove')
  @HttpCode(200)
  @RequirePermission('settings.integration.manage')
  async remove(
    @CurrentTenant() tenant: TenantContext,
    @CurrentActor() actor: Actor,
    @Param('provider') provider: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    return tagged(reply, await this.integrations.remove(tenant, actor, provider, req.headers['if-match'], meta(req)));
  }
}

/** Spec 0050 Q15, Q16: how the institution's messages are signed. */
@Controller('api/v1/messaging/identity')
@Product('core')
export class MessagingController {
  constructor(private readonly messaging: MessagingService) {}

  @Contract(MessagingOps.getMessagingIdentity)
  @Get()
  @RequirePermission('settings.tenant.view')
  async get(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.messaging.view(tenant, actor));
  }

  @Contract(MessagingOps.putMessagingIdentity)
  @Put()
  @RequirePermission('settings.branding.manage')
  async put(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.messaging.update(tenant, actor, parse(MessagingOps.putMessagingIdentity.body, body), req.headers['if-match'], meta(req)));
  }

  @Contract(MessagingOps.confirmReplyTo)
  @Post('reply-to/confirm')
  @HttpCode(200)
  @RequirePermission('settings.branding.manage')
  async confirm(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.messaging.confirm(tenant, actor, parse(MessagingOps.confirmReplyTo.body, body).code, meta(req)));
  }
}
