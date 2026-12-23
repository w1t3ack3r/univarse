// Spec 0048 (P2-S5 PR A, ADR-041): curriculum versions, Academics'. A read needs the permission somewhere (published
// versions are everyone's who reads curricula, Q22); every write is decided by the use case on the programme it loads, and
// out of scope is 404. If Academics is off, every route here answers 404 and the catalogue is unaffected.
import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { CurriculumOps } from '@univarse/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Contract } from '../../openapi/contract.js';
import { etagOf, requireIfMatch } from '../../shared/http/etag.js';
import { parse } from '../../shared/http/validate.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { CurrentActor, RequirePermission, RequireScopedPermission } from '../identity/access.guard.js';
import type { Actor } from '../identity/actor.js';
import { contentDisposition } from '../files/file-types.js';
import { Product } from '../products/product.guard.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { z } from 'zod';
import { CurriculaService, type ContentsInput } from './curricula.service.js';
import { CurriculumReviewService } from './review.service.js';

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

@Controller('api/v1')
@Product('academics')
export class CurriculaController {
  constructor(
    private readonly curricula: CurriculaService,
    private readonly review: CurriculumReviewService,
  ) {}

  @Contract(CurriculumOps.listCurricula)
  @Get('curricula')
  @RequireScopedPermission('curriculum.version.view')
  list(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Query() query: unknown) {
    return this.curricula.list(tenant, actor, parse(CurriculumOps.listCurricula.query, query));
  }

  @Contract(CurriculumOps.getCurriculumFor)
  @Get('curricula/for')
  @RequireScopedPermission('curriculum.version.view')
  forCohort(@CurrentTenant() tenant: TenantContext, @Query() query: unknown) {
    return this.curricula.forCohort(tenant, parse(CurriculumOps.getCurriculumFor.query, query));
  }

