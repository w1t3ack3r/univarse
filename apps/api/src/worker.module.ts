import { Logger, Module, type DynamicModule } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from './config/config.js';
import { ProductService } from './modules/products/product.service.js';
import { AuditWriter } from './shared/audit/audit-writer.js';
import { Redis } from 'ioredis';
import { fieldCryptoProvider, keyringProvider } from './shared/crypto/envelope.js';
import { RENEW_VAULT_TOKEN, VaultTokenRenewal } from './shared/crypto/token-renewal.js';
import { TenantSideRollupWriter } from './shared/db/security-rollup-writer.js';
import { SECURITY_ROLLUP_SOURCE } from './shared/observability/security-rollup.js';
import { KeyDestruction, KeyForgetListener } from './shared/crypto/key-forget.js';
import { BUS_SUBSCRIBE, InvalidationBus } from './shared/infra/invalidation-bus.js';
import { VALKEY } from './shared/infra/rate-limiter.js';
import { KeyMaintenance } from './shared/crypto/key-maintenance.js';
import { ClamdScanner } from './modules/files/clamd-scanner.js';
import { FileScanWorker } from './modules/files/file-scan.worker.js';
import { ContactBlanker } from './modules/identity/contact-blanker.js';
import { FileStorage } from './modules/files/file-storage.js';
import { createPlatformClient } from '@univarse/db';
import { DbModule } from './shared/db/db.module.js';
import { ShardHealthPass } from './shared/db/shard-health.js';
import { ProfileAssigner } from './modules/profiles/profile-assigner.js';
import { ProfilePass } from './modules/profiles/profile-pass.js';
import { MAILER, SmtpMailer, type Mailer } from './shared/infra/mailer.js';
import { PlatformInvalidationRelay } from './shared/infra/platform-invalidation-relay.js';
import { shutdownHook } from './shared/observability/shutdown-hook.js';
import { OutboxWorker } from './shared/outbox/outbox-worker.js';
import { Outbox } from './shared/outbox/outbox.js';
import { keyProviderFrom, type KeyProvider } from '@univarse/crypto';
import { provisioningKeyFrom } from './shared/crypto/provisioning-key.js';
import { OnboardingCheck } from './modules/provisioning/onboarding-check.js';
import { SuspensionSessionEnding } from './modules/suspension/session-ending.js';
import { NoticeFanOut } from './modules/notices/notice-fan-out.js';
import { OffboardingArchive } from './modules/offboarding/offboarding-archive.js';
import { OffboardingPass } from './modules/offboarding/offboarding-pass.js';
import { ExportBuilder } from './modules/exports/export-builder.js';
import { ExportMirror } from './modules/exports/export-mirror.js';
import { ExportPass } from './modules/exports/export-pass.js';
import { ImportMirror } from './modules/imports/import-mirror.js';
import { ImportRunner } from './modules/imports/import-runner.js';
import { SettingsCache } from './modules/settings/settings-cache.js';
import { SettingsReader, settingsRegistryProvider } from './modules/settings/settings-reader.js';
import { ImporterRegistry } from './modules/imports/importer.js';
import { PolicyService } from './modules/identity/policy.js';
import { CoursesImporter } from './modules/catalogue/courses.importer.js';
import { CatalogueDirectory } from './modules/catalogue/programme-directory.js';
import { CurriculumImporter } from './modules/curriculum/curriculum.importer.js';
import { CalendarDirectory } from './modules/calendar/calendar-directory.js';
import { CalendarService } from './modules/calendar/calendar.service.js';
import { ActivateSession, CheckStructure, PrepareSession, RolloverOperations } from './modules/calendar/rollover-operations.js';
import { RolloverPlanner } from './modules/calendar/rollover-planner.js';
import { RolloverRunner } from './modules/calendar/rollover-runner.js';
import { CurriculumDirectory } from './modules/curriculum/curriculum-directory.js';
import { CoursesService } from './modules/catalogue/courses.service.js';
import { ProgrammeClosing, ProgrammeDirectory } from './modules/catalogue/programme-directory.js';
import { ProgrammesImporter } from './modules/catalogue/programmes.importer.js';
import { ProgrammesService } from './modules/catalogue/programmes.service.js';
import { OrgUnitService } from './modules/org/org-units.service.js';
import { UnitUses } from './modules/org/unit-uses.js';
import { OrgUnitsImporter } from './modules/org/org-units.importer.js';
import { AppointmentsService } from './modules/staff/appointments.service.js';
import { StaffAuthority } from './modules/staff/authority.js';
import { StaffDirectory } from './modules/staff/directory.js';
import { StaffImporter } from './modules/staff/staff.importer.js';
import { StaffService } from './modules/staff/staff.service.js';
import { StageHolderDirectory } from './modules/curriculum/stage-holders.js';
import { SandboxClosing } from './modules/sandbox/sandbox-closing.js';
import { SandboxCopy } from './modules/sandbox/sandbox-copy.js';
import { SandboxPeople } from './modules/sandbox/sandbox-people.js';
import { ProvisioningQueue } from './modules/provisioning/provisioning-queue.js';
import { PROVISIONING_OPEN_KEYS, ProvisioningRunner, TENANT_KEYS } from './modules/provisioning/provisioning-runner.js';

