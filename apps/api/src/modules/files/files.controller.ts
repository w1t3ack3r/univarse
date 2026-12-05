import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { FilesOps } from '@univarse/contracts';
import { Contract } from '../../openapi/contract.js';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { parse } from '../../shared/http/validate.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { CurrentActor, RequireScopedPermission } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { Product } from '../products/product.guard.js';
import { contentDisposition } from './file-types.js';
import { FilesService } from './files.service.js';

const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id });

/**
 * Spec 0010. Own documents only (D2): another user's file, in this tenant or another, is the same 404
 * as a nonexistent id. Every route is a resource route under the spec 0009 sweep (RS6, FU2).
 * Spec 0044 Q14: the permissions are held at any scope, since every seeded role carries them (spec 0010 D2) and a
 * Lecturer's, Dean's or HOD's grant is on a unit; the file is decided by its owner, never by the grant's scope.
 */
@Controller('api/v1/files')
@Product('core')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Contract(FilesOps.requestUpload)
  @Post('uploads')
  @RequireScopedPermission('files.file.upload')
  @HttpCode(201)
  async requestUpload(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest) {
    return this.files.requestUpload(tenant, actor, parse(FilesOps.requestUpload.body, body), meta(req));
  }

  @Contract(FilesOps.listFiles)
  @Get()
  @RequireScopedPermission('files.file.read')
  async list(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return { data: await this.files.list(tenant, actor) };
  }

  @Contract(FilesOps.getFile)
  @Get(':id')
  @RequireScopedPermission('files.file.read')
  async view(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.files.view(tenant, actor, id);
  }

  @Contract(FilesOps.completeUpload)
  @Post(':id/complete')
  @RequireScopedPermission('files.file.upload')
  @HttpCode(200)
  async complete(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest) {
    return this.files.complete(tenant, actor, id, meta(req));
  }

  /** FU5/FU14: verified bytes only, as an attachment, never rendered by the browser. */
  @Contract(FilesOps.downloadFile)
  @Get(':id/content')
  @RequireScopedPermission('files.file.read')
  async content(
    @CurrentTenant() tenant: TenantContext,
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const file = await this.files.download(tenant, actor, id, meta(req));
    // nosniff, CSP (incl. sandbox), no-store and CORP come from the global hook (fastify-hooks.ts),
    // which runs after this handler so no route can weaken them.
    void reply
      .header('content-type', file.type)
      .header('content-length', String(file.bytes.length))
      .header('content-disposition', contentDisposition(file.name));
    return file.bytes;
  }

  @Contract(FilesOps.deleteFile)
  @Delete(':id')
  @RequireScopedPermission('files.file.delete')
  @HttpCode(204)
  async remove(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest) {
    await this.files.remove(tenant, actor, id, meta(req));
  }
}
