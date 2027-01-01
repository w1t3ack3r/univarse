import { Module, type DynamicModule, type Provider, type Type } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import type { KeyProvider } from '@univarse/crypto';
import { createPlatformClient } from '@univarse/db';
import { ProblemFilter } from '../shared/errors/problem.filter.js';
import { SmtpMailer, type Mailer } from '../shared/infra/mailer.js';
import { shutdownHook } from '../shared/observability/shutdown-hook.js';
import { PlatformApprovalsController, PlatformInboxController } from './approvals/approvals.controller.js';
import { PlatformApprovals } from './approvals/approvals.service.js';
import { PlatformAccessGuard } from './identity/access.js';
import { CONSOLE_KEYS, PlatformCredentials } from './identity/credentials.js';
import { PlatformAccountController, PlatformAuthController, PlatformStaffController } from './identity/identity.controller.js';
import { PlatformContact } from './identity/contact.service.js';
import { PlatformIdentity } from './identity/identity.service.js';
import { PLATFORM_MAILER, PlatformMailRelay } from './identity/mail.js';
import { PlatformSessions } from './identity/sessions.js';
import { PlatformStaff } from './identity/staff.service.js';
import { CONSOLE_DB, consoleKeyProvider, PLATFORM_CONFIG, provisioningKeyProvider, type PlatformConfig } from './platform-config.js';
import { PlatformProvisioningController } from './provisioning/provisioning.controller.js';
import { PlatformProvisioning, PROVISIONING_KEYS } from './provisioning/provisioning.service.js';
import { PlatformHealthController } from './platform-health.controller.js';
import { PlatformInboxView } from './inbox/inbox.service.js';
import { PlatformTenantsController } from './registry/tenant-registry.controller.js';
import { PlatformIncidentsController } from './incidents/incidents.controller.js';
import { PlatformImportsController } from './imports/imports.controller.js';
import { PlatformImportsView } from './imports/imports.service.js';
import { PlatformSandboxesController } from './sandboxes/sandboxes.controller.js';
import { PlatformSandboxesService } from './sandboxes/sandboxes.service.js';
import { PlatformShardsController } from './shards/shards.controller.js';
import { PlatformShardsView } from './shards/shards.service.js';
import { PlatformIncidents } from './incidents/incidents.service.js';
import { PlatformNoticesController } from './notices/notices.controller.js';
import { PlatformNotices } from './notices/notices.service.js';
import { TenantOffboarding } from './registry/offboarding.service.js';
import { TenantSuspension } from './registry/suspension.service.js';
import { TenantRegistry } from './registry/tenant-registry.service.js';
import { ConsoleTokenRenewal, RENEW_CONSOLE_TOKEN } from './token-renewal.js';
import { PlatformAccessReviews } from './observe/access-review.js';
import { ConsoleRollupWriter } from './observe/console-rollup-writer.js';
import { PlatformAuditLog } from './observe/audit-log.js';
import { ChainVerification } from './observe/chain-verification.js';
import { PlatformAccessReviewController, PlatformAuditController, PlatformSecurityController } from './observe/observe.controller.js';
import { PlatformSecurityView } from './observe/security-view.js';
import { SECURITY_ROLLUP_SOURCE } from '../shared/observability/security-rollup.js';

/**
 * Every production controller of the platform API (spec 0027 P1), each under `/api/platform/v1` but health. None of
 * these is ever in the tenant API's `API_CONTROLLERS`, and the reverse (a test). S2 adds sign-in, the account and staff.
 */
export const PLATFORM_CONTROLLERS = [
  PlatformHealthController,
  PlatformAuthController,
  PlatformAccountController,
  PlatformStaffController,
  PlatformTenantsController,
  PlatformProvisioningController,
  PlatformAuditController,
  PlatformSecurityController,
  PlatformAccessReviewController,
  PlatformApprovalsController,
  PlatformNoticesController,
  PlatformIncidentsController,
  PlatformShardsController,
  PlatformImportsController,
  PlatformSandboxesController,
  PlatformInboxController,
] as const;

export interface PlatformOverrides {
  /** Tests only: controllers that exercise the walls (a route under /api/platform/v1). Never in platform.ts. */
  readonly extraControllers?: readonly Type[];
  readonly extraProviders?: readonly Provider[];
  /** Tests only: a mailer that records instead of sending, and a key provider without Vault. */
  readonly mailer?: Mailer;
  readonly keys?: KeyProvider;
  /** Tests only: the provisioning key (spec 0034 Q7); null turns provisioning off. */
  readonly provisioningKeys?: KeyProvider | null;
  readonly onShutdown?: () => Promise<void>;
  /** Spec 0028 Q3: keep the console's Vault token alive (renewed at start, then every 6 h). Only platform.ts sets it. */
  readonly renewVaultToken?: boolean;
  /** Spec 0031 Q9: count security events for the console. Only platform.ts sets it. */
  readonly recordSecurityEvents?: boolean;
}

@Module({})
export class PlatformModule {
  static forRoot(config: PlatformConfig, overrides: PlatformOverrides = {}): DynamicModule {
    return {
      module: PlatformModule,
      global: true,
      controllers: [...PLATFORM_CONTROLLERS, ...(overrides.extraControllers ?? [])],
      providers: [
        { provide: PLATFORM_CONFIG, useValue: config },
        { provide: CONSOLE_DB, useFactory: () => createPlatformClient(config.CONSOLE_DATABASE_URL) },
        { provide: CONSOLE_KEYS, useFactory: () => overrides.keys ?? consoleKeyProvider(config) },
        { provide: PROVISIONING_KEYS, useFactory: () => (overrides.provisioningKeys !== undefined ? overrides.provisioningKeys : provisioningKeyProvider(config)) },
        { provide: PLATFORM_MAILER, useFactory: () => overrides.mailer ?? new SmtpMailer(config.SMTP_URL, config.MAIL_FROM) },
        { provide: APP_FILTER, useClass: ProblemFilter },
        // Spec 0028 Q12: deny by default; every route's declaration is read here.
        { provide: APP_GUARD, useClass: PlatformAccessGuard },
        PlatformSessions,
        PlatformCredentials,
        PlatformIdentity,
        TenantRegistry,
        TenantSuspension,
        TenantOffboarding,
        PlatformNotices,
        PlatformIncidents,
        PlatformProvisioning,
        PlatformContact,
        PlatformStaff,
        PlatformMailRelay,
        { provide: RENEW_CONSOLE_TOKEN, useValue: overrides.renewVaultToken ?? false },
        ConsoleTokenRenewal,
        { provide: SECURITY_ROLLUP_SOURCE, useValue: overrides.recordSecurityEvents ? 'platform-api' : null },
        ConsoleRollupWriter,
        PlatformAuditLog,
        ChainVerification,
        PlatformSecurityView,
        PlatformAccessReviews,
        PlatformApprovals,
        PlatformInboxView,
        PlatformShardsView,
        PlatformImportsView,
        PlatformSandboxesService,
        ...(overrides.extraProviders ?? []),
        ...(overrides.onShutdown ? [shutdownHook(overrides.onShutdown)] : []),
      ],
    };
  }
}
