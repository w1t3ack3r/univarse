// Spec 0051 Q21, Q24: the import monitor's two routes, `platform.tenant.read` (it already means "no personal data").
// Reading only. Each declares its permission (the platform route sweep fails one that doesn't).
import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { PlatformOps } from '@univarse/contracts';
import { parse } from '../../shared/http/validate.js';
import { RequirePlatformPermission } from '../identity/access.js';
import { PlatformImportsView } from './imports.service.js';

@Controller('api/platform/v1')
export class PlatformImportsController {
  constructor(private readonly imports: PlatformImportsView) {}

  @Get('imports')
  @RequirePlatformPermission('platform.tenant.read')
  list(@Query() query: unknown) {
    return this.imports.list(parse(PlatformOps.imports.query, query));
  }

  @Get('tenants/:id/imports')
  @RequirePlatformPermission('platform.tenant.read')
  forTenant(@Param('id', new ParseUUIDPipe()) id: string, @Query() query: unknown) {
    return this.imports.list(parse(PlatformOps.tenantImports.query, query), id);
  }
}
