// Spec 0048 (P2-S5 PR B), acceptance 6 to 10, through the API and the real database: the institution's chain, who decides a
// stage (offices through spec 0044's appointments, bodies through their chair or secretary), return, reject, resubmit and
// withdraw, publishing with its snapshot and code locks, a regulator's decision, and the desk. T48's rules are held by the
// use case and by the database, both tested.
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { forTenant } from '@univarse/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileStorage } from '../files/file-storage.js';
import {
  app,
  appShard,
  call,
  db,
  enableProduct,
  institution,
  key,
  ok,
  person,
  refused,
  signIn,
  staff,
  startCatalogueTests,
  stopCatalogueTests,
  today,
  unit,
  type Inst,
  type Res,
} from '../../testing/catalogue-harness.js';

type Body = Record<string, unknown>;

let n = 100;
const letters = () => Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join('');
const course = async (i: Inst, owner: string | undefined) =>
  ok(await call(i.host, 'POST', '/api/v1/courses', { cookie: i.admin, headers: key(), body: { code: `${letters()} ${String(++n)}`, title: `Course ${String(n)}`, creditUnits: 3, ownerId: owner } }), 201)
    .body as { id: string; code: string; title: string };
const programme = async (i: Inst, owner: string | undefined, code: string | null = null) =>
  ok(
    await call(i.host, 'POST', '/api/v1/programmes', {
      cookie: i.admin,
      headers: key(),
      body: { name: `Programme ${randomBytes(3).toString('hex')}`, qualificationId: i.qualifications.get('bsc'), studyMode: 'FULL_TIME', ownerId: owner, normalSemesters: 8, ...(code ? { code } : {}) },
    }),
    201,
  ).body.id as string;
