import { Controller, Get } from '@nestjs/common';
import { StorageOps } from '@univarse/contracts';
import { Contract } from '../../openapi/contract.js';
import { CurrentTenant } from '../../shared/tenancy/tenant.guard.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import { RequirePermission } from '../identity/access.guard.js';
import { Product } from '../products/product.guard.js';
import { FilesService } from './files.service.js';

/** Spec 0050 Q7, A12: the institution sees its storage limit and use. Only UniVarse changes the limit, in the console. */
@Controller('api/v1/storage')
@Product('core')
export class StorageController {
  constructor(private readonly files: FilesService) {}

  @Contract(StorageOps.getStorage)
  @Get()
  @RequirePermission('settings.tenant.view')
  get(@CurrentTenant() tenant: TenantContext) {
    return this.files.storageUse(tenant);
  }
}
