import { TenantLogos } from './modules/tenant-profile/tenant-logo.service.js';
import { Module, type DynamicModule, type Provider, type Type } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { Redis } from 'ioredis';
import { APP_CONFIG, type AppConfig } from './config/config.js';
import { HealthController } from './modules/health/health.controller.js';
import { AccessGuard } from './modules/identity/access.guard.js';
import { AuthController } from './modules/identity/auth.controller.js';
import { PolicyService } from './modules/identity/policy.js';
import { AuthService } from './modules/identity/auth.service.js';
import { MfaController } from './modules/identity/mfa.controller.js';
import { MfaService } from './modules/identity/mfa.service.js';
import { OneTimeCodeService } from './modules/identity/one-time-code.service.js';
import { PasswordAttempts } from './modules/identity/password-attempts.service.js';
import { SessionService } from './modules/identity/session.service.js';
import { UsersController } from './modules/identity/users.controller.js';
import { ContactController } from './modules/identity/contact.controller.js';
import { ContactService } from './modules/identity/contact.service.js';
import { ProductDeclarationCheck } from './modules/products/product-declaration.check.js';
import { ProductGuard } from './modules/products/product.guard.js';
import { ProductService } from './modules/products/product.service.js';
import { fieldCryptoProvider, keyringProvider } from './shared/crypto/envelope.js';
import { RENEW_VAULT_TOKEN, VaultTokenRenewal } from './shared/crypto/token-renewal.js';
import { TenantSideRollupWriter } from './shared/db/security-rollup-writer.js';
import { SECURITY_ROLLUP_SOURCE } from './shared/observability/security-rollup.js';
import { KeyForgetListener } from './shared/crypto/key-forget.js';
import { BUS_SUBSCRIBE, InvalidationBus } from './shared/infra/invalidation-bus.js';
import { ProductsController } from './modules/products/products.controller.js';
import { FileStorage } from './modules/files/file-storage.js';
import { FilesController } from './modules/files/files.controller.js';
import { StorageController } from './modules/files/storage.controller.js';
import { FilesService } from './modules/files/files.service.js';
import { ExportsController } from './modules/exports/exports.controller.js';
import { ExportsService } from './modules/exports/exports.service.js';
import { IntegrationsController, MessagingController } from './modules/integrations/integrations.controller.js';
import { IntegrationsService } from './modules/integrations/integrations.service.js';
import { MessagingService } from './modules/integrations/messaging.service.js';
import { MessagingSetup } from './modules/integrations/setup-check.js';
import { BrandingController, LetterheadController } from './modules/branding/branding.controller.js';
import { BrandingService } from './modules/branding/branding.service.js';
import { LetterheadService } from './modules/branding/letterhead.service.js';
import { BrandingSetup } from './modules/branding/setup-check.js';
import { SetupChecks } from './modules/setup/setup-checks.js';
import { SetupController } from './modules/setup/setup.controller.js';
import { SetupService } from './modules/setup/setup.service.js';
import { CalendarSetup } from './modules/calendar/setup-check.js';
import { CatalogueSetup } from './modules/catalogue/setup-check.js';
import { CurriculumSetup } from './modules/curriculum/setup-check.js';
import { OrgSetup } from './modules/org/setup-check.js';
import { StaffSetup } from './modules/staff/setup-check.js';
import { SettingsCache } from './modules/settings/settings-cache.js';
import { SettingsController } from './modules/settings/settings.controller.js';
import { SETTINGS_REGISTRY, SettingsReader, settingsRegistryProvider, type SettingsRegistry } from './modules/settings/settings-reader.js';
import { SettingsService } from './modules/settings/settings.service.js';
import { TenantProfileController } from './modules/tenant-profile/tenant-profile.controller.js';
import { AppointmentsService } from './modules/staff/appointments.service.js';
import { AccreditationService } from './modules/catalogue/accreditation.service.js';
import { CatalogueController } from './modules/catalogue/catalogue.controller.js';
import { CoursesController } from './modules/catalogue/courses.controller.js';
import { CoursesImporter } from './modules/catalogue/courses.importer.js';
import { CoursesService } from './modules/catalogue/courses.service.js';
import { EquivalencesService } from './modules/catalogue/equivalences.service.js';
import { CatalogueDirectory, ProgrammeClosing, ProgrammeDirectory } from './modules/catalogue/programme-directory.js';
import { ProgrammesImporter } from './modules/catalogue/programmes.importer.js';
import { ProgrammesService } from './modules/catalogue/programmes.service.js';
import { CatalogueSettingsService } from './modules/catalogue/settings.service.js';
import { CalendarController } from './modules/calendar/calendar.controller.js';
import { CalendarService } from './modules/calendar/calendar.service.js';
import { CalendarDirectory } from './modules/calendar/calendar-directory.js';
import { ActivateSession, CheckStructure, PrepareSession, RolloverOperations } from './modules/calendar/rollover-operations.js';
import { RolloverPlanner } from './modules/calendar/rollover-planner.js';
import { RolloverController } from './modules/calendar/rollover.controller.js';
import { RolloverService } from './modules/calendar/rollover.service.js';
import { CurriculumDirectory } from './modules/curriculum/curriculum-directory.js';
import { CurriculaController } from './modules/curriculum/curricula.controller.js';
import { CurriculaService } from './modules/curriculum/curricula.service.js';
import { CurriculumImporter } from './modules/curriculum/curriculum.importer.js';
import { ReviewReader } from './modules/curriculum/review-reader.js';
import { CurriculumReviewService } from './modules/curriculum/review.service.js';
import { StageHolderDirectory } from './modules/curriculum/stage-holders.js';
import { UnitUses } from './modules/org/unit-uses.js';
import { StaffAuthority } from './modules/staff/authority.js';
import { StaffCatalogueService } from './modules/staff/catalogue.service.js';
import { StaffDirectory } from './modules/staff/directory.js';
import { GovernanceService } from './modules/staff/governance.service.js';
import { StaffGrantsService } from './modules/staff/grants.service.js';
import { StaffController } from './modules/staff/staff.controller.js';
import { StaffService } from './modules/staff/staff.service.js';
import { StaffImporter } from './modules/staff/staff.importer.js';
import { OrgController } from './modules/org/org.controller.js';
import { OrgUnitsImporter } from './modules/org/org-units.importer.js';
import { ImporterRegistry } from './modules/imports/importer.js';
import { ImportsController } from './modules/imports/imports.controller.js';
import { ImportsService } from './modules/imports/imports.service.js';
import { OrgUnitService } from './modules/org/org-units.service.js';
import { UnitTypeService } from './modules/org/unit-types.service.js';
import { NoticesController } from './modules/notices/notices.controller.js';
import { NoticeBoard } from './modules/notices/notice-board.service.js';
import { IncidentBoard } from './modules/notices/incident-board.service.js';
import { AuditWriter } from './shared/audit/audit-writer.js';
import { DbModule } from './shared/db/db.module.js';
import { ProblemFilter } from './shared/errors/problem.filter.js';
import { RateLimiter, VALKEY } from './shared/infra/rate-limiter.js';
import { Outbox } from './shared/outbox/outbox.js';
import { TenantGuard } from './shared/tenancy/tenant.guard.js';
import { TenantResolver } from './shared/tenancy/tenant-resolver.service.js';
import { shutdownHook } from './shared/observability/shutdown-hook.js';