const read = (i: Inst, path: string, cookie: string) => call(i.host, 'GET', `/api/v1/${path}`, { cookie });
const versionOf = async (i: Inst, id: string) => (await db(i).curriculumVersion.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
/** A write at the version's present version; the three decisions take a JSON body, `{}` at the least. */
const act = async (i: Inst, id: string, what: string, cookie: string, body?: Body): Promise<Res> => {
  const sent = body ?? (['approve', 'return', 'reject'].includes(what) ? {} : undefined);
  return call(i.host, 'POST', `/api/v1/curricula/${id}/${what}`, { cookie, ...(sent ? { body: sent } : {}), headers: { 'if-match': `"v${String(await versionOf(i, id))}"` } });
};

/** A staff member in `unitId`, appointed to the office of `officeKey` there, signed in and stepped up. */
async function holder(i: Inst, officeKey: string, unitId: string | undefined, extra: Body = {}) {
  const s = await staff(i, unitId ?? '');
  const { id: officeId } = await db(i).office.findFirstOrThrow({ where: { key: officeKey }, select: { id: true } });
  const appointment = ok(await call(i.host, 'POST', '/api/v1/appointments', { cookie: i.admin, headers: key(), body: { officeId, staffId: s.id, unitId, startsOn: today(), reason: 'Appointed', ...extra } }), 201).body.id as string;
  return { ...s, appointment, session: await signIn(i, s.userId, s.username) };
}

let uni: Inst;
let other: Inst;
let hod: Awaited<ReturnType<typeof holder>>;
let dean: Awaited<ReturnType<typeof holder>>;
let hodPhy: Awaited<ReturnType<typeof holder>>;
let secretary: { id: string; session: string; userId: string };
let preparer: { id: string; session: string };
let registrar: { id: string; session: string };
let prog: string;
let courses: { id: string; code: string; title: string }[];

/** A version of `prog` with one course in it, ready to submit. */
async function draft(cohort: string, programmeId = prog, cookie = preparer.session): Promise<string> {
  const id = ok(await call(uni.host, 'POST', '/api/v1/curricula', { cookie, headers: key(), body: { programmeId, cohort, label: `${cohort.slice(0, 4)}.${randomBytes(2).toString('hex')}` } }), 201).body.id as string;
  ok(
    await call(uni.host, 'PUT', `/api/v1/curricula/${id}/contents`, {
      cookie,
      headers: { 'if-match': `"v${String(await versionOf(uni, id))}"` },
      body: { entries: courses.map((c, k) => ({ courseId: c.id, level: 1, period: { semester: (k % 2) + 1 }, kind: 'COMPULSORY', group: null })), groups: [], rules: [], requirements: [] },
    }),
  );
  return id;
}
const stagesOf = (r: Res) => (r.body.review.stages as { key: string; state: string; vacant: boolean }[]).map((s) => [s.key, s.state, s.vacant]);

beforeAll(async () => {
  await startCatalogueTests('cur-');
  [uni, other] = [await institution('university'), await institution('university')];
  await enableProduct(uni, 'academics');
  await enableProduct(other, 'academics');
  [hod, dean, hodPhy] = [await holder(uni, 'department_head', uni.units.csc), await holder(uni, 'dean', uni.units.sci), await holder(uni, 'department_head', uni.units.phy)];
  registrar = await person(uni, 'REGISTRAR');
  // Senate's secretary: a staff member with the Registrar's role, recorded as Senate's secretary.
  const sec = await staff(uni, uni.units.reg ?? '');
  await db(uni).roleAssignment.create({ data: { tenantId: uni.id, userId: sec.userId, roleId: uni.roles.get('REGISTRAR') ?? '', scopeType: 'INSTITUTION' } });
  const senate = await db(uni).governanceBody.findFirstOrThrow({ where: { function: 'academic_governing_body' }, select: { id: true } });
  ok(await call(uni.host, 'POST', `/api/v1/governance-bodies/${senate.id}/members`, { cookie: uni.admin, headers: key(), body: { staffId: sec.id, position: 'SECRETARY', startsOn: today() } }), 201);
  secretary = { id: sec.id, userId: sec.userId, session: await signIn(uni, sec.userId, sec.username) };
  prog = await programme(uni, uni.units.csc, `CS${letters()}`);
  // The preparer: the programme's coordinator (prepare, and nothing to decide).
  const p = await person(uni, null);
  await db(uni).roleAssignment.create({ data: { tenantId: uni.id, userId: p.id, roleId: uni.roles.get('PROGRAMME_COORDINATOR') ?? '', scopeType: 'PROGRAMME', scopeId: prog } });
  preparer = p;
  courses = [await course(uni, uni.units.csc), await course(uni, uni.units.csc)];
}, 300_000);
afterAll(stopCatalogueTests, 120_000);

describe('[S5 PR B] the chain (Q16)', () => {
  it('is projected with Senate off for a university, and a change applies only to later submissions', async () => {
    const chain = ok(await read(uni, 'curriculum/chain', registrar.session)).body;
    expect(chain.stages.map((s: { holder: { key: string }; enabled: boolean }) => [s.holder.key, s.enabled])).toEqual([
      ['department_head', true],
      ['dean', true],
      ['academic_governing_body', false],
    ]);
    const before = await draft('2025/2026');
    ok(await act(uni, before, 'submit', preparer.session));
    // Senate on: refused without a stage on, then saved.
    const put = (stages: Body[], v: number) => call(uni.host, 'PUT', '/api/v1/curriculum/chain', { cookie: registrar.session, body: { stages }, headers: { 'if-match': `"v${String(v)}"` } });
    const on = (key: string, kind = 'OFFICE', enabled = true) => ({ holder: { kind, key }, enabled });
    refused(await put([on('dean', 'OFFICE', false)], chain.version as number), 422, 'curriculum.chain.none_on');
    refused(await put([on('provost')], chain.version as number), 422, 'curriculum.chain.office_unknown');
    refused(await call(uni.host, 'PUT', '/api/v1/curriculum/chain', { cookie: hod.session, body: { stages: [on('dean')] }, headers: { 'if-match': '"v0"' } }), 403, 'auth.forbidden');
    const saved = ok(await put([on('department_head'), on('dean'), on('academic_governing_body', 'BODY')], chain.version as number)).body;
    expect(saved.stages.map((s: { enabled: boolean }) => s.enabled)).toEqual([true, true, true]);
    // The submission made before keeps its two stages; the next has three.
    expect(stagesOf(ok(await read(uni, `curricula/${before}`, preparer.session))).length).toBe(2);
    const after = await draft('2026/2027');
    expect(stagesOf(ok(await act(uni, after, 'submit', preparer.session))).length).toBe(3);
  });

  it('is projected on for a polytechnic’s Academic Board', async () => {
    const poly = await institution('polytechnic');
    await enableProduct(poly, 'academics');
    const r = await person(poly, 'REGISTRAR');
    expect(ok(await read(poly, 'curriculum/chain', r.session)).body.stages.map((s: { enabled: boolean }) => s.enabled)).toEqual([true, true, true]);
  });
});

describe('[S5 PR B] who decides, and the decisions (Q17, Q18, T48)', () => {
  it('goes through the department’s HOD and the faculty’s Dean to approved; refuses anyone else', async () => {
    const id = await draft('2027/2028');
    const sent = ok(await act(uni, id, 'submit', preparer.session)).body;
    expect([sent.status, sent.can.withdraw, sent.can.decide]).toEqual(['IN_REVIEW', true, false]);
    // Another department's HOD can't even see it; the Dean and the Registry may see it, but it isn't their stage yet.
    refused(await act(uni, id, 'approve', hodPhy.session), 404, 'resource.not_found');
    refused(await act(uni, id, 'approve', registrar.session), 422, 'curriculum.stage_not_yours');
    const first = ok(await act(uni, id, 'approve', hod.session, { comment: 'Fine by the department.' })).body;
    expect(stagesOf({ body: first } as Res)).toEqual([
      ['department_head', 'APPROVED', false],
      ['dean', 'WAITING', false],
      ['academic_governing_body', 'PENDING', false],
    ]);
    refused(await act(uni, id, 'approve', hod.session), 422, 'curriculum.stage_not_yours');
    ok(await act(uni, id, 'approve', dean.session));
    // Senate: its secretary records the body's decision, with the day it met.
    refused(await act(uni, id, 'approve', secretary.session), 422, 'curriculum.body_day_required');
    const done = ok(await act(uni, id, 'approve', secretary.session, { bodyDecidedOn: today(), bodyReference: 'SEN/2026/12' })).body;
    expect([done.status, done.review.status, done.review.stages[2].decision.bodyReference]).toEqual(['APPROVED', 'APPROVED', 'SEN/2026/12']);
    const audit = await db(uni).auditEvent.findMany({ where: { entityId: id }, select: { action: true }, orderBy: { seq: 'asc' } });
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['curriculum.version.submitted', 'curriculum.stage.approved']));
  });

  it('never lets the submitter decide, nor one person decide two stages, through the API or the database', async () => {
    // The HOD submits the department's own: they hold the first stage and still can't decide it.
    const mine = await draft('2028/2029', prog, hod.session);
    ok(await act(uni, mine, 'submit', hod.session));
    refused(await act(uni, mine, 'approve', hod.session), 422, 'curriculum.own_submission');
    // The database refuses it on its own, and a second stage by the same person.
    const app = forTenant(appShard, uni.id);
    const sub = await db(uni).curriculumSubmission.findFirstOrThrow({ where: { versionId: mine, status: 'OPEN' }, select: { id: true } });
    await expect(app.curriculumDecision.create({ data: { tenantId: uni.id, submissionId: sub.id, stage: 0, kind: 'APPROVED', decidedById: hod.userId } })).rejects.toThrow(/nobody decides a stage of a submission they made/);
    await app.curriculumDecision.create({ data: { tenantId: uni.id, submissionId: sub.id, stage: 0, kind: 'APPROVED', decidedById: dean.userId } });
    await app.curriculumSubmission.update({ where: { id: sub.id }, data: { stage: 1 } });
    await expect(app.curriculumDecision.create({ data: { tenantId: uni.id, submissionId: sub.id, stage: 1, kind: 'APPROVED', decidedById: dean.userId } })).rejects.toThrow(/Unique constraint|curriculum_decision_tenant_id_submission_id_decided_by_id_key/);
    await expect(app.curriculumDecision.create({ data: { tenantId: uni.id, submissionId: sub.id, stage: 2, kind: 'APPROVED', decidedById: secretary.userId } })).rejects.toThrow(/only the stage that's waiting/);
    await expect(app.curriculumDecision.updateMany({ where: { submissionId: sub.id }, data: { comment: 'Changed' } })).rejects.toThrow(/permission denied/);
  });

  it('returns for correction, restarts at the first stage when resubmitted, rejects, and withdraws', async () => {
    const id = await draft('2029/2030');
    ok(await act(uni, id, 'submit', preparer.session));
    ok(await act(uni, id, 'approve', hod.session));
    refused(await act(uni, id, 'return', dean.session, {}), 400, 'request.invalid');
    const back = ok(await act(uni, id, 'return', dean.session, { comment: 'Add the project course.' })).body;
    expect([back.status, back.can.edit, back.review.stages[1].decision.comment]).toEqual(['RETURNED', true, 'Add the project course.']);
    const again = ok(await act(uni, id, 'submit', preparer.session)).body;
    expect([again.review.number, again.review.stages[0].state]).toEqual([2, 'WAITING']);
    const no = ok(await act(uni, id, 'reject', hod.session, { comment: 'Superseded by the new structure.' })).body;
    expect([no.status, no.can.edit, no.can.copy]).toEqual(['REJECTED', false, true]);
    // Withdrawn by its submitter only, back to a draft.
    const w = await draft('2030/2031');
    ok(await act(uni, w, 'submit', preparer.session));
    refused(await act(uni, w, 'withdraw', hod.session), 422, 'curriculum.not_submitter');
    expect(ok(await act(uni, w, 'withdraw', preparer.session)).body.status).toBe('DRAFT');
  });

  it('lets an acting HOD decide while the HOD is away, and not the HOD meanwhile (spec 0044 Q11)', async () => {
    const away = await holder(uni, 'department_head', uni.units.eng);
    const leave = await db(uni).employmentStatus.findFirstOrThrow({ where: { key: 'on_leave' }, select: { id: true } });
    const { version } = await db(uni).staffProfile.findUniqueOrThrow({ where: { id: away.id }, select: { version: true } });
    ok(await call(uni.host, 'PATCH', `/api/v1/staff/${away.id}`, { cookie: uni.admin, body: { statusId: leave.id, reason: 'Annual leave' }, headers: { 'if-match': `"v${String(version)}"` } }));
    const acting = await holder(uni, 'department_head', uni.units.eng, { acting: true, coversAppointmentId: away.appointment });
    const english = await programme(uni, uni.units.eng);
    const coordinator = await person(uni, null);
    await db(uni).roleAssignment.create({ data: { tenantId: uni.id, userId: coordinator.id, roleId: uni.roles.get('PROGRAMME_COORDINATOR') ?? '', scopeType: 'PROGRAMME', scopeId: english } });
    const id = await draft('2026/2027', english, coordinator.session);
    ok(await act(uni, id, 'submit', coordinator.session));
    // Away and covered, their grant is paused: they hold no decide permission at all.
    refused(await act(uni, id, 'approve', away.session), 403, 'auth.forbidden');
    const r = ok(await act(uni, id, 'approve', acting.session)).body;
    expect([r.review.stages[0].state, r.review.stages[0].decision.decidedBy.id]).toEqual(['APPROVED', acting.userId]);
  });

  it('waits at a stage nobody holds, and shows it on the desk to those who make appointments', async () => {
    // A department of its own, where nobody is appointed HOD.
    const history = await unit(uni, uni.units.arts ?? '', 'department', 'History', `H${letters()}`);
    const p = await person(uni, 'HOD', history);
    const id = await draft('2025/2026', await programme(uni, history), p.session);
    const sent = ok(await act(uni, id, 'submit', p.session)).body;
    expect(sent.review.stages[0].vacant).toBe(true);
    const desk = ok(await read(uni, 'curriculum/desk', uni.admin)).body;
    expect(desk.vacant.items.map((x: { id: string }) => x.id)).toContain(id);
    expect(desk.toPublish).toBeNull();
  });

  it('refuses a submission whose checks fail', async () => {
    const empty = ok(await call(uni.host, 'POST', '/api/v1/curricula', { cookie: preparer.session, headers: key(), body: { programmeId: prog, cohort: '2031/2032' } }), 201).body.id as string;
    const r = await act(uni, empty, 'submit', preparer.session);
    refused(r, 422, 'curriculum.not_ready');
    expect(r.body.errors.map((e: { code: string }) => e.code)).toContain('curriculum.check.empty');
  });
});

