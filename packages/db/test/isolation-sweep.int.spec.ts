/**
 * Spec 0004 — generic tenant-isolation sweep (docs/12 §3, layer 2).
 * Tables are discovered from pg_catalog; every one must have a fixture (I1). Each check runs as the
 * APP role (univarse_app, NOBYPASSRLS) in its own rolled-back transaction. Any failure is a release blocker.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadRootEnv, requireEnv } from '../scripts/env.js';
import { createTenantShardClient, withTenantTx, type TenantShardClient, type TenantTx } from '../src/tenant.js';
import { ensureRoot } from '../src/tenant-base.js';

loadRootEnv();
const url = requireEnv('TENANT_POOL_01_DATABASE_URL');
const A = randomUUID();
const B = randomUUID();
const RLS_VIOLATION = /violates row-level security policy/;
const PERMISSION_DENIED = /permission denied/;

/** Same rule as the static checker (scripts/rls-check.ts): every public table with tenant_id. */
async function discoverTenantTables(client: pg.Client): Promise<string[]> {
  const res = await client.query<{ table: string }>(`
    SELECT c.relname AS table FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
    ORDER BY 1`);
  return res.rows.map((r) => r.table);
}

const bytes = (n = 32) => new Uint8Array(randomBytes(n));
const soon = () => new Date(Date.now() + 3_600_000);

/**
 * One row per tenant table, for one tenant, written under that tenant's context (I2).
 * A new tenant table must be added here, or I1 fails.
 */
