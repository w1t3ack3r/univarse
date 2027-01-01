// Spec 0051 PR B: what the training sandbox's integration tests share. An institution comes from the catalogue harness;
// `fill` gives it one of everything a sandbox takes, and, beside each, something it must never take (every such text holds
// PLANTED). The console's routes run through the platform API as the console role, and the steps as the worker runs them.
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { LocalKeyProvider } from '@univarse/crypto';
import { calendarDay, createPlatformClient, lagosDay, TenantModels, withTenantTx, type PlatformClient, type TenantTx } from '@univarse/db';
import { addDays, lagosToday, type TemplateId } from '@univarse/domain';
import { expect } from 'vitest';
import { loadConfig } from '../config/config.js';
import { hashPassword } from '../modules/identity/password.js';
import { ProvisioningRunner } from '../modules/provisioning/provisioning-runner.js';
import { PlatformSessions } from '../platform/identity/sessions.js';
import { createPlatformApp } from '../platform/platform-app.js';
import { CONSOLE_DB } from '../platform/platform-config.js';
import { ShardRegistry } from '../shared/db/db.module.js';
import type { OutboundEmail } from '../shared/infra/mailer.js';
import { WorkerModule } from '../worker.module.js';
import { db, enableProduct, institution, shard, staff, startCatalogueTests, stopCatalogueTests, type Inst } from './catalogue-harness.js';
import { platformTestConfig } from './platform-env.js';

export const PLANTED = 'Zebulon-Planted';
/** One key for both halves: the stack splits it in Vault. */
export const INVITE_KEY = new LocalKeyProvider('provisioning', randomBytes(32).toString('base64'));
type Role = 'OWNER' | 'SUPER_ADMIN' | 'SUPPORT' | 'FINANCE' | 'READ_ONLY';

export let platformApp: NestFastifyApplication;
export let worker: INestApplicationContext;
export let migrator: PlatformClient;
/** What the console's own role sees and may write. */
export let consoleDb: PlatformClient;
export let runner: ProvisioningRunner;
export let shards: ShardRegistry;
export const sent: OutboundEmail[] = [];
const staffIds = new Set<string>();
const sessions = new Map<Role, string>();

export interface ConsoleRes {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test convenience: responses are read field by field
  body: any;
  headers: Record<string, unknown>;
}

export async function consoleCall(method: 'GET' | 'PUT' | 'POST', url: string, opts: { as?: Role; cookie?: string; body?: unknown; key?: string; ifMatch?: string } = {}): Promise<ConsoleRes> {
  const cookie = opts.cookie ?? (await as(opts.as ?? 'OWNER'));
  const res = await platformApp
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url: `/api/platform/v1${url}`,
      remoteAddress: `127.${String(randomInt(1, 255))}.${String(randomInt(0, 255))}.${String(randomInt(1, 255))}`,
      headers: {
        host: 'console.univarse.localhost',
        cookie,
        ...(method === 'GET' ? {} : { 'sec-fetch-site': 'same-origin' }),
        ...(opts.key ? { 'idempotency-key': opts.key } : {}),
        ...(opts.ifMatch ? { 'if-match': opts.ifMatch } : {}),
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(opts.body !== undefined ? { payload: JSON.stringify(opts.body) } : {}),
    });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : {}, headers: res.headers };
}

/** A console member of this role, retired when the tests end. */
export async function consoleMember(role: Role): Promise<string> {
  const email = `sbx-${role.toLowerCase()}-${randomBytes(5).toString('hex')}@staff.test`;
  const { id } = await consoleDb.platformUser.create({ data: { email, displayName: `Sbx ${role}`, role, passwordHash: await hashPassword('Correct-Horse-Battery-9') }, select: { id: true } });
  staffIds.add(id);
  return id;
}

