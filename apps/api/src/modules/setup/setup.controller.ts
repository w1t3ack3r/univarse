import { Controller, Get } from '@nestjs/common';
import { SetupOps } from '@univarse/contracts';
import { Contract } from '../../openapi/contract.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { RequirePermission } from '../identity/access.guard.js';
import { Product } from '../products/product.guard.js';
import { SetupService } from './setup.service.js';

/** Spec 0050 Q22: the institution's setup checklist. It blocks nothing. */
@Controller('api/v1/setup')
@Product('core')
export class SetupController {
  constructor(private readonly setup: SetupService) {}

  @Contract(SetupOps.getSetup)
  @Get()
  @RequirePermission('settings.tenant.view')
  get(@CurrentTenant() tenant: TenantContext) {
    return this.setup.view(tenant);
  }
}
