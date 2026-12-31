import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req, Res } from '@nestjs/common';
import { BrandingOps, LetterheadOps } from '@univarse/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Contract } from '../../openapi/contract.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { etagOf } from '../../shared/http/etag.js';
import { parse } from '../../shared/http/validate.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { CurrentActor, RequirePermission } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { Product } from '../products/product.guard.js';
import { BrandingService } from './branding.service.js';
import { LetterheadService } from './letterhead.service.js';

const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id });
const tagged = <T extends { version: number }>(reply: FastifyReply, view: T): T => {
  void reply.header('etag', etagOf(view.version));
  return view;
};

/** Spec 0050 Q17: the institution's own colour and logo. Every write needs step-up (the permission's flag). */
@Controller('api/v1/branding')
@Product('core')
export class BrandingController {
  constructor(private readonly branding: BrandingService) {}

  @Contract(BrandingOps.putColour)
  @Put('colour')
  @RequirePermission('settings.branding.manage')
  colour(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.branding.setColour(tenant, actor, parse(BrandingOps.putColour.body, body).primaryColor, meta(req));
  }

  @Contract(BrandingOps.putLogo)
  @Put('logo')
  @RequirePermission('settings.branding.manage')
  logo(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.branding.setLogo(tenant, actor, parse(BrandingOps.putLogo.body, body).base64, meta(req));
  }

  @Contract(BrandingOps.removeLogo)
  @Delete('logo')
  @RequirePermission('settings.branding.manage')
  removeLogo(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Req() req: FastifyRequest) {
    return this.branding.removeLogo(tenant, actor, meta(req));
  }
}

/** Spec 0050 Q18: the letterhead, published in versions that never change. */
@Controller('api/v1/letterhead')
@Product('core')
export class LetterheadController {
  constructor(private readonly letterhead: LetterheadService) {}

  @Contract(LetterheadOps.getLetterhead)
  @Get()
  @RequirePermission('settings.tenant.view')
  async get(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.letterhead.view(tenant, actor));
  }

  @Contract(LetterheadOps.putLetterheadDraft)
  @Put('draft')
  @RequirePermission('settings.branding.manage')
  async draft(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.letterhead.saveDraft(tenant, actor, parse(LetterheadOps.putLetterheadDraft.body, body), req.headers['if-match'], meta(req)));
  }

  @Contract(LetterheadOps.publishLetterhead)
  @Post('publish')
  @HttpCode(200)
  @RequirePermission('settings.branding.manage')
  async publish(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.letterhead.publish(tenant, actor, parse(LetterheadOps.publishLetterhead.body, body).fingerprint, req.headers['if-match'], meta(req)));
  }

  /** As its checked type, for the page's preview: the global hook adds nosniff and the CSP. Signed-in only, so never cached. */
  @Contract(LetterheadOps.letterheadLogo)
  @Get('versions/:number/logo')
  @RequirePermission('settings.tenant.view')
  async versionLogo(@CurrentTenant() tenant: TenantContext, @Param('number') number: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const logo = await this.letterhead.logo(tenant, number);
    if (!logo) throw new ProblemError(404, 'resource.not_found', 'Not found');
    const etag = `"${logo.sha256}"`;
    void reply.header('etag', etag);
    if (req.headers['if-none-match'] === etag) {
      void reply.code(304);
      return '';
    }
    void reply.header('content-type', logo.mime).header('content-length', String(logo.bytes.length));
    return Buffer.from(logo.bytes);
  }
}
