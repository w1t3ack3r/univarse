// Spec 0051 Q4, Q19: a training sandbox's routes, under its institution. Each declares its permission (the platform route
// sweep fails one that doesn't); creating and closing need a fresh step-up by their permissions' catalogue entries.
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { PlatformOps } from '@univarse/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { parse } from '../../shared/http/validate.js';
import { CurrentPlatformActor, RequirePlatformPermission, requestMeta } from '../identity/access.js';
import type { PlatformActor } from '../identity/types.js';
import { idempotencyKey } from '../provisioning/idempotency-key.js';
import { PlatformSandboxesService } from './sandboxes.service.js';

@Controller('api/platform/v1/tenants')
export class PlatformSandboxesController {
  constructor(private readonly sandboxes: PlatformSandboxesService) {}

  /** 202: the request is recorded; the worker builds it. A replay answers the same, with `Idempotent-Replayed`. */
  @Post(':id/sandbox')
  @RequirePlatformPermission('platform.tenant.provision')
  async create(@CurrentPlatformActor() actor: PlatformActor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const key = idempotencyKey(req);
    const result = await this.sandboxes.create(actor, id, key, parse(PlatformOps.createSandbox.body, body), requestMeta(req));
    res.status(202);
    if (result.replayed) res.header('idempotent-replayed', 'true');
    return { tenantId: result.tenantId, jobId: result.jobId };
  }

  @Get(':id/sandbox')
  @RequirePlatformPermission('platform.tenant.read')
  view(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.sandboxes.view(id);
  }

  @Post(':id/sandbox/close')
  @RequirePlatformPermission('platform.tenant.offboard')
  @HttpCode(204)
  async close(@CurrentPlatformActor() actor: PlatformActor, @Param('id', new ParseUUIDPipe()) id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    await this.sandboxes.close(actor, id, parse(PlatformOps.closeSandbox.body, body).sandboxId, requestMeta(req));
  }
}
