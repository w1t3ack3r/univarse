import { ContactBlanker } from './modules/identity/contact-blanker.js';
import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadConfig } from './config/config.js';
import { FileScanWorker } from './modules/files/file-scan.worker.js';
import { KeyMaintenance } from './shared/crypto/key-maintenance.js';
import { PlatformInvalidationRelay } from './shared/infra/platform-invalidation-relay.js';
import { OutboxWorker } from './shared/outbox/outbox-worker.js';
import { createLogger, NestPinoLogger } from './shared/observability/logger.js';
import { shutdownTracing } from './shared/observability/tracing.js';
import { exitSettled, startOrExit } from './shared/startup.js';
import { WorkerModule } from './worker.module.js';
import { OnboardingCheck } from './modules/provisioning/onboarding-check.js';
import { SuspensionSessionEnding } from './modules/suspension/session-ending.js';
import { NoticeFanOut } from './modules/notices/notice-fan-out.js';
import { OffboardingPass } from './modules/offboarding/offboarding-pass.js';
import { ProvisioningQueue } from './modules/provisioning/provisioning-queue.js';
import { ExportPass } from './modules/exports/export-pass.js';
import { ImportRunner } from './modules/imports/import-runner.js';
import { RolloverRunner } from './modules/calendar/rollover-runner.js';
import { ShardHealthPass } from './shared/db/shard-health.js';
import { ProfilePass } from './modules/profiles/profile-pass.js';

// Local dev convenience: repo-root .env. In deployed environments, env comes from the secret manager.
const rootEnv = new URL('../../../.env', import.meta.url);
if (process.env.NODE_ENV !== 'production' && existsSync(rootEnv)) process.loadEnvFile(rootEnv);
// Spec 0016 IO17: the relay role's URL lives in .env.worker, which only this entrypoint loads (never the API's).
const workerEnv = new URL('../../../.env.worker', import.meta.url);
if (process.env.NODE_ENV !== 'production' && existsSync(workerEnv)) process.loadEnvFile(workerEnv);

const { config, ctx } = await startOrExit('worker', async () => {
  const config = loadConfig(process.env, 'worker');
  // Spec 0016: the worker relays the platform invalidation events, so it doesn't start without the relay's role.
  if (!config.PLATFORM_RELAY_URL) throw new Error('PLATFORM_RELAY_URL is not set: run `pnpm db:setup`, which writes it to .env.worker');
  // Spec 0012 OB1: the same logger configuration as the API, as service `worker`.
  const log = createLogger({ service: 'worker', env: config.NODE_ENV, version: config.UNIVARSE_VERSION, level: config.LOG_LEVEL });
  const ctx = await NestFactory.createApplicationContext(WorkerModule.forRoot(config, { onShutdown: shutdownTracing, renewVaultToken: true, recordSecurityEvents: true }), {
    logger: new NestPinoLogger(log),
    abortOnError: false, // spec 0046: the error comes back here; Nest would call process.exit at once
  });
  return { config, ctx };
});
const worker = ctx.get(OutboxWorker);
worker.start(config.WORKER_POLL_MS);
// Separate loop: a long key sweep never delays email.
const keys = ctx.get(KeyMaintenance);
keys.start(config.KEY_SWEEP_INTERVAL_MS);
// Separate loop again: a slow or unavailable scanner never delays email or the key sweep.
const scans = ctx.get(FileScanWorker);
scans.start(config.FILE_SCAN_INTERVAL_MS);
// And again: platform invalidations every 250 ms, never behind email, keys or scans (spec 0016 D4).
const relay = ctx.get(PlatformInvalidationRelay);
relay.start();
// And again: an hourly pass over finished address changes (spec 0032 Q12).
const contact = ctx.get(ContactBlanker);
contact.start(config.CONTACT_BLANK_INTERVAL_MS);
// And again (spec 0034): the go-live checklist's administrator fact, and provisioning in its own queue, one at a time.
const onboarding = ctx.get(OnboardingCheck);
onboarding.start(config.ONBOARDING_CHECK_INTERVAL_MS);
// And again (spec 0037 Q7): a suspended institution's sessions, ended within seconds; its resume waits for this.
const suspension = ctx.get(SuspensionSessionEnding);
suspension.start(config.SUSPENSION_INTERVAL_MS);
// And again (spec 0037 Q10, Q11): notices fanned out to IT Admins in a queue of their own, and their delivery log.
const notices = ctx.get(NoticeFanOut);
notices.start();
// And again (spec 0038): offboarding's warnings, the archive on the last day, and the archive's session ending.
const offboarding = ctx.get(OffboardingPass);
offboarding.start(config.OFFBOARDING_INTERVAL_MS);
// Spec 0038 Q7, Q8: institutions' exports, built one at a time in their own queue, and deleted after 7 days.
const exports = ctx.get(ExportPass);
exports.start();
// Spec 0043: imports read, checked and committed one at a time, expired after 7 days, their rows kept 30 days.
const imports = ctx.get(ImportRunner);
imports.start();
// Spec 0049 Q19: the rollover's confirmed operations, each in its own transaction, under a lease.
const rollover = ctx.get(RolloverRunner);
rollover.start();
// Spec 0039 Q11: every shard checked once a minute, for the console (which has no tenant credential).
const health = ctx.get(ShardHealthPass);
health.start(config.SHARD_HEALTH_INTERVAL_MS);
// Spec 0041 Q5: institutions live without an assigned profile, at start and then every 15 minutes.
const profiles = ctx.get(ProfilePass);
profiles.start(config.PROFILE_PASS_INTERVAL_MS);
const provisioning = config.PROVISIONING_KEY_PROVIDER ? ctx.get(ProvisioningQueue) : null;
provisioning?.start();
if (!provisioning) new Logger('Worker').log({ event: 'provisioning.off' }, 'Provisioning is off: no provisioning key in .env.worker (spec 0034 Q7)');
new Logger('Worker').log({ event: 'worker.started', pollMs: config.WORKER_POLL_MS }, `UniVarse worker polling the outbox every ${String(config.WORKER_POLL_MS)} ms (${config.NODE_ENV})`);

const shutdown = async () => {
  await Promise.all([worker.stop(), keys.stop(), scans.stop(), relay.stop(), contact.stop(), onboarding.stop(), suspension.stop(), notices.stop(), offboarding.stop(), exports.stop(), imports.stop(), rollover.stop(), health.stop(), profiles.stop(), provisioning?.stop()]);
  await ctx.close();
  await exitSettled(0);
};
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