/**
 * Every production controller. `forRoot` serves exactly these (plus test-only extras), and the OpenAPI
 * generator documents exactly these (spec 0011 OA2), so the two can't diverge.
 */
export const API_CONTROLLERS = [
  HealthController,
  TenantProfileController,
  NoticesController,
  AuthController,
  MfaController,
  UsersController,
  ContactController,
  ProductsController,
  SettingsController,
  IntegrationsController,
  MessagingController,
  BrandingController,
  LetterheadController,
  SetupController,
  FilesController,
  StorageController,
  ExportsController,
  OrgController,
  ImportsController,
  StaffController,
  CatalogueController,
  CoursesController,
  CurriculaController,
  CalendarController,
  RolloverController,
] as const;

export interface AppOverrides {
  /** Tests add setting keys to prove permission scoping (spec 0007 ST5). */
  readonly settingsRegistry?: SettingsRegistry;
  /** Tests only: the route sweep's deliberately leaky control routes (spec 0009 RS8). Never in main.ts. */
  readonly extraControllers?: readonly Type[];
  readonly extraProviders?: readonly Provider[];
  /** Runs last when the app closes: the API process flushes its traces here (spec 0012 OB11). */
  readonly onShutdown?: () => Promise<void>;
  /** Spec 0023 T2: keep the Vault token alive (renewed at start, then every 6 h). Only the real process sets it. */
  readonly renewVaultToken?: boolean;
  /** Spec 0031 Q9: count security events for the console. Only the real process sets it. */
  readonly recordSecurityEvents?: boolean;
}