async function buildFixtures(tx: TenantTx, tenantId: string): Promise<Record<string, string>> {
  const tag = randomBytes(4).toString('hex');
  // Spec 0042: a root (its path, its code's reservation, its CREATED change), a type with a rule, as the API writes them.
  const rootId = await ensureRoot(tx, tenantId, 'Sweep Institution');
  const unitType = await tx.unitType.create({ data: { tenantId, key: `sweep_${tag}`, name: `Sweep ${tag}`, kind: 'ACADEMIC', sortOrder: 0 } });
  const rule = await tx.unitTypeRule.create({ data: { tenantId, parentTypeId: unitType.id, childTypeId: unitType.id } });
  const unit = { id: rootId };
  const user = await tx.userAccount.create({ data: { tenantId, username: `SWEEP/${tag}`, displayName: 'Sweep User' } });
  const role = await tx.role.create({ data: { tenantId, key: `SWEEP_${tag}`, name: 'Sweep Role' } });
  const userId = user.id;
  const rows: Record<string, string> = {
    org_unit: unit.id,
    user_account: userId,
    role: role.id,
    role_assignment: (await tx.roleAssignment.create({ data: { tenantId, userId, roleId: role.id, scopeType: 'INSTITUTION' } })).id,
    session: (await tx.session.create({ data: { tenantId, userId, tokenHash: bytes(), idleExpiresAt: soon(), absoluteExpiresAt: soon() } })).id,
    mfa_factor: (await tx.mfaFactor.create({ data: { tenantId, userId, type: 'TOTP', secretEnc: 'v1:sweep:not-a-secret' } })).id,
    mfa_challenge: (await tx.mfaChallenge.create({ data: { tenantId, userId, tokenHash: bytes(), expiresAt: soon() } })).id,
    recovery_code: (await tx.recoveryCode.create({ data: { tenantId, userId, codeHash: bytes() } })).id,
    one_time_token: (await tx.oneTimeToken.create({ data: { tenantId, userId, purpose: 'ACTIVATION', tokenHash: bytes(), channel: 'email', expiresAt: soon() } })).id,
    audit_event: (
      await tx.auditEvent.create({
        data: { tenantId, seq: 1n, actorType: 'SYSTEM', action: 'test.sweep', entityType: 'test', prevHash: bytes(), hash: bytes() },
      })
    ).id,
    outbox_event: (await tx.outboxEvent.create({ data: { tenantId, type: 'test.sweep', status: 'DEAD' } })).id,
    setting: (await tx.setting.create({ data: { tenantId, key: `sweep.${tag}`, value: { on: true } } })).id,
    file_object: (await tx.fileObject.create({ data: { tenantId, bucketKey: `sweep/${tag}`, originalName: 'x.pdf', mime: 'application/pdf', sizeBytes: 1n } })).id,
    // Spec 0043: an import of that file, one staged row and a saved mapping.
    import_mapping: (await tx.importMapping.create({ data: { tenantId, importer: 'org.units', name: 'Sweep', signature: `sweep|${tag}`, mapping: { sweep: true }, savedBy: userId } })).id,
    sequence: (await tx.sequence.create({ data: { tenantId, name: `sweep.${tag}` } })).id,
    contact_change: (await tx.contactChange.create({ data: { tenantId, userId, kind: 'SELF', expiresAt: soon() } })).id,
    notice_dismissal: (await tx.noticeDismissal.create({ data: { tenantId, userId, noticeId: randomUUID() } })).id,
    // Spec 0038: a failed export (no passphrase to seal, so no fake ciphertext for a key sweep to trip on).
    data_export: (await tx.dataExport.create({ data: { tenantId, requestedBy: userId, state: 'FAILED', failedAt: new Date() } })).id,
    // Spec 0041 Q4: an assigned profile's snapshot (append-only: it stays, hidden by RLS, as the audit rows do).
    org_unit_type: unitType.id,
    org_unit_type_rule: rule.id,
    org_unit_code: (await tx.orgUnitCode.findFirstOrThrow({ where: { unitId: rootId }, select: { id: true } })).id,
    org_unit_change: (await tx.orgUnitChange.findFirstOrThrow({ where: { unitId: rootId }, select: { id: true } })).id,
    institution_profile: (
      await tx.institutionProfile.create({ data: { tenantId, template: 'polytechnic', templateVersion: 1, contentHash: '0'.repeat(64), profile: { sweep: tag }, source: 'BACKFILL' } })
    ).id,
  };
  // Spec 0044: a staff member with every staff record, as the API writes them.
  const day = new Date('2026-12-01T00:00:00Z');
  const category = await tx.staffCategory.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep', sortOrder: 0 } });
  const cadre = await tx.staffCadre.create({ data: { tenantId, categoryId: category.id, key: `sw_${tag}`, name: 'Sweep', sortOrder: 0 } });
  const rank = await tx.staffRank.create({ data: { tenantId, cadreId: cadre.id, key: `sw_${tag}`, name: 'Sweep', position: 0 } });
  const grade = await tx.staffGrade.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep', sortOrder: 0 } });
  const employmentType = await tx.employmentType.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep', sortOrder: 0 } });
  const status = await tx.employmentStatus.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep', statusClass: 'IN_SERVICE', sortOrder: 0 } });
  const staff = await tx.staffProfile.create({
    data: {
      tenantId,
      userId,
      staffNumber: `SW${tag.toUpperCase()}`,
      surname: 'Sweep',
      firstName: 'User',
      categoryId: category.id,
      cadreId: cadre.id,
      rankId: rank.id,
      gradeId: grade.id,
      employmentTypeId: employmentType.id,
      statusId: status.id,
      primaryUnitId: rootId,
    },
  });
  const office = await tx.office.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep', scope: 'UNIT', singleHolder: true, sortOrder: 0 } });
  const appointment = await tx.appointment.create({ data: { tenantId, officeId: office.id, staffId: staff.id, unitId: rootId, startsOn: day, reason: 'Sweep' } });
  const body = await tx.governanceBody.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep', kind: 'ACADEMIC', scope: 'INSTITUTION', sortOrder: 0 } });
  Object.assign(rows, {
    staff_category: category.id,
    staff_cadre: cadre.id,
    staff_rank: rank.id,
    staff_grade: grade.id,
    employment_type: employmentType.id,
    employment_status: status.id,
    staff_profile: staff.id,
    staff_number: (await tx.staffNumber.create({ data: { tenantId, number: staff.staffNumber, staffId: staff.id } })).id,
    staff_unit: (await tx.staffUnit.create({ data: { tenantId, staffId: staff.id, unitId: rootId, isPrimary: true, startsOn: day } })).id,
    staff_change: (await tx.staffChange.create({ data: { tenantId, staffId: staff.id, field: 'surname', after: 'Sweep', effectiveOn: day } })).id,
    account_hold: (await tx.accountHold.create({ data: { tenantId, userId, reason: 'ADMINISTRATIVE', restoreTo: 'ACTIVE' } })).id,
    staff_email_change: (await tx.staffEmailChange.create({ data: { tenantId, staffId: staff.id, newEmail: `sweep-${tag}@example.test`, requestedById: userId } })).id,
    office: office.id,
    office_unit_type: (await tx.officeUnitType.create({ data: { tenantId, officeId: office.id, unitTypeId: unitType.id } })).id,
    appointment: appointment.id,
    appointment_change: (await tx.appointmentChange.create({ data: { tenantId, appointmentId: appointment.id, kind: 'MADE', reason: 'Sweep' } })).id,
    governance_body: body.id,
    governance_membership: (await tx.governanceMembership.create({ data: { tenantId, bodyId: body.id, staffId: staff.id, position: 'MEMBER', startsOn: day } })).id,
  });
  // Spec 0047: a programme with everything it has, its lists and a record, as the API writes them.
  const qualification = await tx.qualification.create({ data: { tenantId, key: `sw_${tag}`, abbreviation: 'SW', name: 'Sweep', family: 'nd', award: 'diploma', regulators: ['nbte'], offered: true, sortOrder: 0 } });
  const entryMode = await tx.entryMode.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep', families: ['nd'], sortOrder: 0 } });
  const subject = await tx.teachingSubject.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep', unitId: rootId, sortOrder: 0 } });
  const facts = { name: `Sweep ${tag}`, qualificationId: qualification.id, studyMode: 'FULL_TIME' as const, ownerId: rootId, normalSemesters: 4, minSemesters: 4, maxSemesters: 8 };
  const programme = await tx.programme.create({ data: { tenantId, ...facts } });
  const next = await tx.programme.create({ data: { tenantId, ...facts, name: `Sweep next ${tag}` } });
  const level = await tx.courseLevel.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep', sortOrder: 0 } });
  const courseTag = await tx.courseTag.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep', sortOrder: 0 } });
  Object.assign(rows, {
    qualification: qualification.id,
    qualification_level: (await tx.qualificationLevel.create({ data: { tenantId, qualificationId: qualification.id, position: 1, label: 'Sweep 1' } })).id,
    entry_mode: entryMode.id,
    course_level: level.id,
    course_tag: courseTag.id,
    teaching_subject: subject.id,
    programme: programme.id,
    programme_code: (await tx.programmeCode.create({ data: { tenantId, code: `SW${tag.toUpperCase()}`, programmeId: programme.id } })).id,
    programme_participant: (await tx.programmeParticipant.create({ data: { tenantId, programmeId: programme.id, unitId: rootId } })).id,
    programme_entry_route: (await tx.programmeEntryRoute.create({ data: { tenantId, programmeId: programme.id, entryModeId: entryMode.id, entryLevel: 1, durationSemesters: 4 } })).id,
    programme_option: (await tx.programmeOption.create({ data: { tenantId, programmeId: programme.id, name: 'Sweep', sortOrder: 0 } })).id,
    programme_progression: (await tx.programmeProgression.create({ data: { tenantId, fromProgrammeId: programme.id, toProgrammeId: next.id } })).id,
    programme_change: (await tx.programmeChange.create({ data: { tenantId, programmeId: programme.id, kinds: ['CREATED'], ...facts, status: 'PLANNED', parts: {}, effectiveFrom: day } })).id,
    accreditation_record: (await tx.accreditationRecord.create({ data: { tenantId, programmeId: programme.id, regulator: 'nbte', decision: 'FULL', decidedOn: day, validFrom: day, recordedById: userId } })).id,
  });
  // Two courses and a proposed equivalence between them: its terms first, then what's to be decided (the database's order).
  const letters = tag.toUpperCase().replace(/\d/g, (d) => String.fromCharCode(71 + Number(d)));
  const course = { title: 'Sweep', creditUnits: 3, ownerId: rootId };
  const first = await tx.course.create({ data: { tenantId, code: `SW${letters} 101`, levelId: level.id, ...course } });
  const second = await tx.course.create({ data: { tenantId, code: `SW${letters} 102`, ...course } });
  const equivalence = await tx.courseEquivalence.create({ data: { tenantId, oneWay: false, appliesFrom: '2025/2026' } });
  const between = { tenantId, equivalenceId: equivalence.id };
  await tx.courseEquivalenceCourse.create({ data: { ...between, courseId: second.id, side: 'COUNTS_AS' } });
  Object.assign(rows, {
    course: first.id,
    course_tag_link: (await tx.courseTagLink.create({ data: { tenantId, courseId: first.id, tagId: courseTag.id } })).id,
    course_contact_hours: (await tx.courseContactHours.create({ data: { tenantId, courseId: first.id, component: 'THEORY', hours: '2', per: 'WEEK' } })).id,
    course_change: (await tx.courseChange.create({ data: { tenantId, courseId: first.id, kinds: ['CREATED'], code: first.code, ...course, status: 'ACTIVE', parts: {}, effectiveFrom: day } })).id,
    course_equivalence: equivalence.id,
    course_equivalence_course: (await tx.courseEquivalenceCourse.create({ data: { ...between, courseId: first.id, side: 'PASSED' } })).id,
    course_equivalence_programme: (await tx.courseEquivalenceProgramme.create({ data: { ...between, programmeId: programme.id } })).id,
    course_equivalence_decision: (await tx.courseEquivalenceDecision.create({ data: { ...between, kind: 'APPROVAL', reason: 'Sweep', proposedById: userId } })).id,
  });
  // Spec 0049: the calendar's types, a draft session with a semester, a window with an override for a unit and one for a
  // programme, and its history.
  const periodType = await tx.calendarPeriodType.upsert({ where: { tenantId_key: { tenantId, key: 'semester' } }, update: {}, create: { tenantId, key: 'semester', name: 'Semester', sortOrder: 0 } });
  const windowType = await tx.calendarWindowType.create({ data: { tenantId, key: `sw_${tag}`, name: 'Sweep window', sortOrder: 0 } });
  const session = await tx.academicSession.create({ data: { tenantId, name: '2040/2041', startDay: new Date('2040-09-01'), endDay: new Date('2041-08-31'), createdById: userId } });
  const window = await tx.calendarWindow.create({ data: { tenantId, sessionId: session.id, typeKey: windowType.key, opensAt: new Date('2040-10-01T00:00:00+01:00'), closesAt: new Date('2040-10-20T23:59:59+01:00'), createdById: userId } });
  const timesAndReason = { opensAt: new Date('2040-10-01T00:00:00+01:00'), closesAt: new Date('2040-10-25T23:59:59+01:00'), reason: 'Sweep', createdById: userId };
  Object.assign(rows, {
    calendar_period_type: periodType.id,
    calendar_window_type: windowType.id,
    academic_session: session.id,
    academic_period: (await tx.academicPeriod.create({ data: { tenantId, sessionId: session.id, typeKey: periodType.key, number: 1, name: 'First Semester', startDay: new Date('2040-09-01'), endDay: new Date('2041-01-31') } })).id,
    calendar_window: window.id,
    calendar_window_override: (await tx.calendarWindowOverride.create({ data: { tenantId, windowId: window.id, unitId: rootId, ...timesAndReason } })).id,
    calendar_window_change: (await tx.calendarWindowChange.create({ data: { tenantId, windowId: window.id, kind: 'CREATED', newOpensAt: window.opensAt, newClosesAt: window.closesAt, byId: userId } })).id,
  });
  // Spec 0049 PR B: a dry run, and its operation.
  const run = await tx.rolloverRun.create({ data: { tenantId, targetName: '2040/2041', targetSessionId: session.id, plan: {}, planDigest: '0'.repeat(64), startedById: userId } });
  Object.assign(rows, {
    rollover_run: run.id,
    rollover_operation: (await tx.rolloverOperation.create({ data: { tenantId, runId: run.id, position: 10, key: 'prepare' } })).id,
  });
  // Spec 0048: a draft curriculum with one of everything; a rule's course and an elective's group are the version's own.
  const curriculum = await tx.curriculumVersion.create({ data: { tenantId, programmeId: programme.id, label: '2025.1', cohort: '2025/2026', createdById: userId } });
  const inVersion = { tenantId, versionId: curriculum.id };
  const group = await tx.curriculumGroup.create({ data: { ...inVersion, key: 'a', name: 'Sweep group', level: 1, semester: 1, minCourses: 1, sortOrder: 0 } });
  const elective = await tx.curriculumEntry.create({ data: { ...inVersion, courseId: first.id, level: 1, semester: 1, kind: 'ELECTIVE', groupKey: 'a', sortOrder: 0 } });
  await tx.curriculumEntry.create({ data: { ...inVersion, courseId: second.id, level: 1, semester: 2, kind: 'COMPULSORY', sortOrder: 1 } });
  Object.assign(rows, {
    curriculum_version: curriculum.id,
    curriculum_group: group.id,
    curriculum_entry: elective.id,
    curriculum_rule: (await tx.curriculumRule.create({ data: { ...inVersion, courseId: second.id, kind: 'PREREQUISITE', condition: { kind: 'PASSED', courseId: first.id } } })).id,
    curriculum_requirement: (await tx.curriculumRequirement.create({ data: { ...inVersion, kind: 'PROJECT', level: 1, semester: 2, sortOrder: 0 } })).id,
  });
  // Spec 0048 PR B: the chain, and the version in review with a submission, a stage decided by someone else, and a
  // regulator's decision.
  const chain = await tx.approvalChain.create({ data: { tenantId, key: 'curriculum' } });
  await tx.curriculumVersion.update({ where: { id: curriculum.id }, data: { status: 'IN_REVIEW', submittedAt: new Date() } });
  const submission = await tx.curriculumSubmission.create({ data: { ...inVersion, number: 1, submittedById: userId, stages: [{ kind: 'OFFICE', key: 'department_head' }, { kind: 'OFFICE', key: 'dean' }] } });
  Object.assign(rows, {
    approval_chain: chain.id,
    approval_stage: (await tx.approvalStage.create({ data: { tenantId, chainId: chain.id, position: 0, holderKind: 'OFFICE', holderKey: 'department_head', enabled: true } })).id,
    curriculum_submission: submission.id,
    curriculum_decision: (await tx.curriculumDecision.create({ data: { tenantId, submissionId: submission.id, stage: 0, kind: 'APPROVED', decidedById: randomUUID() } })).id,
    curriculum_regulator_decision: (await tx.curriculumRegulatorDecision.create({ data: { ...inVersion, regulator: 'nuc', outcome: 'APPROVED', decidedOn: new Date('2026-01-15'), recordedById: userId } })).id,
  });
  // Spec 0048 D2a: a document on that decision, holding a file of its own (a held file stays while its link does).
  const held = await tx.fileObject.create({ data: { tenantId, bucketKey: `sweep/held/${tag}`, originalName: 'minutes.pdf', mime: 'application/pdf', sizeBytes: 1n, ownerType: 'curriculum_document', ownerId: curriculum.id }, select: { id: true } });
  rows.curriculum_document = (await tx.curriculumDocument.create({ data: { ...inVersion, decisionId: rows.curriculum_decision, fileId: held.id, position: 0 } })).id;
  // The import has a file of its own: an import is never deleted by the app (spec 0043 Q14), so its file stays with
  // it, and the shared file fixture above can still be deleted at the end.
  const file = await tx.fileObject.create({ data: { tenantId, bucketKey: `sweep/import/${tag}`, originalName: 'units.csv', mime: 'text/csv', sizeBytes: 1n, ownerType: 'import' }, select: { id: true } });
  const job = await tx.importJob.create({ data: { tenantId, importer: 'org.units', fileId: file.id, fileSha256: bytes(), createdBy: userId, expiresAt: soon() } });
  rows.import_job = job.id;
  rows.import_row = (await tx.importRow.create({ data: { tenantId, importId: job.id, sheet: 0, n: 1, cells: ['Sweep'] } })).id;
  // Spec 0050: a payment connection with a secret (the database takes nothing that isn't shaped as ciphertext), and how
  // messages are signed.
  const connection = await tx.integrationConnection.create({ data: { tenantId, provider: 'paystack', publicValues: { sweep: tag }, updatedById: userId } });
  Object.assign(rows, {
    integration_connection: connection.id,
    integration_secret: (await tx.integrationSecret.create({ data: { tenantId, connectionId: connection.id, field: 'secretKey', valueEnc: 'v2:1:not:a:secret', setById: userId, setAt: new Date() } })).id,
    messaging_identity: (await tx.messagingIdentity.create({ data: { tenantId, emailName: 'SHORT', updatedById: userId } })).id,
    letterhead_version: (await tx.letterheadVersion.create({ data: { tenantId, address: [tag], phones: [], updatedById: userId } })).id,
  });
  return rows;
}