export interface WorkerOverrides {
  /** Tests capture outbound email instead of sending via SMTP. */
  readonly mailer?: Mailer;
  /** Runs last when the context closes: the worker process flushes its traces here (spec 0012 OB11). */
  readonly onShutdown?: () => Promise<void>;
  /** Spec 0015: the `keys` CLI publishes invalidations but never subscribes. Default: subscribe. */
  readonly subscribe?: boolean;
  /** Spec 0023 T2: keep the Vault token alive (renewed at start, then every 6 h). Only the real process sets it. */
  readonly renewVaultToken?: boolean;
  /** Spec 0031 Q9: count security events for the console. Only the real process sets it. */
  readonly recordSecurityEvents?: boolean;
  /**
   * Spec 0034 Q7: tests give the provisioning key directly; null leaves provisioning off. Otherwise it comes from the
   * worker's own settings (.env.worker), and the worker runs no provisioning without them.
   */
  readonly provisioningKeys?: KeyProvider | null;
  /** Tests: the tenant KEK provider for the key step, without Vault. */
  readonly tenantKeys?: KeyProvider;
  /** Tests: no waiting between a step's retries. */
  readonly provisioningRetryDelays?: readonly number[];
}

/**
 * The worker process (src/worker.ts): outbox delivery and the key sweep (spec 0006). It is the only
 * place a Mailer exists (spec 0002 B7). The `keys` CLI reuses it as its application context.
 */
