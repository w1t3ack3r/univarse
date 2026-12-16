// Spec 0043 (P2-S2): the import routes. An import's permission is its importer's (Q13: no new permission), so each
// route is for a signed-in person and the use case decides by the importer: not usable, or not the person's to see,
// is 404 (Q-A5). The commit needs a fresh step-up (Q10), and MFA as every privileged write does.
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ImportOps } from '@univarse/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Contract } from '../../openapi/contract.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { etagOf, requireIfMatch } from '../../shared/http/etag.js';
import { parse } from '../../shared/http/validate.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { contentDisposition, XLSX_MIME } from '../files/file-types.js';
import { Authenticated, CurrentActor, RequireStepUp } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { Product } from '../products/product.guard.js';
import { ImportsService } from './imports.service.js';

const meta = (req: FastifyRequest) => ({ ip: req.ip, userAgent: req.headers['user-agent'], requestId: req.id });
const IdempotencyKey = z.uuid();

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
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Contract(ImportOps.listImporters)
  @Get('importers')
  @Authenticated()
  importers(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.imports.importers(tenant, actor);
  }

  @Contract(ImportOps.getImporterTemplate)
  @Get('importers/:key/template')
  @Authenticated()
  async template(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('key') key: string, @Query() query: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const { format = 'xlsx' } = parse(ImportOps.getImporterTemplate.query, query);
    const body = await this.imports.template(tenant, actor, key, format);
    const type = format === 'csv' ? 'text/csv; charset=utf-8' : XLSX_MIME;
    const name = `univarse-${key.replace(/\./g, '-')}-template.${format}`;
    void reply.header('content-type', type).header('content-length', String(body.length)).header('content-disposition', contentDisposition(name));
    return body;
  }

  @Contract(ImportOps.createImport)
  @Post('imports')
  @Authenticated()
  @HttpCode(202)
  async create(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return withEtag(reply, await this.imports.create(tenant, actor, parse(ImportOps.createImport.body, body), meta(req)));
  }

  @Contract(ImportOps.listImports)
  @Get('imports')
  @Authenticated()
  list(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.imports.list(tenant, actor, parse(ImportOps.listImports.query, query));
  }

  @Contract(ImportOps.getImport)
  @Get('imports/:id')
  @Authenticated()
  async get(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    return withEtag(reply, await this.imports.view(tenant, actor, id));
  }

  @Contract(ImportOps.getImportSheet)
  @Get('imports/:id/sheets/:sheet')
  @Authenticated()
  sheet(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Param('sheet') sheet: string) {
    return this.imports.sheet(tenant, actor, id, sheet);
  }

  @Contract(ImportOps.mapImport)
  @Put('imports/:id/mapping')
  @Authenticated()
  @HttpCode(202)
  async map(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const expected = requireIfMatch(req.headers['if-match']);
    return withEtag(reply, await this.imports.map(tenant, actor, id, expected, parse(ImportOps.mapImport.body, body), meta(req)));
  }

  @Contract(ImportOps.listImportRows)
  @Get('imports/:id/rows')
  @Authenticated()
  rows(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Query() query: unknown) {
    return this.imports.rows(tenant, actor, id, parse(ImportOps.listImportRows.query, query));
  }

  /** Spec 0044 Q23: each distinct value of the mapped catalogue fields, for the bridge's value maps. */
  @Contract(ImportOps.listImportValues)
  @Get('imports/:id/values')
  @Authenticated()
  values(
    @CurrentTenant() tenant: TenantContext,
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
  ) {
    return this.imports.values(tenant, actor, id);
  }

  /** Spec 0044 Q23: the proposed name splits, confirmed. */
  @Contract(ImportOps.confirmImportNames)
  @Post('imports/:id/names')
  @Authenticated()
  @HttpCode(200)
  async confirmNames(
    @CurrentTenant() tenant: TenantContext,
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const expected = requireIfMatch(req.headers['if-match']);
    return withEtag(
      reply,
      await this.imports.confirmNames(
        tenant,
        actor,
        id,
        expected,
        parse(ImportOps.confirmImportNames.body, body),
        meta(req),
      ),
    );
  }

  /** Q15: the rows in error as a CSV; no-store, nosniff and the sandboxing CSP come from the global hook. */
  @Contract(ImportOps.getImportReport)
  @Get('imports/:id/report')
  @Authenticated()
  async report(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const file = await this.imports.report(tenant, actor, id, meta(req));
    void reply.header('content-type', 'text/csv; charset=utf-8').header('content-length', String(file.body.length)).header('content-disposition', contentDisposition(file.name));
    return file.body;
  }

  @Contract(ImportOps.commitImport)
  @Post('imports/:id/commit')
  @Authenticated()
  @RequireStepUp()
  @HttpCode(202)
  async commit(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const expected = requireIfMatch(req.headers['if-match']);
    const { view, replayed } = await this.imports.commit(tenant, actor, id, expected, parse(ImportOps.commitImport.body, body), key, meta(req));
    if (replayed) void reply.header('idempotent-replayed', 'true');
    return withEtag(reply, view);
  }

  @Contract(ImportOps.cancelImport)
  @Post('imports/:id/cancel')
  @Authenticated()
  @HttpCode(200)
  async cancel(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return withEtag(reply, await this.imports.cancel(tenant, actor, id, meta(req)));
  }

  @Contract(ImportOps.listImportMappings)
  @Get('import-mappings')
  @Authenticated()
  mappings(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.imports.mappings(tenant, actor);
  }

  @Contract(ImportOps.deleteImportMapping)
  @Delete('import-mappings/:id')
  @Authenticated()
  @HttpCode(204)
  async forget(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    await this.imports.forgetMapping(tenant, actor, id, meta(req));
  }
}