export async function consoleSession(role: Role, stepUp = true): Promise<string> {
  const id = await consoleMember(role);
  const now = new Date();
  const { token } = await consoleDb.$transaction((tx) => platformApp.get(PlatformSessions).create(tx, id, { ip: '127.0.0.1', userAgent: 'test' }, { mfaAt: now, restricted: false, stepUpAt: stepUp ? now : null }));
  return `__Host-uv_console_sid=${token}`;
}
const as = async (role: Role): Promise<string> => {
  const s = sessions.get(role) ?? (await consoleSession(role));
  sessions.set(role, s);
  return s;
};

export async function startSandboxTests(prefix: string): Promise<void> {
  await startCatalogueTests(prefix);
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  platformApp = await createPlatformApp(platformTestConfig({ CONSOLE_ALLOWLIST: '127.0.0.0/8' }), { provisioningKeys: INVITE_KEY });
  consoleDb = platformApp.get<PlatformClient>(CONSOLE_DB);
  const config = loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent', PROVISIONING_RELAY_INTERVAL_MS: '0', ONBOARDING_CHECK_INTERVAL_MS: '0' }, 'worker');
  const mailer = { send: (m: OutboundEmail) => (sent.push(m), Promise.resolve()) };
  worker = await NestFactory.createApplicationContext(WorkerModule.forRoot(config, { mailer, subscribe: false, provisioningKeys: INVITE_KEY, provisioningRetryDelays: [] }), { logger: false });
  runner = worker.get(ProvisioningRunner);
  shards = worker.get(ShardRegistry);
}

export async function stopSandboxTests(): Promise<void> {
  const ids = [...staffIds];
  await migrator.platformSession.updateMany({ where: { userId: { in: ids }, revokedAt: null }, data: { revokedAt: new Date() } });
  // Retired: the run's teardown removes them (staff-cleanup).
  await migrator.platformUser.updateMany({ where: { id: { in: ids } }, data: { role: 'READ_ONLY', isActive: false } });
  await worker.close();
  await platformApp.close();
  await migrator.$disconnect();
  await stopCatalogueTests();
}

export const adminOf = (tag = randomBytes(4).toString('hex')) => ({ admin: { displayName: 'Ngozi Adeyemi', email: `trainer-${tag}@inst.test`, username: 'ITADMIN' } });

export interface Sandbox {
  readonly id: string;
  readonly jobId: string;
  readonly slug: string;
}

/** Asked for from the console, not yet built. */
export async function askForSandbox(i: Pick<Inst, 'id'>): Promise<Sandbox> {
  const res = await consoleCall('POST', `/tenants/${i.id}/sandbox`, { body: adminOf(), key: randomUUID() });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const { slug } = await migrator.tenant.findUniqueOrThrow({ where: { id: res.body.tenantId as string }, select: { slug: true } });
  return { id: res.body.tenantId as string, jobId: res.body.jobId as string, slug };
}

export async function stepProblem(jobId: string) {
  return migrator.provisioningJob.findUniqueOrThrow({ where: { id: jobId }, select: { status: true, errorStep: true, errorCode: true } });
}

/** Asked for, and built by the worker. */
export async function makeSandbox(i: Pick<Inst, 'id'>): Promise<Sandbox> {
  const s = await askForSandbox(i);
  const outcome = await runner.run(s.jobId);
  expect(outcome, JSON.stringify(await stepProblem(s.jobId))).toBe('done');
  return s;
}

/** Every tenant table, from the database itself. */
export async function tenantTables(): Promise<string[]> {
  const rows = await shard.$queryRaw<{ t: string }[]>`
    SELECT c.table_name AS t FROM information_schema.columns c JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name AND x.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' ORDER BY 1`;
  return rows.map((r) => r.t);
}

export type Dump = Map<string, Record<string, unknown>[]>;
/** Every row of every table one tenant has, on the tenant side. */
export async function dump(tenantId: string): Promise<Dump> {
  const tables = await tenantTables();
  return withTenantTx(
    shard,
    tenantId,
    async (tx) => {
      const out: Dump = new Map();
      for (const t of tables) {
        const rows = await tx.$queryRawUnsafe<{ row: Record<string, unknown> }[]>(`SELECT to_jsonb(x) AS row FROM "${t}" x WHERE tenant_id = $1::uuid ORDER BY to_jsonb(x)::text`, tenantId);
        out.set(t, rows.map((r) => r.row));
      }
      return out;
    },
    { timeoutMs: 60_000 },
  );
}
export const digestOf = (d: Dump): string => createHash('sha256').update(JSON.stringify([...d])).digest('hex');