@Module({})
export class WorkerModule {
  static forRoot(config: AppConfig, overrides: WorkerOverrides = {}): DynamicModule {
    return {
      module: WorkerModule,
      global: true,
      imports: [DbModule],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        {
          provide: MAILER,
          useValue: overrides.mailer ?? new SmtpMailer(config.SMTP_URL, config.MAIL_FROM),
        },
        {
          provide: VALKEY,
          useFactory: () => {
            const r = new Redis(config.VALKEY_URL, {
              maxRetriesPerRequest: 1,
              enableOfflineQueue: false,
              connectTimeout: 2_000,
            });
            // Reconnects by itself; a publish while it's down reports "unconfirmed" (spec 0015 CI6). Debug only.
            r.on('error', (err: Error) =>
              new Logger('Valkey').debug({ event: 'valkey.connection_error', error: err.name }),
            );
            return r;
          },
        },
        // The worker has no RateLimiter to close the Valkey client, so this does, at shutdown.
        {
          provide: 'VALKEY_CLOSE',
          inject: [VALKEY],
          useFactory: (r: Redis) => ({ onModuleDestroy: () => r.disconnect() }),
        },
        // Spec 0015: the invalidation bus (products for the outbox's checks, key forget for the keyring).
        { provide: BUS_SUBSCRIBE, useValue: overrides.subscribe ?? true },
        InvalidationBus,
        AuditWriter,
        keyringProvider,
        fieldCryptoProvider,
        { provide: RENEW_VAULT_TOKEN, useValue: overrides.renewVaultToken ?? false },
        VaultTokenRenewal,
        { provide: SECURITY_ROLLUP_SOURCE, useValue: overrides.recordSecurityEvents ? 'worker' : null },
        TenantSideRollupWriter,
        KeyForgetListener,
        KeyDestruction,
        ProductService,
        OutboxWorker,
        KeyMaintenance,
        FileStorage,
        ClamdScanner,
        FileScanWorker,
        ContactBlanker,
        // Spec 0034: the go-live checklist's administrator fact, always; provisioning itself only with its key.
        OnboardingCheck,
        // Spec 0037 Q7: a suspended institution's sessions end here, the only process with its credential.
        SuspensionSessionEnding,
        // Spec 0037 Q10: notices' emails to IT Admins (through each institution's outbox) and their delivery log.
        Outbox,
        NoticeFanOut,
        // Spec 0038 Q4, Q5: offboarding's warnings, the archive and its session ending.
        OffboardingArchive,
        // Spec 0051 Q17: a closed training sandbox's sessions. It may have to make a key (one that failed before its own
        // was made), so the provider is here whether or not this worker provisions.
        { provide: TENANT_KEYS, useFactory: () => overrides.tenantKeys ?? keyProviderFrom(config) },
        SandboxClosing,
        OffboardingPass,
        // Spec 0038 Q7, Q8: the exports: mirrored, queued, built (one at a time) and expired.
        ExportMirror,
        ExportBuilder,
        ExportPass,
        // Spec 0043: imports read, checked, committed (through the org tree's own use case), expired and mirrored.
        PolicyService,
        UnitUses,
        OrgUnitService,
        ImporterRegistry,
        OrgUnitsImporter,
        // Spec 0044 Q24: the staff importer's batched commit runs here, through the staff and appointment use cases.
        ProgrammeDirectory,
        ProgrammeClosing,
        StaffDirectory,
        StaffAuthority,
        StaffService,
        AppointmentsService,
        StaffImporter,
        // Spec 0047 Q28: the programme and course importers' commits, through their own use cases.
        ProgrammesService,
        ProgrammesImporter,
        CoursesService,
        CoursesImporter,
        // Spec 0048 Q24: the curriculum importer's commit (Academics), through the catalogue's directory (ADR-041).
        CatalogueDirectory,
        CalendarDirectory,
        // Spec 0049 Q19: the rollover's operations, run by the worker (activation through the calendar's own use case).
        CalendarService,
        CurriculumDirectory,
        RolloverPlanner,
        RolloverOperations,
        PrepareSession,
        CheckStructure,
        ActivateSession,
        RolloverRunner,
        CurriculumImporter,
        // Spec 0050 Q6: how long the clean-up keeps an import's file.
        settingsRegistryProvider,
        SettingsCache,
        SettingsReader,
        ImportMirror,
        ImportRunner,
        // Spec 0039 Q11: every shard's health, once a minute, for the console's Shards page.
        ShardHealthPass,
        // Spec 0041 Q5: institution-type profiles, assigned by provisioning's template step and, for institutions
        // already live (and the seed's requests), by this pass.
        ProfileAssigner,
        ProfilePass,
        ...provisioningProviders(config, overrides),
        // Spec 0016: the platform invalidation relay, on its own role's connection. Only the worker process has
        // PLATFORM_RELAY_URL (loadConfig refuses it elsewhere), so the keys CLI never gets one.
        ...(config.PLATFORM_RELAY_URL ? [relayProvider(config.PLATFORM_RELAY_URL)] : []),
        ...(overrides.onShutdown ? [shutdownHook(overrides.onShutdown)] : []),
      ],
      exports: [APP_CONFIG],
    };
  }
}

function provisioningProviders(config: AppConfig, overrides: WorkerOverrides) {
  const inviteKeys = overrides.provisioningKeys !== undefined ? overrides.provisioningKeys : provisioningKeyFrom(config);
  if (!inviteKeys) return [];
  return [
    { provide: PROVISIONING_OPEN_KEYS, useValue: inviteKeys },
    { provide: 'PROVISIONING_RETRY_DELAYS', useValue: overrides.provisioningRetryDelays ?? [500, 2_000] },
    // Spec 0051: a training sandbox's copy and its made-up staff.
    StageHolderDirectory,
    SandboxCopy,
    SandboxPeople,
    ProvisioningRunner,
    ProvisioningQueue,
  ];
}

function relayProvider(url: string) {
  return {
    provide: PlatformInvalidationRelay,
    inject: [InvalidationBus],
    useFactory: (bus: InvalidationBus) =>
      new PlatformInvalidationRelay(createPlatformClient(url), (channel, tenantId, timeoutMs) =>
        bus.publish(channel, tenantId, timeoutMs),
      ),
  };
}