  @Contract(CurriculumOps.getCurriculum)
  @Get('curricula/:id')
  @RequireScopedPermission('curriculum.version.view')
  async get(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.curricula.view(tenant, actor, id));
  }

  @Contract(CurriculumOps.getCurriculumChanges)
  @Get('curricula/:id/changes')
  @RequireScopedPermission('curriculum.version.view')
  changes(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string) {
    return this.curricula.changes(tenant, actor, id);
  }

  @Contract(CurriculumOps.createCurriculum)
  @Post('curricula')
  @RequireScopedPermission('curriculum.version.prepare')
  async create(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const { view, replayed } = await this.curricula.create(tenant, actor, parse(CurriculumOps.createCurriculum.body, body), key, meta(req));
    created(reply, replayed);
    return tagged(reply, view);
  }

  @Contract(CurriculumOps.copyCurriculum)
  @Post('curricula/:id/copy')
  @RequireScopedPermission('curriculum.version.prepare')
  async copy(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const key = idempotencyKey(req);
    const { view, replayed } = await this.curricula.copy(tenant, actor, id, parse(CurriculumOps.copyCurriculum.body, body), key, meta(req));
    created(reply, replayed);
    return tagged(reply, view);
  }

  @Contract(CurriculumOps.updateCurriculum)
  @Patch('curricula/:id')
  @RequireScopedPermission('curriculum.version.prepare')
  async update(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CurriculumOps.updateCurriculum.body, body);
    return tagged(reply, await this.curricula.update(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  @Contract(CurriculumOps.putCurriculumContents)
  @Put('curricula/:id/contents')
  @RequireScopedPermission('curriculum.version.prepare')
  async putContents(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CurriculumOps.putCurriculumContents.body, body) as ContentsInput;
    return tagged(reply, await this.curricula.putContents(tenant, actor, id, ifMatch(req), parsed, meta(req)));
  }

  // ─── The review (PR B)

  @Contract(CurriculumOps.submitCurriculum)
  @Post('curricula/:id/submit')
  @HttpCode(200)
  @RequireScopedPermission('curriculum.version.prepare')
  async submit(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.review.submit(tenant, actor, id, ifMatch(req), meta(req)));
  }

  @Contract(CurriculumOps.withdrawCurriculum)
  @Post('curricula/:id/withdraw')
  @HttpCode(200)
  @RequireScopedPermission('curriculum.version.prepare')
  async withdraw(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.review.withdraw(tenant, actor, id, ifMatch(req), meta(req)));
  }

  @Contract(CurriculumOps.approveCurriculum)
  @Post('curricula/:id/approve')
  @HttpCode(200)
  @RequireScopedPermission('curriculum.version.decide')
  async approve(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CurriculumOps.approveCurriculum.body, body);
    return tagged(reply, await this.review.decide(tenant, actor, id, ifMatch(req), 'APPROVED', parsed, meta(req)));
  }

  @Contract(CurriculumOps.returnCurriculum)
  @Post('curricula/:id/return')
  @HttpCode(200)
  @RequireScopedPermission('curriculum.version.decide')
  async giveBack(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CurriculumOps.returnCurriculum.body, body);
    return tagged(reply, await this.review.decide(tenant, actor, id, ifMatch(req), 'RETURNED', parsed, meta(req)));
  }

  @Contract(CurriculumOps.rejectCurriculum)
  @Post('curricula/:id/reject')
  @HttpCode(200)
  @RequireScopedPermission('curriculum.version.decide')
  async reject(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CurriculumOps.rejectCurriculum.body, body);
    return tagged(reply, await this.review.decide(tenant, actor, id, ifMatch(req), 'REJECTED', parsed, meta(req)));
  }

  @Contract(CurriculumOps.publishCurriculum)
  @Post('curricula/:id/publish')
  @HttpCode(200)
  @RequirePermission('curriculum.version.publish')
  async publish(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.review.publish(tenant, actor, id, ifMatch(req), meta(req)));
  }

  @Contract(CurriculumOps.recordCurriculumRegulatorDecision)
  @Post('curricula/:id/regulator-decisions')
  @RequirePermission('curriculum.regulator.record')
  async recordRegulator(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const parsed = parse(CurriculumOps.recordCurriculumRegulatorDecision.body, body);
    const view = await this.review.recordRegulator(tenant, actor, id, parsed, meta(req));
    void reply.status(201);
    return view;
  }

  /** Spec 0048 D2a (B1): a document on one of the version's decisions; the global hook adds nosniff, the sandboxed CSP and no-store. */
  @Contract(CurriculumOps.getCurriculumDocument)
  @Get('curricula/:id/documents/:fileId')
  @RequireScopedPermission('curriculum.version.view')
  async document(
    @CurrentTenant() tenant: TenantContext,
    @CurrentActor() actor: Actor,
    @Param('id') id: string,
    @Param('fileId') fileId: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const file = await this.review.document(tenant, actor, id, fileId, meta(req));
    void reply.header('content-type', file.type).header('content-length', String(file.bytes.length)).header('content-disposition', contentDisposition(file.name));
    return file.bytes;
  }

  @Contract(CurriculumOps.getCurriculumChain)
  @Get('curriculum/chain')
  @RequireScopedPermission('curriculum.version.view')
  async chain(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Res({ passthrough: true }) reply: FastifyReply) {
    return tagged(reply, await this.review.chain(tenant, actor));
  }

  @Contract(CurriculumOps.putCurriculumChain)
  @Put('curriculum/chain')
  @RequirePermission('curriculum.chain.manage')
  async saveChain(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const { stages } = parse(CurriculumOps.putCurriculumChain.body, body);
    return tagged(reply, await this.review.saveChain(tenant, actor, ifMatch(req), stages, meta(req)));
  }

  @Contract(CurriculumOps.getCurriculumDesk)
  @Get('curriculum/desk')
  @RequireScopedPermission('curriculum.version.view')
  desk(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor) {
    return this.review.desk(tenant, actor);
  }

  @Contract(CurriculumOps.deleteCurriculum)
  @Delete('curricula/:id')
  @HttpCode(204)
  @RequireScopedPermission('curriculum.version.prepare')
  async remove(@CurrentTenant() tenant: TenantContext, @CurrentActor() actor: Actor, @Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    await this.curricula.remove(tenant, actor, id, ifMatch(req), meta(req));
  }
}
