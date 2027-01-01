/**
 * Spec 0051 acceptance 5 to 8, from the console: who may make a training sandbox, what happens when its building is cut
 * short, how it follows its institution, and how it's closed, replaced and purged. Through the platform API as the
 * console role, and the worker's own passes.
 */
import { createHash, randomUUID } from 'node:crypto';
import { S3Client } from '@aws-sdk/client-s3';
import { sealInvite } from '@univarse/crypto';
import { withTenantTx } from '@univarse/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { begin, check, finish, keysDone, migratorShards, objects, platformRows, PurgeRefused, rows } from '../../cli/purge.js';
import { OffboardingArchive } from '../../modules/offboarding/offboarding-archive.js';
import { OnboardingCheck } from '../../modules/provisioning/onboarding-check.js';
import { SandboxClosing } from '../../modules/sandbox/sandbox-closing.js';
import { SuspensionSessionEnding } from '../../modules/suspension/session-ending.js';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { institution, type Inst } from '../../testing/catalogue-harness.js';
import { adminOf, askForSandbox, consoleCall, consoleDb, consoleMember, consoleSession, digestOf, dump, fullInstitution, INVITE_KEY, makeSandbox, migrator, runner, shard, startSandboxTests, stepProblem, stopSandboxTests, worker, type Sandbox } from '../../testing/sandbox-harness.js';