@Module({})
export class AppModule {
  /** No email seam: the HTTP app has no mailer at all (spec 0002 B7). */
  static forRoot(config: AppConfig, overrides: AppOverrides = {}): DynamicModule {
    return {
      module: AppModule,
      global: true,
      imports: [DbModule, DiscoveryModule],
      controllers: [...API_CONTROLLERS, ...(overrides.extraControllers ?? [])],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        {
          provide: VALKEY,
          useFactory: () =>
            new Redis(config.VALKEY_URL, {
              maxRetriesPerRequest: 1,
              enableOfflineQueue: false,
              connectTimeout: 2_000,
            }),
        },
        TenantResolver,
        AuditWriter,
        keyringProvider,
        fieldCryptoProvider,
        { provide: RENEW_VAULT_TOKEN, useValue: overrides.renewVaultToken ?? false },
        VaultTokenRenewal,
        { provide: SECURITY_ROLLUP_SOURCE, useValue: overrides.recordSecurityEvents ? 'api' : null },
        TenantSideRollupWriter,
        // Spec 0015: the cross-instance invalidation bus (products, key forget).
        { provide: BUS_SUBSCRIBE, useValue: true },
        InvalidationBus,
        KeyForgetListener,
        Outbox,
        RateLimiter,
        SessionService,
        // Spec 0018: every permission decision.
        PolicyService,
        OneTimeCodeService,
        PasswordAttempts,
        MfaService,
        AuthService,
        TenantLogos,
        NoticeBoard,
        IncidentBoard,
        ContactService,
        ProductService,
        ProductDeclarationCheck,
        SettingsCache,
        SettingsReader,
        SettingsService,
        // Spec 0050 PR B: payment connections, and how messages are signed.
        IntegrationsService,
        MessagingService,
        // Spec 0050 PR C: the colour, logo and letterhead; and the setup checklist, whose checks the modules register.
        BrandingService,
        LetterheadService,
        SetupChecks,
        SetupService,
        OrgSetup,
        StaffSetup,
        CatalogueSetup,
        CurriculumSetup,
        CalendarSetup,
        BrandingSetup,
        MessagingSetup,
        FileStorage,
        FilesService,
        ExportsService,
        UnitUses,
        OrgUnitService,
        UnitTypeService,
        // Spec 0043: the import framework, and the importers the modules define (Q17).
        ImporterRegistry,
        OrgUnitsImporter,
        ImportsService,
        // Spec 0047: programmes, their lists and accreditation. The org module asks about a unit's uses through UnitUses,
        // and the staff module ends a closing programme's appointments through ProgrammeClosing.
        ProgrammeDirectory,
        ProgrammeClosing,
        CatalogueSettingsService,
        ProgrammesService,
        AccreditationService,
        CoursesService,
        EquivalencesService,
        CatalogueDirectory,
        CurriculaService,
        // Spec 0049: the academic calendar (Core).
        CalendarService,
        CalendarDirectory,
        // Spec 0049 PR B: the rollover; its operations register in order (Q15).
        CurriculumDirectory,
        RolloverPlanner,
        RolloverOperations,
        PrepareSession,
        CheckStructure,
        ActivateSession,
        RolloverService,
        StageHolderDirectory,
        ReviewReader,
        // Spec 0048 PR C: the curriculum importer (Academics), registered with the engine.
        CurriculumImporter,
        CurriculumReviewService,
        // Spec 0044: staff, appointments, grants, catalogues and offices, governance bodies.
        StaffDirectory,
        StaffAuthority,
        StaffService,
        AppointmentsService,
        StaffGrantsService,
        StaffCatalogueService,
        GovernanceService,
        // Spec 0044 Q23: the staff importer, registered with the import framework.
        StaffImporter,
        ProgrammesImporter,
        CoursesImporter,
        overrides.settingsRegistry
          ? { provide: SETTINGS_REGISTRY, useValue: overrides.settingsRegistry }
          : settingsRegistryProvider,
        // Guard order matters: resolve the tenant, hide inactive products (spec 0003 P3), then authenticate.
        { provide: APP_GUARD, useClass: TenantGuard },
        { provide: APP_GUARD, useClass: ProductGuard },
        { provide: APP_GUARD, useClass: AccessGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
        ...(overrides.extraProviders ?? []),
        ...(overrides.onShutdown ? [shutdownHook(overrides.onShutdown)] : []),
      ],
      exports: [APP_CONFIG],
    };
  }
}