describe('[S5 PR B] publishing and the regulator (Q19, Q20)', () => {
  async function approved(cohort: string): Promise<string> {
    const id = await draft(cohort);
    ok(await act(uni, id, 'submit', preparer.session));
    ok(await act(uni, id, 'approve', hod.session));
    ok(await act(uni, id, 'approve', dean.session));
    const rest = (await db(uni).curriculumVersion.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
    if (rest !== 'APPROVED') ok(await act(uni, id, 'approve', secretary.session, { bodyDecidedOn: today() }));
    return id;
  }

  it('publishes an approved version, keeping its courses and locking their codes and the programme’s', async () => {
    const id = await approved('2032/2033');
    // The Registry doesn't see a draft (Q22); one in review it sees, and can't publish yet.
    const inReview = await draft('2033/2034');
    refused(await act(uni, inReview, 'publish', registrar.session), 404, 'resource.not_found');
    ok(await act(uni, inReview, 'submit', preparer.session));
    refused(await act(uni, inReview, 'publish', registrar.session), 409, 'curriculum.not_approved');
    refused(await act(uni, id, 'publish', hod.session), 403, 'auth.forbidden');
    const pub = ok(await act(uni, id, 'publish', registrar.session)).body;
    expect([pub.status, pub.can.publish, pub.entries[0].course.title]).toEqual(['PUBLISHED', false, courses[0]!.title]);
    const locked = await db(uni).course.findMany({ where: { id: { in: courses.map((c) => c.id) } }, select: { codeLockedAt: true } });
    expect(locked.every((c) => c.codeLockedAt !== null)).toBe(true);
    expect((await db(uni).programme.findUniqueOrThrow({ where: { id: prog }, select: { codeLockedAt: true } })).codeLockedAt).not.toBeNull();
    // A later catalogue change doesn't show on what was published.
    await db(uni).course.update({ where: { id: courses[0]!.id }, data: { title: 'Renamed later' }, select: { id: true } });
    expect(ok(await read(uni, `curricula/${id}`, hod.session)).body.entries[0].course.title).toBe(courses[0]!.title);
    // A second approved version for the same cohort waits: it can't be published beside the first.
    const twin = await approved('2032/2033');
    refused(await act(uni, twin, 'publish', registrar.session), 409, 'curriculum.cohort_published');
  });

  it('needs a fresh step-up to publish', async () => {
    const id = await approved('2034/2035');
    const stale = await person(uni, 'REGISTRAR', undefined, false);
    refused(await act(uni, id, 'publish', stale.session), 428, 'auth.step_up_required');
  });

  it('records a regulator’s decision on its own, for the qualification’s regulators only', async () => {
    const id = await approved('2035/2036');
    const record = (body: Body) => call(uni.host, 'POST', `/api/v1/curricula/${id}/regulator-decisions`, { cookie: registrar.session, body });
    refused(await record({ regulator: 'nbte', outcome: 'APPROVED', decidedOn: today() }), 422, 'curriculum.regulator_unknown');
    refused(await record({ regulator: 'nuc', outcome: 'APPROVED_WITH_CONDITIONS', decidedOn: today() }), 422, 'curriculum.regulator_conditions');
    const r = ok(await record({ regulator: 'nuc', outcome: 'APPROVED', decidedOn: today(), reference: 'NUC/ACC/2026/7' }), 201).body;
    expect([r.status, r.regulatorDecisions[0].regulator, r.regulatorDecisions[0].reference]).toEqual(['APPROVED', 'nuc', 'NUC/ACC/2026/7']);
    // Never on a version that wasn't submitted: someone who may both prepare it and record regulators is refused.
    const k = `R_${randomBytes(3).toString('hex').toUpperCase()}`;
    const role = await db(uni).role.create({ data: { tenantId: uni.id, key: k, name: k, permissions: ['curriculum.version.view', 'curriculum.version.prepare', 'curriculum.regulator.record'], grantableAt: ['INSTITUTION'] }, select: { id: true } });
    uni.roles.set(k, role.id);
    const both = await person(uni, k);
    const fresh = await draft('2036/2037', prog, both.session);
    refused(await call(uni.host, 'POST', `/api/v1/curricula/${fresh}/regulator-decisions`, { cookie: both.session, body: { regulator: 'nuc', outcome: 'APPROVED', decidedOn: today() } }), 409, 'curriculum.not_submitted');
  });
});

describe('[S5 PR B] the desk, another institution and Academics off (Q26)', () => {
  it('shows each person what waits on them, and nothing across institutions', async () => {
    const id = await draft('2037/2038');
    ok(await act(uni, id, 'submit', preparer.session));
    const mine = ok(await read(uni, 'curriculum/desk', hod.session)).body;
    expect([mine.toDecide.items.map((x: { id: string }) => x.id).includes(id), mine.toPublish, mine.vacant]).toEqual([true, null, null]);
    expect(ok(await read(uni, 'curriculum/desk', dean.session)).body.toDecide.items.map((x: { id: string }) => x.id)).not.toContain(id);
    const theirs = await person(other, 'REGISTRAR');
    refused(await act(uni, id, 'approve', theirs.session), 401, 'auth.unauthenticated');
    expect(ok(await read(other, 'curriculum/desk', theirs.session)).body.toPublish.count).toBe(0);
  });
});

describe('[S5 D2a] documents on decisions (B1, Q18, Q20)', () => {
  const keys: string[] = [];
  afterAll(async () => {
    const storage = app.get(FileStorage);
    for (const k of keys) await storage.remove(storage.clean, k);
  });
  /** A PDF the person uploaded, as the scanner leaves it: clean, its bytes in the clean bucket with their hash. */
  async function cleanFile(userId: string, name = 'minutes.pdf'): Promise<string> {
    const storage = app.get(FileStorage);
    const bytes = Buffer.from(`%PDF-1.4\n% ${randomBytes(8).toString('hex')}\n%%EOF\n`);
    const id = randomUUID();
    const k = `tenants/${uni.id}/c/${id}/${randomUUID()}`;
    await storage.put(storage.clean, k, bytes, 'application/pdf');
    keys.push(k);
    await db(uni).fileObject.create({
      data: { id, tenantId: uni.id, bucketKey: k, cleanKey: k, originalName: name, mime: 'application/pdf', sizeBytes: BigInt(bytes.length), state: 'CLEAN', sha256: createHash('sha256').update(bytes).digest(), detectedType: 'application/pdf', uploadedById: userId },
    });
    return id;
  }
  const raw = (cookie: string, path: string) => app.getHttpAdapter().getInstance().inject({ method: 'GET', url: `/api/v1/${path}`, headers: { host: uni.host, cookie } });

  it('holds a decision’s documents for ever: the decider’s own clean files, shown and read by the review, never deleted', async () => {
    const id = await draft('2034/2035');
    ok(await act(uni, id, 'submit', preparer.session));
    const mine = await cleanFile(hod.userId, 'Department minutes.pdf');
    const theirs = await cleanFile(dean.userId);
    const scanning = await cleanFile(hod.userId);
    await db(uni).fileObject.update({ where: { id: scanning }, data: { state: 'SCANNING' } });
    // Someone else's file, or one not clean yet: refused, and nothing is decided.
    refused(await act(uni, id, 'approve', hod.session, { documents: [theirs] }), 422, 'file.not_holdable');
    refused(await act(uni, id, 'approve', hod.session, { documents: [mine, scanning] }), 422, 'file.not_holdable');
    expect(await db(uni).fileObject.count({ where: { id: mine, ownerType: null } })).toBe(1);
    const memo = await cleanFile(hod.userId, 'Memo.pdf');
    const decided = ok(await act(uni, id, 'approve', hod.session, { documents: [mine, memo] })).body;
    expect(decided.review.stages[0].decision.documents).toEqual([
      { id: mine, name: 'Department minutes.pdf' },
      { id: memo, name: 'Memo.pdf' },
    ]);
    // Each file's own history shows its hold, by the version.
    for (const f of [mine, memo]) {
      const held = await db(uni).auditEvent.findMany({ where: { entityId: f, action: 'files.held' }, select: { after: true } });
      expect(held.map((e) => e.after)).toEqual([{ ownerType: 'curriculum_document', ownerId: id }]);
    }
    // Held once: it can't go on another decision.
    refused(await act(uni, id, 'approve', dean.session, { documents: [mine] }), 422, 'file.not_holdable');
    // The Dean, a reviewer, reads it: the bytes are the file's.
    const read = await raw(dean.session, `curricula/${id}/documents/${mine}`);
    expect([read.statusCode, read.headers['content-type'], read.body.startsWith('%PDF-1.4')]).toEqual([200, 'application/pdf', true]);
    // The HOD no longer lists it among their documents, and can't delete it.
    const listed = ok(await call(uni.host, 'GET', '/api/v1/files', { cookie: hod.session })).body.data as { id: string }[];
    expect(listed.map((f) => f.id)).not.toContain(mine);
    refused(await call(uni.host, 'DELETE', `/api/v1/files/${mine}`, { cookie: hod.session }), 409, 'file.held');
    // Out of scope (another department's HOD), a file not on this version, another institution: 404 each.
    expect((await raw(hodPhy.session, `curricula/${id}/documents/${mine}`)).statusCode).toBe(404);
    expect((await raw(dean.session, `curricula/${id}/documents/${theirs}`)).statusCode).toBe(404);
    const elsewhere = await person(other, 'REGISTRAR');
    expect((await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: `/api/v1/curricula/${id}/documents/${mine}`, headers: { host: other.host, cookie: elsewhere.session } })).statusCode).toBe(404);
    // The database keeps the link: the app's role can't change or remove it.
    const link = await db(uni).curriculumDocument.findFirstOrThrow({ where: { fileId: mine }, select: { id: true } });
    await expect(forTenant(appShard, uni.id).curriculumDocument.delete({ where: { id: link.id } })).rejects.toThrow(/permission denied/);
    await expect(forTenant(appShard, uni.id).curriculumDocument.update({ where: { id: link.id }, data: { position: 1 } })).rejects.toThrow(/permission denied/);
  });

  it('a regulator’s decision carries its document; a reader of the published version sees no names, comments or documents', async () => {
    const id = await approvedFor('2035/2036');
    const letter = await cleanFile(registrar.id, 'NUC letter.pdf');
    const recorded = ok(await call(uni.host, 'POST', `/api/v1/curricula/${id}/regulator-decisions`, { cookie: registrar.session, body: { regulator: 'nuc', outcome: 'APPROVED', decidedOn: today(), documents: [letter] } }), 201).body;
    expect(recorded.regulators).toEqual([{ key: 'nuc', name: 'National Universities Commission' }]);
    expect(recorded.regulatorDecisions[0].documents).toEqual([{ id: letter, name: 'NUC letter.pdf' }]);
    ok(await act(uni, id, 'publish', registrar.session));
    const lecturer = await person(uni, 'LECTURER', uni.units.csc);
    const seen = ok(await read(uni, `curricula/${id}`, lecturer.session)).body;
    expect([seen.status, seen.regulatorDecisions[0].documents, seen.review.stages[0].decision.comment]).toEqual(['PUBLISHED', [], null]);
    expect((await raw(lecturer.session, `curricula/${id}/documents/${letter}`)).statusCode).toBe(404);
    expect((await raw(registrar.session, `curricula/${id}/documents/${letter}`)).statusCode).toBe(200);
  });

  async function approvedFor(cohort: string): Promise<string> {
    const id = await draft(cohort);
    ok(await act(uni, id, 'submit', preparer.session));
    ok(await act(uni, id, 'approve', hod.session, { comment: 'Fine.' }));
    ok(await act(uni, id, 'approve', dean.session));
    const rest = (await db(uni).curriculumVersion.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
    if (rest !== 'APPROVED') ok(await act(uni, id, 'approve', secretary.session, { bodyDecidedOn: today() }));
    return id;
  }
});