const pairs = (d: TenantModels.Prisma.InputJsonValue) => d;

/** An institution of the type, with one of everything a sandbox takes and one of everything it doesn't. */
export async function fullInstitution(template: TemplateId): Promise<Inst> {
  const i = await institution(template);
  await enableProduct(i, 'academics');
  const person = await staff(i, i.units.csc ?? '');
  await withTenantTx(shard, i.id, (tx) => fill(tx, i, person), { timeoutMs: 60_000 });
  await migrator.tenantBranding.upsert({ where: { tenantId: i.id }, create: { tenantId: i.id, primaryColor: '#1F4E79' }, update: { primaryColor: '#1F4E79' } });
  return i;
}

async function fill(tx: TenantTx, i: Inst, person: { id: string; userId: string }): Promise<void> {
  const tenantId = i.id;
  const now = new Date();
  const today = lagosToday(now);
  const by = i.adminId;
  const csc = i.units.csc ?? '';
  const phy = i.units.phy ?? '';
  const note = (what: string) => `${PLANTED} ${what}`;
  const id = { id: true } as const;

  // People, and what's theirs.
  await tx.userAccount.update({ where: { id: person.userId }, data: { displayName: note('Okafor'), phone: '+2348012345678' } });
  await tx.staffProfile.update({ where: { id: person.id }, data: { surname: note('Okafor') } });
  await tx.outboxEvent.create({ data: { tenantId, type: 'email.send', payload: { to: 'x', text: note('message') }, status: 'SENT', publishedAt: now } });

  // The structure: notes on units, one closed, and a rule that placed units and is gone since.
  await tx.orgUnit.updateMany({ where: { id: { in: [csc, phy] } }, data: { description: note('unit note') } });
  await tx.orgUnit.update({ where: { id: i.units.eng ?? '' }, data: { state: 'INACTIVE' } });
  const { typeId: departmentType } = await tx.orgUnit.findUniqueOrThrow({ where: { id: csc }, select: { typeId: true } });
  const { typeId: groupType } = await tx.orgUnit.findUniqueOrThrow({ where: { id: i.units.sci ?? '' }, select: { typeId: true } });
  await tx.unitTypeRule.deleteMany({ where: { parentTypeId: groupType ?? '', childTypeId: departmentType ?? '' } });

  // A role and an office of its own, changed lists, a committee.
  const role = await tx.role.create({ data: { tenantId, key: 'LAB_LEAD', name: 'Laboratory lead', description: note('role note'), isSystem: false, directGrant: false, permissions: ['org.read'], grantableAt: ['ORG_UNIT'], grantableUnitKinds: ['ACADEMIC'] }, select: id });
  const office = await tx.office.create({ data: { tenantId, key: 'lab_lead', name: 'Laboratory lead', scope: 'UNIT', singleHolder: true, roleId: role.id, sortOrder: 900 }, select: id });
  await tx.officeUnitType.create({ data: { tenantId, officeId: office.id, unitTypeId: departmentType ?? '' } });
  await tx.staffGrade.create({ data: { tenantId, key: 'own_grade', name: 'Own grade', sortOrder: 901 } });
  await tx.staffRank.updateMany({ where: { position: 1 }, data: { name: 'Renamed rank', otherTitles: ['Formerly'] } });

  // Programmes and courses, with every part.
  const bsc = await tx.qualification.findFirstOrThrow({ where: { offered: true }, orderBy: { sortOrder: 'asc' }, select: id });
  const programme = async (name: string, code: string | null, status: 'ACTIVE' | 'PLANNED' | 'CLOSED') => {
    const p = await tx.programme.create({ data: { tenantId, name, code, description: note('programme note'), qualificationId: bsc.id, studyMode: 'FULL_TIME', ownerId: csc, normalSemesters: 8, minSemesters: 8, maxSemesters: 12, graduationUnits: 120, firstSession: '2020/2021', status }, select: id });
    if (code) await tx.programmeCode.create({ data: { tenantId, code, programmeId: p.id } });
    return p.id;
  };
  const [cs, se] = [await programme('Computer Science', 'CS', 'ACTIVE'), await programme('Software Engineering', null, 'PLANNED')];
  await programme('Data Processing', 'DP', 'CLOSED');
  const route = await tx.entryMode.findFirstOrThrow({ orderBy: { sortOrder: 'asc' }, select: id });
  await tx.programmeEntryRoute.create({ data: { tenantId, programmeId: cs, entryModeId: route.id, entryLevel: 1, durationSemesters: 8 } });
  const option = await tx.programmeOption.create({ data: { tenantId, programmeId: cs, name: 'Networks', code: 'NET', sortOrder: 1 }, select: id });
  const subject = async (key: string, name: string, n: number) => (await tx.teachingSubject.create({ data: { tenantId, key, name, code: key.slice(4).toUpperCase(), unitId: phy, sortOrder: 900 + n }, select: id })).id;
  const [mathematics, physics] = [await subject('own_mth', 'Own Mathematics', 1), await subject('own_phy', 'Own Physics', 2)];
  await tx.programmeOption.create({ data: { tenantId, programmeId: cs, firstSubjectId: mathematics, secondSubjectId: physics, sortOrder: 2 } });
  await tx.programmeParticipant.create({ data: { tenantId, programmeId: cs, unitId: phy } });
  await tx.programmeProgression.create({ data: { tenantId, fromProgrammeId: cs, toProgrammeId: se, conditions: note('condition') } });
  const level = await tx.courseLevel.findFirst({ orderBy: { sortOrder: 'asc' }, select: id });
  const tag = await tx.courseTag.findFirst({ orderBy: { sortOrder: 'asc' }, select: id });
  const courses: string[] = [];
  for (const [n, title] of ['Programming', 'Data Structures', 'Algorithms', 'Old Programming', 'Old Algorithms'].entries()) {
    const c = await tx.course.create({ data: { tenantId, code: `CSC ${String(101 + n)}`, title, description: note('course note'), creditUnits: 3, levelId: level?.id ?? null, usualSemester: 1, ownerId: csc }, select: id });
    courses.push(c.id);
  }
  const course = (n: number) => courses[n] ?? '';
  if (tag) await tx.courseTagLink.create({ data: { tenantId, courseId: course(0), tagId: tag.id } });
  await tx.courseContactHours.create({ data: { tenantId, courseId: course(0), component: 'THEORY', hours: '2.5', per: 'WEEK' } });
  await tx.accreditationRecord.create({ data: { tenantId, programmeId: cs, regulator: 'nuc', decision: 'FULL', decidedOn: lagosDay(now), reference: note('reference'), recordedById: by } });

  // Equivalences: one approved, one approved and ending, one only proposed.
  const equivalence = async (oldCourse: string, newCourse: string, decided: boolean, endsFrom: string | null) => {
    const e = await tx.courseEquivalence.create({ data: { tenantId, oneWay: true, appliesFrom: '2024/2025', courses: { create: [{ courseId: oldCourse, side: 'PASSED' }, { courseId: newCourse, side: 'COUNTS_AS' }] }, programmes: { create: [{ programmeId: cs }] } }, select: id });
    const decide = async (kind: 'APPROVAL' | 'END', ends: string | null) => {
      const d = await tx.courseEquivalenceDecision.create({ data: { tenantId, equivalenceId: e.id, kind, endsFrom: ends, reason: note('reason'), proposedById: person.userId }, select: id });
      if (decided) await tx.courseEquivalenceDecision.update({ where: { id: d.id }, data: { status: 'APPROVED', body: note('Board'), decidedOn: lagosDay(now), decidedById: by, decidedAt: now } });
    };
    await decide('APPROVAL', null);
    if (!decided) return;
    await tx.courseEquivalence.update({ where: { id: e.id }, data: { status: 'APPROVED' } });
    if (endsFrom) {
      await decide('END', endsFrom);
      await tx.courseEquivalence.update({ where: { id: e.id }, data: { endsFrom } });
    }
  };
  await equivalence(course(3), course(0), true, null);
  await equivalence(course(4), course(2), true, '2030/2031');
  await equivalence(course(3), course(1), false, null);

  // Curricula: an older published one, the newest published one, and a later draft; and one of a programme not admitting yet.
  const curriculum = async (label: string, cohort: string, publish: boolean, entries: readonly string[], programmeId = cs) => {
    const v = await tx.curriculumVersion.create({ data: { tenantId, programmeId, label, cohort, edition: note('edition'), notes: note('notes'), createdById: person.userId }, select: id });
    await tx.curriculumGroup.create({ data: { tenantId, versionId: v.id, key: 'g1', name: 'Pick one', level: 1, semester: 2, minCourses: 1, optionIds: [option.id], sortOrder: 1 } });
    await tx.curriculumEntry.createMany({ data: entries.map((courseId, n) => ({ tenantId, versionId: v.id, courseId, level: 1, semester: n === 2 ? 2 : 1, kind: n === 2 ? ('ELECTIVE' as const) : ('COMPULSORY' as const), groupKey: n === 2 ? 'g1' : null, optionIds: n === 2 ? [option.id] : [], sortOrder: n })) });
    await tx.curriculumRule.create({ data: { tenantId, versionId: v.id, courseId: entries[1] ?? '', kind: 'PREREQUISITE', condition: pairs({ kind: 'ONE_OF', courseIds: [course(0), course(3)] }) } });
    await tx.curriculumRequirement.create({ data: { tenantId, versionId: v.id, kind: 'SIWES', level: 3, semester: 2, durationAmount: 12, durationPer: 'WEEKS', conditions: note('condition'), sortOrder: 1 } });
    if (!publish) return;
    await tx.curriculumVersion.update({ where: { id: v.id }, data: { status: 'IN_REVIEW', submittedAt: now } });
    const s = await tx.curriculumSubmission.create({ data: { tenantId, versionId: v.id, number: 1, submittedById: person.userId, stages: pairs([{ kind: 'OFFICE', key: 'dean' }]) }, select: id });
    await tx.curriculumDecision.create({ data: { tenantId, submissionId: s.id, stage: 0, kind: 'APPROVED', decidedById: by, comment: note('comment') } });
    await tx.curriculumSubmission.update({ where: { id: s.id }, data: { status: 'APPROVED', closedAt: now } });
    await tx.curriculumVersion.update({ where: { id: v.id }, data: { status: 'APPROVED' } });
    await tx.$executeRaw`UPDATE curriculum_entry e SET published_code = c.code, published_title = c.title, published_units = c.credit_units FROM course c WHERE e.version_id = ${v.id}::uuid AND c.id = e.course_id`;
    await tx.curriculumVersion.update({ where: { id: v.id }, data: { status: 'PUBLISHED', publishedAt: now } });
  };
  await curriculum('2020', '2020/2021', true, [course(3), course(1)]);
  await curriculum('2024', '2024/2025', true, [course(0), course(1), course(2)]);
  await curriculum('2026', '2026/2027', false, [course(0), course(1)]);
  await curriculum('Planned', '2022/2023', true, [course(0), course(1)], se);

  // The calendar: last year's, this year's with its first semester over, the next, and the one after.
  const year = Number(today.slice(0, 4));
  const session = async (first: number, start: string, end: string, to: 'COMPLETED' | 'ACTIVE' | 'SCHEDULED') => {
    const s = await tx.academicSession.create({ data: { tenantId, name: `${String(first)}/${String(first + 1)}`, startDay: calendarDay(start), endDay: calendarDay(end), createdById: by }, select: id });
    const middle = addDays(start, 100);
    const period = async (number: number, from: string, until: string) => (await tx.academicPeriod.create({ data: { tenantId, sessionId: s.id, typeKey: 'semester', number, name: `Semester ${String(number)}`, startDay: calendarDay(from), endDay: calendarDay(until) }, select: id })).id;
    const [one, two] = [await period(1, start, middle), await period(2, addDays(middle, 1), end)];
    const type = await tx.calendarWindowType.findFirstOrThrow({ orderBy: { sortOrder: 'asc' }, select: { key: true } });
    await tx.calendarWindow.create({ data: { tenantId, sessionId: s.id, periodId: one, typeKey: type.key, opensAt: calendarDay(start), closesAt: calendarDay(addDays(start, 30)), createdById: by } });
    await tx.academicSession.update({ where: { id: s.id }, data: { status: 'SCHEDULED', scheduledAt: now } });
    if (to === 'SCHEDULED') return;
    await tx.academicSession.update({ where: { id: s.id }, data: { status: 'ACTIVE', activatedAt: now, activatedById: by } });
    await tx.academicPeriod.update({ where: { id: one }, data: { status: 'ACTIVE', startedAt: now } });
    await tx.academicPeriod.update({ where: { id: one }, data: { status: 'COMPLETED' } });
    await tx.academicPeriod.update({ where: { id: two }, data: { status: 'ACTIVE', startedAt: now } });
    if (to === 'ACTIVE') return;
    await tx.academicPeriod.update({ where: { id: two }, data: { status: 'COMPLETED' } });
    await tx.academicSession.update({ where: { id: s.id }, data: { status: 'COMPLETED', completedAt: now } });
  };
  await session(year - 2, addDays(today, -500), addDays(today, -200), 'COMPLETED');
  await session(year - 1, addDays(today, -150), addDays(today, 100), 'ACTIVE');
  await session(year, addDays(today, 120), addDays(today, 400), 'SCHEDULED');
  await session(year + 1, addDays(today, 420), addDays(today, 700), 'SCHEDULED');

  // Settings: two it changed, and one the registry doesn't know.
  await tx.setting.createMany({
    data: [
      { key: 'registration.unitLimits', value: { min: 12, max: 27 } },
      { key: 'imports.retentionDays', value: 14 },
      { key: 'retired.setting', value: note('value') },
    ].map((s) => ({ tenantId, scopeKey: 'INSTITUTION', updatedBy: by, version: 3, ...s })),
  });

  // What a sandbox never has: the letterhead, how messages are signed, the payment connection and its secret.
  await tx.letterheadVersion.create({ data: { tenantId, motto: note('motto'), address: [note('Road')], phones: ['+2348012345678'], updatedById: by } });
  await tx.messagingIdentity.create({ data: { tenantId, senderId: 'PlantedUni', senderStatus: 'REQUESTED', senderRequestedAt: now, replyTo: `${PLANTED}@inst.test`, replyToConfirmedAt: now, updatedById: by } });
  const connection = await tx.integrationConnection.create({ data: { tenantId, provider: 'paystack', publicValues: pairs({ publicKey: note('key') }), updatedById: by }, select: id });
  await tx.integrationSecret.create({ data: { tenantId, connectionId: connection.id, field: 'secretKey', valueEnc: `v2:1:${PLANTED}:a:b`, setById: by, setAt: now } });
  const file = await tx.fileObject.create({ data: { tenantId, bucketKey: `${PLANTED}/${randomUUID()}`, originalName: note('staff.xlsx'), mime: 'text/csv', sizeBytes: 10n, uploadedById: by }, select: id });
  await tx.importJob.create({ data: { tenantId, importer: 'staff', fileId: file.id, fileSha256: randomBytes(32), state: 'CANCELLED', createdBy: by, expiresAt: now, endedAt: now, mapping: pairs({ note: note('mapping') }) } });
}

export { db, shard };