let raw: pg.Client;
let shard: TenantShardClient;
let tables: string[] = [];
const fixtures: Record<string, Record<string, string>> = {};

/** Runs one statement in its own transaction under `tenantId` (or none), always rolled back. */
async function as(tenantId: string | null, sql: string, params: unknown[] = []): Promise<pg.QueryResult> {
  await raw.query('BEGIN');
  try {
    if (tenantId) await raw.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    return await raw.query(sql, params);
  } finally {
    await raw.query('ROLLBACK');
  }
}
/** The error message, or null if the statement succeeded. */
async function errorOf(tenantId: string | null, sql: string, params: unknown[] = []): Promise<string | null> {
  try {
    await as(tenantId, sql, params);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
const count = async (tenantId: string | null, t: string, where = 'TRUE', params: unknown[] = []) =>
  Number((await as(tenantId, `SELECT count(*)::int AS n FROM ${q(t)} WHERE ${where}`, params)).rows[0].n);
/** Identifiers come from pg_catalog, but are still validated before interpolation. */
const q = (ident: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(ident)) throw new Error(`unexpected identifier ${ident}`);
  return `"${ident}"`;
};
const priv = async (t: string, p: 'UPDATE' | 'DELETE' | 'INSERT') =>
  (await raw.query<{ ok: boolean }>(`SELECT has_table_privilege(current_user, $1, $2) AS ok`, [`public.${t}`, p])).rows[0]!.ok;
/** A non-key column the app role may UPDATE, if any (I4). */
const updatableColumn = async (t: string) =>
  (
    await raw.query<{ col: string }>(
      `SELECT column_name AS col FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name NOT IN ('id', 'tenant_id')
         AND has_column_privilege(current_user, 'public.' || $1, column_name, 'UPDATE')
       ORDER BY ordinal_position LIMIT 1`,
      [t],
    )
  ).rows[0]?.col;
const canUpdateTenantId = async (t: string) =>
  (await raw.query<{ ok: boolean }>(`SELECT has_column_privilege(current_user, $1, 'tenant_id', 'UPDATE') AS ok`, [`public.${t}`])).rows[0]!.ok;
/** The A fixture row as JSON with id and tenant_id replaced, for a generic INSERT copy (I7/I8). */
async function copyOf(t: string, tenantForCopy: string): Promise<string> {
  const res = await as(A, `SELECT to_jsonb(x) AS j FROM ${q(t)} x WHERE x.id = $1`, [fixtures[A]![t]]);
  const row = res.rows[0].j as Record<string, unknown>;
  return JSON.stringify({ ...row, id: randomUUID(), tenant_id: tenantForCopy });
}
const insertCopy = (t: string) => `INSERT INTO ${q(t)} SELECT (jsonb_populate_record(NULL::${q(t)}, $1::jsonb)).*`;

beforeAll(async () => {
  raw = new pg.Client({ connectionString: url, options: '-c TimeZone=UTC' });
  await raw.connect();
  shard = createTenantShardClient(url);
  tables = await discoverTenantTables(raw);
  fixtures[A] = await withTenantTx(shard, A, (tx) => buildFixtures(tx, A));
  fixtures[B] = await withTenantTx(shard, B, (tx) => buildFixtures(tx, B));
});

afterAll(async () => {
  // Delete what the app role may delete (children first). Append-only rows of these random,
  // non-existent tenants remain, with the rows they name (a grant or a staff record holds its account and role: spec
  // 0044); RLS hides them from every real tenant.
  const order = ['integration_secret', 'office_unit_type', 'session', 'mfa_factor', 'mfa_challenge', 'recovery_code', 'one_time_token', 'setting', 'import_row', 'import_mapping', 'file_object', 'sequence', 'user_account', 'role', 'org_unit'];
  for (const tenant of [A, B]) {
    await raw.query('BEGIN');
    await raw.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
    for (const t of order) {
      if (!(await priv(t, 'DELETE'))) continue;
      await raw.query('SAVEPOINT d');
      try {
        await raw.query(`DELETE FROM ${q(t)} WHERE id = $1`, [fixtures[tenant]?.[t]]);
      } catch (err) {
        // Still named by a row the app can't delete (a foreign-key or RESTRICT violation): it stays.
        if (!['23503', '23001'].includes((err as { code?: string }).code ?? '')) throw err;
        await raw.query('ROLLBACK TO SAVEPOINT d');
      }
    }
    await raw.query('COMMIT');
  }
  await raw.end();
  await shard.$disconnect();
});

describe('tenant isolation sweep (spec 0004)', () => {
  it('[I9] runs as the app role, which can neither bypass RLS nor act as superuser', async () => {
    const r = await raw.query<{ who: string; bypass: boolean; superuser: boolean }>(
      `SELECT current_user AS who, rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user`,
    );
    expect(r.rows[0]).toEqual({ who: 'univarse_app', bypass: false, superuser: false });
  });

  it('[I1] every discovered tenant table has a fixture, and every fixture is a real table', () => {
    expect(tables.length).toBeGreaterThanOrEqual(14);
    expect(Object.keys(fixtures[A]!).sort()).toEqual([...tables].sort());
  });

  it('[I2] each tenant sees its own fixture row in every table (the sweep is not vacuous)', async () => {
    for (const t of tables) {
      for (const tenant of [A, B]) {
        expect(await count(tenant, t, 'id = $1', [fixtures[tenant]![t]]), `${t} own row`).toBe(1);
      }
    }
  });

  it("[I3] reads: under A, none of B's rows are visible, filtered or not", async () => {
    for (const t of tables) {
      expect(await count(A, t, 'tenant_id = $1', [B]), `${t} filtered`).toBe(0);
      expect(await count(A, t, 'id = $1', [fixtures[B]![t]]), `${t} by id`).toBe(0);
      expect(await count(A, t, 'tenant_id <> $1', [A]), `${t} unfiltered`).toBe(0);
    }
  });

  it("[I4] updates: under A, an UPDATE aimed at B's rows changes nothing (or is refused by grants)", async () => {
    for (const t of tables) {
      const col = await updatableColumn(t);
      if (!col) {
        expect(await errorOf(A, `UPDATE ${q(t)} SET tenant_id = tenant_id WHERE tenant_id = $1`, [B]), `${t} append-only`).toMatch(PERMISSION_DENIED);
        continue;
      }
      const res = await as(A, `UPDATE ${q(t)} SET ${q(col)} = ${q(col)} WHERE tenant_id = $1 OR id = $2`, [B, fixtures[B]![t]]);
      expect(res.rowCount, `${t}.${col}`).toBe(0);
    }
  });

  it("[I5] moves: under A, re-pointing A's row to tenant B is refused (policy WITH CHECK, or grants)", async () => {
    for (const t of tables) {
      const err = await errorOf(A, `UPDATE ${q(t)} SET tenant_id = $1 WHERE id = $2`, [B, fixtures[A]![t]]);
      expect(err, t).toMatch((await canUpdateTenantId(t)) ? RLS_VIOLATION : PERMISSION_DENIED);
    }
  });

  it("[I6] deletes: under A, a DELETE aimed at B's rows removes nothing (or is refused by grants)", async () => {
    for (const t of tables) {
      if (!(await priv(t, 'DELETE'))) {
        expect(await errorOf(A, `DELETE FROM ${q(t)} WHERE tenant_id = $1`, [B]), `${t} append-only`).toMatch(PERMISSION_DENIED);
      } else {
        // Committed on purpose: if isolation failed, B's row would really be gone and the next assertion catches it.
        await raw.query('BEGIN');
        await raw.query(`SELECT set_config('app.tenant_id', $1, true)`, [A]);
        const res = await raw.query(`DELETE FROM ${q(t)} WHERE tenant_id = $1 OR id = $2`, [B, fixtures[B]![t]]);
        await raw.query('COMMIT');
        expect(res.rowCount, t).toBe(0);
      }
      expect(await count(B, t, 'id = $1', [fixtures[B]![t]]), `${t} B row still there`).toBe(1);
    }
  });

  it('[I7] inserts: under A, a row carrying tenant_id = B fails with the RLS violation', async () => {
    for (const t of tables) {
      expect(await priv(t, 'INSERT'), `${t} insertable`).toBe(true);
      expect(await errorOf(A, insertCopy(t), [await copyOf(t, B)]), t).toMatch(RLS_VIOLATION);
    }
  });

  it('[I8] no tenant context: nothing is visible and nothing can be inserted', async () => {
    for (const t of tables) {
      expect(await count(null, t), `${t} select`).toBe(0);
      expect(await errorOf(null, insertCopy(t), [await copyOf(t, A)]), `${t} insert`).toMatch(RLS_VIOLATION);
    }
  });
});