const statusOf = async (id: string) => (await migrator.tenant.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const actionsOf = async (tenantId: string) => (await migrator.platformAuditEvent.findMany({ where: { tenantId }, orderBy: { seq: 'asc' }, select: { action: true } })).map((a) => a.action);
const refusedWith = async (p: Promise<unknown>) => p.then(() => 'allowed', (e: unknown) => (e instanceof PurgeRefused ? e.why : String(e)));
const raises = async (p: Promise<unknown>) => p.then(() => 'allowed', (e: unknown) => String((e as { meta?: { message?: string } }).meta?.message ?? e));
const view = async (i: Pick<Inst, 'id'>) => (await consoleCall('GET', `/tenants/${i.id}/sandbox`)).body;
const close = (i: Pick<Inst, 'id'>, sandboxId: string, as: 'OWNER' | 'SUPPORT' | 'READ_ONLY' = 'OWNER') => consoleCall('POST', `/tenants/${i.id}/sandbox/close`, { as, body: { sandboxId } });
const suspend = (id: string) => consoleCall('POST', `/tenants/${id}/suspend`, { body: { reason: 'SECURITY_INCIDENT', note: 'Checking a report' } });
const resume = (id: string) => consoleCall('POST', `/tenants/${id}/resume`);

/** An institution whose sandbox most tests only need to exist. */
let full: Inst;
let plain: Inst;

beforeAll(async () => {
  await startSandboxTests('sbx-life-');
  [full, plain] = [await fullInstitution('polytechnic'), await institution('university')];
}, 180_000);
afterAll(stopSandboxTests, 180_000);

describe('[Q4, Q5] making one', () => {
  it('takes the provision permission, a fresh step-up and a key; to anyone else the route is absent', async () => {
    const body = adminOf();
    const key = randomUUID();
    for (const as of ['SUPPORT', 'FINANCE', 'READ_ONLY'] as const) expect((await consoleCall('POST', `/tenants/${plain.id}/sandbox`, { as, body, key })).status).toBe(404);
    const stale = await consoleCall('POST', `/tenants/${plain.id}/sandbox`, { cookie: await consoleSession('OWNER', false), body, key });
    expect([stale.status, stale.body.code]).toEqual([428, 'auth.step_up_required']);
    expect((await consoleCall('POST', `/tenants/${plain.id}/sandbox`, { body })).status).toBe(400);
    expect((await consoleCall('POST', `/tenants/${randomUUID()}/sandbox`, { body, key })).status).toBe(404);
    // T53: whose configuration is copied is the path's institution: a body can't name another.
    expect((await consoleCall('POST', `/tenants/${plain.id}/sandbox`, { body: { ...body, sandboxOf: full.id }, key })).status).toBe(400);
    expect(await migrator.tenant.count({ where: { sandboxOf: plain.id } })).toBe(0);
  });

  it('keeps the made-up staff’s numbers from its administrator', async () => {
    const r = await consoleCall('POST', `/tenants/${plain.id}/sandbox`, { body: { admin: { ...adminOf().admin, username: 'trn0001' } }, key: randomUUID() });
    expect([r.status, r.body.code]).toEqual([422, 'tenant.sandbox_username']);
  });

  it('makes one, in a pool, at its own address; the same key answers the same; another is refused while it’s open', async () => {
    const body = adminOf();
    const key = randomUUID();
    const first = await consoleCall('POST', `/tenants/${plain.id}/sandbox`, { body, key });
    expect(first.status).toBe(202);
    const again = await consoleCall('POST', `/tenants/${plain.id}/sandbox`, { body, key });
    expect([again.status, again.body, again.headers['idempotent-replayed']]).toEqual([202, first.body, 'true']);
    const elsewhere = await consoleCall('POST', `/tenants/${full.id}/sandbox`, { body, key });
    expect([elsewhere.status, elsewhere.body.code]).toEqual([409, 'request.key_reused']);
    // Nor does it answer for an institution.
    const institutionBody = { slug: `sbx-life-${randomUUID().slice(0, 8)}`, legalName: 'Another Place', shortName: 'AP', type: 'UNIVERSITY', ownership: 'STATE', template: 'university', state: null, level: 'POOLED', products: [], ...body };
    const asInstitution = await consoleCall('POST', '/tenants', { body: institutionBody, key });
    expect([asInstitution.status, asInstitution.body.code]).toEqual([409, 'request.key_reused']);
    const second = await consoleCall('POST', `/tenants/${plain.id}/sandbox`, { body, key: randomUUID() });
    expect([second.status, second.body.code]).toEqual([409, 'tenant.sandbox_open']);
    const t = await migrator.tenant.findUniqueOrThrow({ where: { id: first.body.tenantId as string }, include: { shard: true, institution: true, provisioningJob: true } });
    expect([t.kind, t.sandboxOf, t.slug, t.type, t.ownership, t.shard.kind]).toEqual(['SANDBOX', plain.id, `${t.institution?.slug ?? ''}-training`, t.institution?.type, t.institution?.ownership, 'POOL']);
    // The administrator's details are sealed; the console keeps a masked address.
    expect(JSON.stringify(t.provisioningJob)).not.toContain(body.admin.email);
    expect(await actionsOf(t.id)).toEqual(['platform.tenant.sandbox_requested']);
    expect((await close(plain, t.id)).status).toBe(204);
  });

  it('two requests at once make one', async () => {
    const i = await institution('college-of-education');
    const results = await Promise.all([1, 2, 3].map(() => consoleCall('POST', `/tenants/${i.id}/sandbox`, { body: adminOf(), key: randomUUID() })));
    expect(results.map((r) => r.status).sort()).toEqual([202, 409, 409]);
    expect(await migrator.tenant.count({ where: { sandboxOf: i.id } })).toBe(1);
  });

  it('one request sent twice at once makes one, and each gets its answer', async () => {
    const i = await institution('university');
    const [key, body] = [randomUUID(), adminOf()];
    const results = await Promise.all([1, 2, 3].map(() => consoleCall('POST', `/tenants/${i.id}/sandbox`, { body, key })));
    expect(results.map((r) => r.status)).toEqual([202, 202, 202]);
    expect(new Set(results.map((r) => JSON.stringify(r.body))).size).toBe(1);
    expect(results.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(2);
    expect(await migrator.tenant.count({ where: { sandboxOf: i.id } })).toBe(1);
  });

  it('only for an institution, onboarding or live; a sandbox has none of its own', async () => {
    const i = await institution('university');
    await migrator.tenant.update({ where: { id: i.id }, data: { status: 'OFFBOARDING' } });
    const leaving = await consoleCall('POST', `/tenants/${i.id}/sandbox`, { body: adminOf(), key: randomUUID() });
    expect([leaving.status, leaving.body.code]).toEqual([409, 'tenant.sandbox_not_allowed']);
    await migrator.tenant.update({ where: { id: i.id }, data: { status: 'ONBOARDING' } });
    const s = await askForSandbox(i);
    const nested = await consoleCall('POST', `/tenants/${s.id}/sandbox`, { body: adminOf(), key: randomUUID() });
    expect([nested.status, nested.body.code]).toEqual([409, 'tenant.sandbox']);
  });
});

describe('[acceptance 5] cut short, and run again', () => {
  let made: Sandbox;

  it.each([
    ['copy', 'sandbox.copied'],
    ['people', 'sandbox.people_made'],
    ['records', 'sandbox.records_made'],
  ])('a failure at the end of “%s” leaves the institution untouched; resumed, it finishes with nothing twice', async (step, action) => {
    const open = (await view(full)).current;
    if (open) await close(full, open.id as string);
    const before = digestOf(await dump(full.id));
    made = await askForSandbox(full);
    const audit = worker.get(AuditWriter);
    const write = audit.write.bind(audit);
    const spy = vi.spyOn(audit, 'write').mockImplementation(async (tx, tenantId, e) => {
      if (e.action === action) throw new Error('stopped here');
      return write(tx, tenantId, e);
    });
    try {
      expect(await runner.run(made.jobId)).toBe('failed');
    } finally {
      spy.mockRestore();
    }
    expect(await stepProblem(made.jobId)).toEqual({ status: 'FAILED', errorStep: step, errorCode: 'unexpected' });
    expect(digestOf(await dump(full.id))).toBe(before);
    expect((await view(full)).current.provisioning).toMatchObject({ status: 'FAILED', error: { step, code: 'unexpected' } });

    expect((await consoleCall('POST', `/tenants/${made.id}/provisioning/resume`)).status).toBe(204);
    expect(await runner.run(made.jobId)).toBe('done');
    const d = await dump(made.id);
    expect([d.get('course')?.length, d.get('curriculum_version')?.length, d.get('course_equivalence')?.length, d.get('academic_session')?.length]).toEqual([5, 1, 2, 2]);
    expect(new Set(d.get('staff_profile')?.map((s) => s.staff_number)).size).toBe(d.get('staff_profile')?.length);
    expect(digestOf(await dump(full.id))).toBe(before);
  });

  it('every step run again, as after a kill at any point, changes nothing at all', async () => {
    const before = await dump(made.id);
    await migrator.provisioningStep.updateMany({ where: { jobId: made.jobId }, data: { status: 'RUNNING', finishedAt: null } });
    await migrator.tenant.update({ where: { id: made.id }, data: { status: 'PROVISIONING' } });
    const admin = before.get('user_account')?.find((u) => u.username === 'ITADMIN');
    const sealed = await sealInvite(INVITE_KEY, made.id, { displayName: 'Ngozi Adeyemi', email: String(admin?.email), username: 'ITADMIN' });
    await migrator.provisioningJob.update({ where: { id: made.jobId }, data: { status: 'RUNNING', finishedAt: null, inviteEnc: sealed } });
    expect(await runner.run(made.jobId)).toBe('done');
    const after = await dump(made.id);
    // The `seed` step writes the system's roles again, and notes each run in the audit trail, as for an institution.
    const still = (rows: Record<string, unknown>[] | undefined) => (rows ?? []).map((x) => ({ ...x, ...(x.is_system === true ? { updated_at: null } : {}) }));
    for (const [table, rows] of after) if (table !== 'audit_event' && table !== 'sequence') expect([table, digestOf(new Map([[table, still(rows)]]))]).toEqual([table, digestOf(new Map([[table, still(before.get(table))]]))]);
    const notes = (d: typeof after) => (d.get('audit_event') ?? []).filter((e) => e.action !== 'provisioning.seeded').length;
    expect(notes(after)).toBe(notes(before));
  });

  it('shows its steps and what was copied, and how many have signed in, never who', async () => {
    const v = await view(full);
    expect(v.mayCreate).toBe(false);
    expect((v.current.provisioning.steps as { step: string }[]).map((s) => s.step)).toEqual(['place', 'key', 'seed', 'copy', 'people', 'records', 'host', 'products', 'invite', 'done']);
    expect(v.current).toMatchObject({ id: made.id, status: 'ACTIVE', hostname: `${made.slug}.univarse.localhost`, peopleSignedIn: 0, adminSignedInAt: null });
    expect(v.current.copied).toMatchObject({ course: 5, programme: 3 });

    const signIn = (where: object) => withTenantTx(shard, made.id, (tx) => tx.userAccount.updateMany({ where, data: { lastLoginAt: new Date() } }));
    // A made-up person's account is never one of them, whatever it says.
    await signIn({ username: 'TRN0001' });
    await worker.get(OnboardingCheck).pass();
    expect((await view(full)).current).toMatchObject({ peopleSignedIn: 0, adminSignedInAt: null, otherSignedInAt: null });
    await signIn({ username: 'ITADMIN' });
    await worker.get(OnboardingCheck).pass();
    const seen = (await view(full)).current;
    expect([seen.peopleSignedIn, seen.adminSignedInAt !== null, seen.otherSignedInAt]).toEqual([1, true, null]);
    await worker.get(OnboardingCheck).pass();
    expect((await view(full)).current.adminSignedInAt).toBe(seen.adminSignedInAt);
    await withTenantTx(shard, made.id, (tx) => tx.userAccount.create({ data: { tenantId: made.id, username: 'REAL1', displayName: 'Real Person', email: 'real@inst.test', lastLoginAt: new Date() } }));
    await worker.get(OnboardingCheck).pass();
    const both = (await view(full)).current;
    expect([both.peopleSignedIn, both.otherSignedInAt !== null]).toEqual([2, true]);
    expect(JSON.stringify(both)).not.toMatch(/Real Person|REAL1|real@inst/);
  });
});

describe('[acceptance 6] which is which, held by the database', () => {
  let s: Sandbox;
  beforeAll(async () => {
    s = await askForSandbox(plain);
  });

  it('nobody changes what a tenant is, or whose sandbox: not the console, not the worker, not the migrator', async () => {
    for (const client of [consoleDb, migrator]) {
      expect(await raises(client.$executeRaw`UPDATE tenant SET kind = 'SANDBOX', sandbox_of = ${full.id}::uuid WHERE id = ${plain.id}::uuid`)).toMatch(/permission denied|tenant_kind_fixed/);
      expect(await raises(client.$executeRaw`UPDATE tenant SET kind = 'INSTITUTION', sandbox_of = NULL WHERE id = ${s.id}::uuid`)).toMatch(/permission denied|tenant_kind_fixed/);
      expect(await raises(client.$executeRaw`UPDATE tenant SET sandbox_of = ${full.id}::uuid WHERE id = ${s.id}::uuid`)).toMatch(/permission denied|tenant_kind_fixed/);
    }
    expect(await raises(migrator.$executeRaw`UPDATE tenant SET sandbox_of = ${full.id}::uuid WHERE id = ${s.id}::uuid`)).toMatch(/tenant_kind_fixed/);
  });

  it('a sandbox’s address is no institution’s, and an institution’s is no sandbox’s', async () => {
    const shardId = (await migrator.tenant.findUniqueOrThrow({ where: { id: plain.id }, select: { shardId: true } })).shardId;
    const add = (slug: string, kind: string, of: string | null) =>
      raises(migrator.$executeRaw`INSERT INTO tenant (id, slug, legal_name, short_name, type, ownership, shard_id, kind, sandbox_of, updated_at) VALUES (${randomUUID()}::uuid, ${slug}, 'X', 'X', 'UNIVERSITY', 'STATE', ${shardId}::uuid, ${kind}::"TenantKind", ${of}::uuid, now())`);
    expect(await add('sbx-life-look-training', 'INSTITUTION', null)).toMatch(/tenant_slug_training/);
    expect(await add('sbx-life-look', 'SANDBOX', full.id)).toMatch(/tenant_sandbox_invalid/);
    // A sandbox of a sandbox, and one of nobody.
    expect(await add('sbx-life-nested-training', 'SANDBOX', s.id)).toMatch(/tenant_sandbox_invalid/);
    expect(await add('sbx-life-nobody-training', 'SANDBOX', null)).toMatch(/tenant_sandbox/);
    // One open sandbox each, whatever the code checks.
    const { slug } = await migrator.tenant.findUniqueOrThrow({ where: { id: plain.id }, select: { slug: true } });
    expect(await add(`${slug}-training9`, 'SANDBOX', plain.id)).toMatch(/tenant_open_sandbox_key|already exists/);
    const body = { slug: 'sbx-life-x-training', legalName: 'Looks Like One', shortName: 'LLO', type: 'UNIVERSITY', ownership: 'STATE', template: 'university', state: null, products: [], ...adminOf() };
    expect((await consoleCall('POST', '/tenants', { body, key: randomUUID() })).status).toBe(422);
  });

  it('the one-person purge is for a sandbox only, whoever writes the row', async () => {
    await migrator.tenant.update({ where: { id: plain.id }, data: { status: 'ARCHIVED' } });
    try {
      const row = (tenantId: string, sandbox: boolean, solo = true) =>
        raises(migrator.$transaction(async (tx) => {
          await tx.$executeRaw`INSERT INTO platform_tenant_purge (tenant_id, solo, sandbox, reason, started_at, updated_at) VALUES (${tenantId}::uuid, ${solo}, ${sandbox}, 'A reason long enough', now(), now())`;
          throw new Error('written');
        }));
      expect(await row(plain.id, true)).toMatch(/purge_not_a_sandbox/);
      // While a sandbox of it remains, an institution isn't purged by anyone, with or without it.
      expect(await row(plain.id, false)).toMatch(/purge_sandbox_remains/);
      expect(await row(s.id, true)).toMatch(/written/);
      expect(await refusedWith(check(migrator, (await migrator.tenant.findUniqueOrThrow({ where: { id: plain.id } })).slug, { solo: true, reason: 'A reason long enough' }))).toBe('sandbox_remains');
    } finally {
      await migrator.tenant.update({ where: { id: plain.id }, data: { status: 'ACTIVE' } });
    }
  });
});

describe('[acceptance 7] it follows its institution', () => {
  let i: Inst;
  let s: Sandbox;
  const sessionFor = (tenantId: string) =>
    withTenantTx(shard, tenantId, async (tx) => {
      const u = await tx.userAccount.findFirstOrThrow({ select: { id: true } });
      const later = new Date(Date.now() + 3_600_000);
      return tx.session.create({ data: { tenantId, userId: u.id, tokenHash: new Uint8Array(Buffer.from(randomUUID().replaceAll('-', '').repeat(2).slice(0, 64), 'hex')), idleExpiresAt: later, absoluteExpiresAt: later }, select: { id: true } });
    });
  const live = (tenantId: string) => withTenantTx(shard, tenantId, (tx) => tx.session.count({ where: { revokedAt: null } }));

  beforeAll(async () => {
    i = await institution('university');
    s = await makeSandbox(i);
  }, 60_000);

  it('suspended with it and resumed with it, its sessions ended; never on its own', async () => {
    await sessionFor(s.id);
    const alone = await suspend(s.id);
    expect([alone.status, alone.body.code]).toEqual([409, 'tenant.sandbox']);
    expect((await suspend(i.id)).status).toBe(204);
    expect([await statusOf(i.id), await statusOf(s.id)]).toEqual(['SUSPENDED', 'SUSPENDED']);
    const row = await migrator.platformTenantSuspension.findFirstOrThrow({ where: { tenantId: s.id, resumedAt: null } });
    expect([row.reason, row.previousStatus]).toEqual(['SECURITY_INCIDENT', 'ACTIVE']);
    const asked = await consoleCall('POST', `/tenants/${i.id}/sandbox`, { body: adminOf(), key: randomUUID() });
    expect(asked.status).toBe(409);
    // Not by itself while its institution is suspended.
    const early = await resume(s.id);
    expect([early.status, early.body.code]).toEqual([409, 'tenant.sandbox']);
    await worker.get(SuspensionSessionEnding).pass();
    expect(await live(s.id)).toBe(0);
    expect((await resume(i.id)).status).toBe(204);
    expect([await statusOf(i.id), await statusOf(s.id)]).toEqual(['ACTIVE', 'ACTIVE']);
    expect((await actionsOf(s.id)).filter((a) => a.endsWith('suspended') || a.endsWith('resumed'))).toEqual(['platform.tenant.suspended', 'platform.tenant.resumed']);
  });

  it('a sandbox whose sessions are still ending doesn’t hold its institution up; it’s resumed after', async () => {
    expect((await suspend(i.id)).status).toBe(204);
    // The institution's were ended; the sandbox's not yet.
    await migrator.platformTenantSuspension.updateMany({ where: { tenantId: i.id, resumedAt: null }, data: { sessionsEndedAt: new Date(), sessionsEnded: 0 } });
    expect((await resume(i.id)).status).toBe(204);
    expect([await statusOf(i.id), await statusOf(s.id)]).toEqual(['ACTIVE', 'SUSPENDED']);
    await worker.get(SuspensionSessionEnding).pass();
    expect((await resume(s.id)).status).toBe(204);
    expect(await statusOf(s.id)).toBe('ACTIVE');
  });

  it('nothing is built for an institution that closed meanwhile', async () => {
    const other = await institution('university');
    const asked = await askForSandbox(other);
    await migrator.tenant.update({ where: { id: other.id }, data: { status: 'SUSPENDED' } });
    expect(await runner.run(asked.jobId)).toBe('failed');
    expect(await stepProblem(asked.jobId)).toEqual({ status: 'FAILED', errorStep: 'place', errorCode: 'institution_closed' });
  });

  it('nor is one opened as its institution closes: the last step waits for that, and then sees it', async () => {
    const other = await institution('university');
    const asked = await askForSandbox(other);
    const lastStep = () => migrator.provisioningStep.findFirst({ where: { jobId: asked.jobId, step: 'done' }, select: { status: true } });
    let run: Promise<unknown> | undefined;
    await migrator.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM tenant WHERE id = ${other.id}::uuid FOR UPDATE`;
        run = runner.run(asked.jobId);
        // It has read the institution as live by the time it waits for the row held here.
        await vi.waitFor(async () => expect((await lastStep())?.status).toBe('RUNNING'), { timeout: 20_000, interval: 50 });
        await vi.waitFor(async () => expect(await tx.$queryRaw`SELECT 1 FROM pg_locks WHERE NOT granted AND locktype = 'transactionid' AND transactionid = pg_current_xact_id()::xid`).toHaveLength(1), { timeout: 10_000, interval: 50 });
        await tx.tenant.update({ where: { id: other.id }, data: { status: 'SUSPENDED' } });
      },
      { timeout: 40_000 },
    );
    expect(await run).toBe('failed');
    expect(await stepProblem(asked.jobId)).toEqual({ status: 'FAILED', errorStep: 'done', errorCode: 'institution_closed' });
    expect(await statusOf(asked.id)).toBe('PROVISIONING');
  }, 60_000);

  it('takes none of an institution’s own actions, and isn’t in the list, the notices or the incidents', async () => {
    const refused = [
      await consoleCall('POST', `/tenants/${s.id}/offboarding`, { body: { reason: 'CONTRACT_ENDED' } }),
      await consoleCall('GET', `/tenants/${s.id}/go-live`),
      await consoleCall('POST', `/tenants/${s.id}/go-live`),
    ];
    for (const r of refused) expect([r.status, r.body.code]).toEqual([409, 'tenant.sandbox']);
    const slug = (await migrator.tenant.findUniqueOrThrow({ where: { id: i.id }, select: { slug: true } })).slug;
    const list = (await consoleCall('GET', `/tenants?q=${slug}`)).body.data as { id: string }[];
    expect(list.map((t) => t.id)).toEqual([i.id]);

    const at = new Date().toISOString();
    const incident = await consoleCall('POST', '/incidents', { body: { title: 'A test incident', severity: 'SEV4', scope: 'TENANTS', tenantIds: [i.id, s.id], personalData: 'NO', startedAt: at, awareAt: at, publicText: 'Words enough to be shown.' } });
    expect(incident.status, JSON.stringify(incident.body)).toBeLessThan(300);
    expect((await migrator.platformIncidentTenant.findMany({ where: { incidentId: String(incident.body.id) } })).map((x) => x.tenantId)).toEqual([i.id]);

    const reach = async (kind: 'ANNOUNCEMENT' | 'MAINTENANCE') => {
      const starts = new Date(Date.now() + 3_600_000);
      const times = kind === 'MAINTENANCE' ? { startsAt: starts.toISOString(), endsAt: new Date(starts.getTime() + 3_600_000).toISOString() } : {};
      const draft = await consoleCall('POST', '/notices', { body: { kind, title: 'A test notice', body: 'Words enough to be shown.', audience: 'TENANTS', tenantIds: [i.id], ...times } });
      expect(draft.status, JSON.stringify(draft.body)).toBeLessThan(300);
      const id = String(draft.body.id);
      const row = await migrator.platformNotice.findUniqueOrThrow({ where: { id }, select: { version: true } });
      const published = await consoleCall('POST', `/notices/${id}/publish`, { ifMatch: `"v${String(row.version)}"` });
      // However many it reaches, one institution was told.
      expect(published.body.institutions).toBe(1);
      expect(published.status, JSON.stringify(published.body)).toBe(200);
      const got = (await migrator.platformNoticeDelivery.findMany({ where: { noticeId: id }, select: { tenantId: true } })).map((d) => d.tenantId).sort();
      await consoleCall('POST', `/notices/${id}/withdraw`);
      return got;
    };
    expect(await reach('ANNOUNCEMENT')).toEqual([i.id]);
    // People are practising in it: they're told about maintenance, with their institution.
    expect(await reach('MAINTENANCE')).toEqual([i.id, s.id].sort());
  });

  it('its imports are out of the monitor unless asked for', async () => {
    const imports: string[] = [randomUUID(), randomUUID()];
    const at = new Date();
    const slug = (await migrator.tenant.findUniqueOrThrow({ where: { id: i.id }, select: { slug: true } })).slug;
    for (const [n, tenantId] of [i.id, s.id].entries()) await migrator.platformTenantImport.create({ data: { id: imports[n] ?? '', tenantId, importer: 'staff', state: 'FAILED', failure: 'import.unreadable', batchesDone: 0, createdAt: at, changedAt: at, endedAt: at } });
    try {
      const seen = async (q: string) => ((await consoleCall('GET', q)).body.data as { id: string }[]).map((x) => x.id).sort();
      expect(await seen(`/imports?q=${slug}`)).toEqual([imports[0]]);
      expect(await seen(`/imports?q=${slug}&sandboxes=false`)).toEqual([imports[0]]);
      expect(await seen(`/imports?q=${slug}&sandboxes=true`)).toEqual([...imports].sort());
      expect(await seen(`/tenants/${s.id}/imports`)).toEqual([imports[1]]);
      const inbox = (await consoleCall('GET', '/inbox')).body.items as { importId?: string }[];
      expect(inbox.flatMap((x) => (x.importId && imports.includes(x.importId) ? [x.importId] : []))).toEqual([imports[0]]);
    } finally {
      await migrator.platformTenantImport.deleteMany({ where: { id: { in: imports } } });
    }
  });

  it('closes with its institution’s archive, in the same moment', async () => {
    await sessionFor(s.id);
    await migrator.tenant.update({ where: { id: i.id }, data: { status: 'OFFBOARDING' } });
    const past = new Date(Date.now() - 86_400_000);
    const { id: startedBy } = await migrator.platformUser.findFirstOrThrow({ where: { displayName: 'Sbx OWNER' }, select: { id: true } });
    const window = await migrator.platformTenantOffboarding.create({ data: { tenantId: i.id, reason: 'CONTRACT_ENDED', previousStatus: 'ACTIVE', startedBy, startedAt: new Date(past.getTime() - 86_400_000), firstEndsAt: past, endsAt: past }, select: { id: true, tenantId: true, endsAt: true } });
    await worker.get(OffboardingArchive).archive(window, new Date());
    expect([await statusOf(i.id), await statusOf(s.id)]).toEqual(['ARCHIVED', 'ARCHIVED']);
    const row = await migrator.tenantSandbox.findUniqueOrThrow({ where: { tenantId: s.id } });
    expect([row.closedAt !== null, row.closedBy, row.sessionsEndedAt]).toEqual([true, null, null]);
    await worker.get(SandboxClosing).pass();
    expect(await live(s.id)).toBe(0);
    expect((await migrator.tenantSandbox.findUniqueOrThrow({ where: { tenantId: s.id } })).sessionsEndedAt).not.toBeNull();
    expect((await actionsOf(s.id)).slice(-2)).toEqual(['platform.tenant.sandbox_closed', 'platform.tenant.archive_sessions_ended']);
  });
});

describe('[acceptance 7] closing, replacing and purging', () => {
  let i: Inst;
  const reason = { solo: true, reason: 'Training is over for this year' } as const;
  beforeAll(async () => {
    i = await institution('university');
  });

  it('closed by one person allowed to, naming it; a stale page can’t close the next one', async () => {
    const first = await makeSandbox(i);
    expect((await close(i, first.id, 'READ_ONLY')).status).toBe(404);
    const stale = await consoleCall('POST', `/tenants/${i.id}/sandbox/close`, { cookie: await consoleSession('OWNER', false), body: { sandboxId: first.id } });
    expect([stale.status, stale.body.code]).toEqual([428, 'auth.step_up_required']);
    // Under another institution's path it isn't there.
    expect((await close(full, first.id)).status).toBe(404);
    expect((await close(i, first.id)).status).toBe(204);
    expect((await close(i, first.id)).body.code).toBe('tenant.sandbox_closed');
    const second = await makeSandbox(i);
    expect([second.slug, await statusOf(first.id), await statusOf(second.id)]).toEqual([`${first.slug}2`, 'ARCHIVED', 'ACTIVE']);
    expect((await close(i, first.id)).body.code).toBe('tenant.sandbox_closed');
    expect(await statusOf(second.id)).toBe('ACTIVE');
    const v = await view(i);
    expect([v.current.id, v.closed.map((c: { id: string }) => c.id), v.closed[0].closedBy !== null]).toEqual([second.id, [first.id], true]);
  }, 60_000);

  it('purged by one person once closed and quiet, and never before; then its institution may be', async () => {
    const { slug: institutionSlug } = await migrator.tenant.findUniqueOrThrow({ where: { id: i.id }, select: { slug: true } });
    const open = (await view(i)).current as { id: string; slug: string };
    expect(await refusedWith(check(migrator, open.slug, reason))).toBe('not_archived');
    await close(i, open.id);
    expect(await refusedWith(check(migrator, open.slug, reason))).toBe('sandbox_still_closing');
    await worker.get(SandboxClosing).pass();
    expect(await refusedWith(check(migrator, open.slug, { solo: true }))).toBe('reason');
    expect(await refusedWith(check(migrator, open.slug))).toBe('no_authorisation');
    // Two others could approve: an institution then needs them, and a sandbox still doesn't.
    for (const userId of [await consoleMember('OWNER'), await consoleMember('OWNER')]) await migrator.platformMfaFactor.create({ data: { userId, secretEnc: 'test', confirmedAt: new Date() } });
    expect(await refusedWith(check(migrator, open.slug, reason))).toBe('allowed');
    const gone = await institution('university');
    await migrator.tenant.update({ where: { id: gone.id }, data: { status: 'ARCHIVED' } });
    expect(await refusedWith(check(migrator, (await migrator.tenant.findUniqueOrThrow({ where: { id: gone.id } })).slug, reason))).toBe('solo_not_allowed');
    await migrator.tenant.update({ where: { id: i.id }, data: { status: 'ARCHIVED' } });
    const asked = await consoleCall('POST', '/approvals', { body: { kind: 'tenant.purge', payload: { tenantId: i.id, slug: institutionSlug }, reason: 'The institution left' } });
    expect([asked.status, asked.body.code]).toEqual([409, 'tenant.sandbox_remains']);

    const s3 = new S3Client({ endpoint: process.env.S3_ENDPOINT ?? 'http://127.0.0.1:8333', region: 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: process.env.S3_ACCESS_KEY ?? '', secretAccessKey: process.env['S3_SECRET_KEY'] ?? '' } });
    const shards = migratorShards(migrator, process.env);
    try {
      for (const s of await migrator.tenant.findMany({ where: { sandboxOf: i.id }, select: { id: true, slug: true } })) {
        const run = await begin(migrator, s.slug, reason);
        expect([run.solo, run.sandbox]).toEqual([true, true]);
        await migrator.tenantDataKey.updateMany({ where: { tenantId: s.id }, data: { destroyedAt: new Date(), status: 'DESTROYED', wrappedDek: null } });
        await keysDone(migrator, s.slug, randomUUID());
        await rows(migrator, shards.of, s.slug);
        await objects(migrator, { s3, buckets: ['uv-quarantine', 'uv-clean', 'uv-exports'] }, s.slug);
        await platformRows(migrator, s.slug);
        const certificate = JSON.stringify({ institution: s.slug });
        await finish(migrator, s.slug, certificate, createHash('sha256').update(certificate, 'utf8').digest('hex'));
        expect(await statusOf(s.id)).toBe('PURGED');
        expect(await migrator.tenantSandbox.count({ where: { tenantId: s.id } })).toBe(0);
        expect([...(await dump(s.id))].filter(([, r]) => r.length > 0)).toEqual([]);
      }
    } finally {
      s3.destroy();
      await shards.close();
    }
    // Nothing of a sandbox's holds the institution now: only the ordinary rules do.
    expect(await refusedWith(check(migrator, institutionSlug))).toBe('no_authorisation');
    expect((await view(i)).closed.every((c: { purgedAt: string | null }) => c.purgedAt !== null)).toBe(true);
  }, 90_000);

  it('closed while it’s still being built: its building stops, and its sessions end only then', async () => {
    const other = await institution('university');
    const s = await askForSandbox(other);
    await migrator.provisioningJob.update({ where: { id: s.jobId }, data: { status: 'RUNNING' } });
    expect((await close(other, s.id)).status).toBe(204);
    await worker.get(SandboxClosing).pass();
    expect((await migrator.tenantSandbox.findUniqueOrThrow({ where: { tenantId: s.id } })).sessionsEndedAt).toBeNull();
    expect(await runner.run(s.jobId)).toBe('failed');
    expect((await consoleCall('POST', `/tenants/${s.id}/provisioning/resume`)).body.code).toBe('tenant.closed');
    await worker.get(SandboxClosing).pass();
    expect((await migrator.tenantSandbox.findUniqueOrThrow({ where: { tenantId: s.id } })).sessionsEndedAt).not.toBeNull();
    // It stopped before its key was made: it's given one, so that it can be purged (and its institution after it).
    expect(await migrator.tenantDataKey.findMany({ where: { tenantId: s.id }, select: { version: true, status: true } })).toEqual([{ version: 1, status: 'ACTIVE' }]);
    const inbox = (await consoleCall('GET', '/inbox')).body.items as { type: string; tenant?: { id: string } }[];
    expect(inbox.some((x) => x.type === 'provisioning_failed' && x.tenant?.id === s.id)).toBe(false);
  });
});
