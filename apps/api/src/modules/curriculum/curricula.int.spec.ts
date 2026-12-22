// Spec 0048 (P2-S5 PR A), acceptance 1, 2, 4 and 5, through the API and the real database: versions, their contents, copies
// and what changed, deletion, and the database's own guards against the app's role. Every route also answers for another
// institution (404), for someone without the permission (403 or 404), and with Academics off (404).
import { randomBytes, randomInt } from 'node:crypto';
import { forTenant } from '@univarse/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appShard, call, db, enableProduct, institution, key, ok, person, refused, startCatalogueTests, stopCatalogueTests, type Inst } from '../../testing/catalogue-harness.js';

type Body = Record<string, unknown>;
type Person = Awaited<ReturnType<typeof person>>;

let n = 100;
const letters = () => Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join('');
const course = async (i: Inst, units = 3) =>
  ok(await call(i.host, 'POST', '/api/v1/courses', { cookie: i.admin, headers: key(), body: { code: `${letters()} ${String(++n)}`, title: `Course ${String(n)}`, creditUnits: units, ownerId: i.units.csc } }), 201)
    .body as { id: string; code: string; title: string };
const programme = async (i: Inst, ownerId: string | undefined) =>
  ok(
    await call(i.host, 'POST', '/api/v1/programmes', {
      cookie: i.admin,
      headers: key(),
      body: { name: `Programme ${randomBytes(3).toString('hex')}`, qualificationId: i.qualifications.get('bsc'), studyMode: 'FULL_TIME', ownerId, normalSemesters: 8 },
    }),
    201,
  ).body.id as string;

const read = (i: Inst, path: string, cookie: string) => call(i.host, 'GET', `/api/v1/${path}`, { cookie });
const create = (i: Inst, cookie: string, body: Body, headers = key()) => call(i.host, 'POST', '/api/v1/curricula', { cookie, headers, body });
const versionOf = async (i: Inst, id: string) => (await db(i).curriculumVersion.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
const ifMatch = async (i: Inst, id: string) => ({ 'if-match': `"v${String(await versionOf(i, id))}"` });
const put = async (i: Inst, id: string, cookie: string, body: Body) => call(i.host, 'PUT', `/api/v1/curricula/${id}/contents`, { cookie, body, headers: await ifMatch(i, id) });
const patch = async (i: Inst, id: string, cookie: string, body: Body) => call(i.host, 'PATCH', `/api/v1/curricula/${id}`, { cookie, body, headers: await ifMatch(i, id) });
const remove = async (i: Inst, id: string, cookie: string) => call(i.host, 'DELETE', `/api/v1/curricula/${id}`, { cookie, headers: await ifMatch(i, id) });

const sem = (semester: number) => ({ semester });
const contents = (over: Body = {}): Body => ({ entries: [], groups: [], rules: [], requirements: [], ...over });
const entry = (courseId: string, level: number, period: Body, kind = 'COMPULSORY', group: string | null = null) => ({ courseId, level, period, kind, group });
const group = (k: string, level: number, period: Body, bounds: Body) => ({ key: k, name: `Group ${k}`, level, period, minCourses: null, maxCourses: null, minUnits: null, maxUnits: null, ...bounds });
const passed = (courseId: string) => ({ kind: 'PASSED', courseId });

/** Q5: moved along as PR B will, by the tables' owner (the triggers still decide each move). */
async function advance(i: Inst, id: string, to: 'IN_REVIEW' | 'APPROVED' | 'PUBLISHED'): Promise<void> {
  const data = to === 'IN_REVIEW' ? { status: to, submittedAt: new Date() } : to === 'PUBLISHED' ? { status: to, publishedAt: new Date() } : { status: to };
  await db(i).curriculumVersion.update({ where: { id }, data, select: { id: true } });
}
async function published(i: Inst, cookie: string, programmeId: string, cohort: string, label: string): Promise<string> {
  const id = ok(await create(i, cookie, { programmeId, cohort, label }), 201).body.id as string;
  for (const to of ['IN_REVIEW', 'APPROVED', 'PUBLISHED'] as const) await advance(i, id, to);
  return id;
}
/** The app's own role, as the API connects: the database's guards answer it. */
const asApp = (i: Inst) => forTenant(appShard, i.id);
const refusedByDb = async (p: Promise<unknown>, pattern: RegExp) => expect(p).rejects.toThrow(pattern);

let uni: Inst;
let other: Inst;
let off: Inst;
let hod: Person;
let hod2: Person;
let hodPhy: Person;
let registrar: Person;
let lecturer: Person;
let prog: string;
let progPhy: string;
let c: { id: string; code: string; title: string }[];

beforeAll(async () => {
  await startCatalogueTests('cur-');
  [uni, other, off] = [await institution('university'), await institution('university'), await institution('university')];
  await enableProduct(uni, 'academics');
  await enableProduct(other, 'academics');
  [hod, hod2, hodPhy, registrar, lecturer] = [
    await person(uni, 'HOD', uni.units.csc),
    await person(uni, 'HOD', uni.units.csc),
    await person(uni, 'HOD', uni.units.phy),
    await person(uni, 'REGISTRAR'),
    await person(uni, 'LECTURER', uni.units.csc),
  ];
  prog = await programme(uni, uni.units.csc);
  progPhy = await programme(uni, uni.units.phy);
  c = [];
  for (let k = 0; k < 7; k += 1) c.push(await course(uni, k === 6 ? 2 : 3));
}, 300_000);
afterAll(stopCatalogueTests, 120_000);

describe('[S5 PR A] versions (Q3 to Q5, Q22)', () => {
  it('starts a draft, labels it, answers a replay, and shows it only to those who may prepare it', async () => {
    const headers = key();
    const first = ok(await create(uni, hod.session, { programmeId: prog, cohort: '2025/2026' }, headers), 201).body;
    expect(first).toMatchObject({ label: '2025.1', cohort: '2025/2026', status: 'DRAFT', current: false, copiedFrom: null, can: { edit: true, delete: true, copy: true } });
    expect(first.levels.length).toBeGreaterThanOrEqual(4);
    expect(first.checks.errors.map((p: { code: string }) => p.code)).toContain('curriculum.check.empty');
    // The same request again answers with the same draft; the same key from someone else is refused.
    const again = ok(await create(uni, hod.session, { programmeId: prog, cohort: '2025/2026' }, headers), 201);
    expect([again.body.id, again.headers['idempotent-replayed']]).toEqual([first.id, 'true']);
    refused(await create(uni, hod2.session, { programmeId: prog, cohort: '2025/2026' }, headers), 409, 'curriculum.key_reused');
    // The next label for the cohort's year; a label taken, malformed, or a cohort that isn't one.
    expect(ok(await create(uni, hod2.session, { programmeId: prog, cohort: '2025/2026' }), 201).body.label).toBe('2025.2');
    refused(await create(uni, hod.session, { programmeId: prog, cohort: '2026/2027', label: '2025.1' }), 409, 'curriculum.label_taken');
    refused(await create(uni, hod.session, { programmeId: prog, cohort: '2026/2027', label: 'a b' }), 422, 'curriculum.label_invalid');
    refused(await create(uni, hod.session, { programmeId: prog, cohort: '2025/2027' }), 422, 'curriculum.cohort_invalid');
    // Only for programmes in scope; never without the permission.
    refused(await create(uni, hodPhy.session, { programmeId: prog, cohort: '2025/2026' }), 404, 'curriculum.programme_not_found');
    refused(await create(uni, lecturer.session, { programmeId: prog, cohort: '2025/2026' }), 403, 'auth.forbidden');
    refused(await create(uni, hod.session, { programmeId: randomUUIDLike(), cohort: '2025/2026' }), 404, 'curriculum.programme_not_found');
    // A draft is read by those who may prepare it; the Registry, a lecturer and another department's HOD get 404.
    ok(await read(uni, `curricula/${first.id as string}`, hod2.session));
    for (const p of [registrar, lecturer, hodPhy]) refused(await read(uni, `curricula/${first.id as string}`, p.session), 404, 'resource.not_found');
    expect(ok(await read(uni, `curricula?programmeId=${prog}`, lecturer.session)).body.data).toEqual([]);
    const mine = ok(await read(uni, `curricula?programmeId=${prog}&limit=1`, hod.session)).body;
    expect([mine.data.length, mine.page.hasMore]).toEqual([1, true]);
    // The terms change with the version it was read at.
    const changed = ok(await patch(uni, first.id as string, hod.session, { notes: 'Revised for the new CCMAS', edition: 'CCMAS 2023' })).body;
    expect([changed.notes, changed.edition, changed.version]).toEqual(['Revised for the new CCMAS', 'CCMAS 2023', (first.version as number) + 1]);
    refused(await call(uni.host, 'PATCH', `/api/v1/curricula/${first.id as string}`, { cookie: hod.session, body: { notes: 'Stale' }, headers: { 'if-match': `"v${String(first.version)}"` } }), 412, 'precondition.failed');
  });

  it('refuses a closed programme', async () => {
    const closed = await programme(uni, uni.units.csc);
    await db(uni).programme.update({ where: { id: closed }, data: { status: 'CLOSED' }, select: { id: true } });
    refused(await create(uni, hod.session, { programmeId: closed, cohort: '2025/2026' }), 422, 'curriculum.programme_closed');
  });

  it('lets a Programme Coordinator prepare their own programme’s, and no other', async () => {
    const coordinator = await person(uni, null);
    await db(uni).roleAssignment.create({ data: { tenantId: uni.id, userId: coordinator.id, roleId: uni.roles.get('PROGRAMME_COORDINATOR') ?? '', scopeType: 'PROGRAMME', scopeId: prog } });
    // A grant made after sign-in counts on the next request (grants are read per request).
    ok(await create(uni, coordinator.session, { programmeId: prog, cohort: '2027/2028' }), 201);
    refused(await create(uni, coordinator.session, { programmeId: progPhy, cohort: '2027/2028' }), 404, 'curriculum.programme_not_found');
  });

  it('answers 404 from another institution, and with Academics off', async () => {
    const draft = ok(await create(uni, hod.session, { programmeId: prog, cohort: '2028/2029' }), 201).body.id as string;
    const theirs = await person(other, 'HOD', other.units.csc);
    refused(await read(other, `curricula/${draft}`, theirs.session), 404, 'resource.not_found');
    refused(await read(other, `curricula?programmeId=${prog}`, theirs.session), 404, 'curriculum.programme_not_found');
    refused(await create(other, theirs.session, { programmeId: prog, cohort: '2025/2026' }), 404, 'curriculum.programme_not_found');
    const offHod = await person(off, 'HOD', off.units.csc);
    const offProg = await programme(off, off.units.csc);
    expect((await read(off, `curricula?programmeId=${offProg}`, offHod.session)).status).toBe(404);
    expect((await create(off, offHod.session, { programmeId: offProg, cohort: '2025/2026' })).status).toBe(404);
  });
});

describe('[S5 PR A] contents (Q8 to Q15)', () => {
  it('saves the whole contents, names the rules’ courses, and checks them', async () => {
    const id = ok(await create(uni, hod.session, { programmeId: prog, cohort: '2029/2030' }), 201).body.id as string;
    const view = ok(
      await put(uni, id, hod.session, {
        ...contents({
          groups: [group('g', 2, sem(1), { minCourses: 1 })],
          entries: [entry(c[0]!.id, 1, sem(1)), entry(c[1]!.id, 1, sem(2), 'REQUIRED'), entry(c[2]!.id, 2, sem(1), 'ELECTIVE', 'g'), entry(c[3]!.id, 2, sem(1), 'ELECTIVE', 'g')],
          rules: [{ courseId: c[1]!.id, kind: 'PREREQUISITE', condition: passed(c[0]!.id) }],
          requirements: [{ kind: 'PROJECT', level: 2, period: sem(2), duration: null, courseId: null, conditions: 'A supervised final-year project.' }],
        }),
      }),
    ).body;
    expect(view.entries.map((e: { course: { code: string }; kind: string }) => [e.course.code, e.kind])).toEqual([
      [c[0]!.code, 'COMPULSORY'],
      [c[1]!.code, 'REQUIRED'],
      [c[2]!.code, 'ELECTIVE'],
      [c[3]!.code, 'ELECTIVE'],
    ]);
    expect(view.rules[0].courses).toEqual([{ id: c[0]!.id, code: c[0]!.code, title: c[0]!.title }]);
    expect(view.checks.errors).toEqual([]);
    expect(view.checks.warnings.map((p: { code: string }) => p.code)).toContain('curriculum.check.level_empty');
    // A retired course is kept in a draft, and stops its submission (Q9, Q15).
    await db(uni).course.update({ where: { id: c[3]!.id }, data: { status: 'RETIRED' }, select: { id: true } });
    expect(ok(await read(uni, `curricula/${id}`, hod.session)).body.checks.errors.map((p: { code: string }) => p.code)).toEqual(['curriculum.check.course_inactive']);
    await db(uni).course.update({ where: { id: c[3]!.id }, data: { status: 'ACTIVE' }, select: { id: true } });
  });

  it('refuses contents that aren’t true of the programme, each with its code', async () => {
    const id = ok(await create(uni, hod.session, { programmeId: prog, cohort: '2030/2031' }), 201).body.id as string;
    const levels = (ok(await read(uni, `curricula/${id}`, hod.session)).body.levels as unknown[]).length;
    const cases: [number, string, Body][] = [
      [422, 'curriculum.level_invalid', contents({ entries: [entry(c[0]!.id, levels + 1, sem(1))] })],
      [422, 'curriculum.course_repeated', contents({ entries: [entry(c[0]!.id, 1, sem(1)), entry(c[0]!.id, 2, sem(1))] })],
      [422, 'curriculum.elective_no_group', contents({ entries: [entry(c[0]!.id, 1, sem(1), 'ELECTIVE')] })],
      [422, 'curriculum.group_unbounded', contents({ groups: [group('g', 1, sem(1), {})] })],
      [422, 'curriculum.group_bound_order', contents({ groups: [group('g', 1, sem(1), { minCourses: 3, maxCourses: 1 })] })],
      [422, 'curriculum.period_invalid', contents({ entries: [entry(c[0]!.id, 1, { special: 'teaching_practice' })] })],
      [422, 'curriculum.rule_course_absent', contents({ entries: [entry(c[0]!.id, 1, sem(1))], rules: [{ courseId: c[1]!.id, kind: 'PREREQUISITE', condition: passed(c[0]!.id) }] })],
      [
        422,
        'curriculum.rule_cycle',
        contents({
          entries: [entry(c[0]!.id, 1, sem(1)), entry(c[1]!.id, 1, sem(2)), entry(c[2]!.id, 2, sem(1))],
          rules: [
            { courseId: c[0]!.id, kind: 'PREREQUISITE', condition: passed(c[1]!.id) },
            { courseId: c[1]!.id, kind: 'PREREQUISITE', condition: passed(c[2]!.id) },
            { courseId: c[2]!.id, kind: 'PREREQUISITE', condition: passed(c[0]!.id) },
          ],
        }),
      ],
      [422, 'curriculum.rule.own_course', contents({ entries: [entry(c[0]!.id, 1, sem(1))], rules: [{ courseId: c[0]!.id, kind: 'PREREQUISITE', condition: passed(c[0]!.id) }] })],
      [404, 'curriculum.course_not_found', contents({ entries: [entry(randomUUIDLike(), 1, sem(1))] })],
    ];
    for (const [status, code, body] of cases) refused(await put(uni, id, hod.session, body), status, code);
    // Nothing was written by any of them.
    expect(ok(await read(uni, `curricula/${id}`, hod.session)).body.entries).toEqual([]);
  });

  it('takes the institution’s special periods from its calendar’s types, an archived one only where it’s already named (Q8; spec 0049 Q8)', async () => {
    const draft = async (cohort: string) => ok(await create(uni, hod.session, { programmeId: prog, cohort }), 201).body.id as string;
    const named = (special: string) => contents({ requirements: [{ kind: 'SIWES', level: 3, period: { special }, duration: { amount: 4, per: 'MONTHS' }, courseId: null, conditions: null }] });
    const types = async (id: string) => ok(await read(uni, `curricula/${id}`, hod.session)).body.periodTypes as { key: string; name: string }[];
    const id = await draft('2031/2032');
    refused(await put(uni, id, hod.session, named('field_trip')), 422, 'curriculum.period_invalid');
    // Added and then renamed by the Registry: no profile says either.
    const type = { tenantId_key: { tenantId: uni.id, key: 'field_trip' } };
    await db(uni).calendarPeriodType.create({ data: { tenantId: uni.id, key: 'field_trip', name: 'Field trip', sortOrder: 9 } });
    const view = ok(await put(uni, id, hod.session, named('field_trip'))).body;
    expect([view.periodTypes.map((t: { key: string }) => t.key), view.requirements[0].duration]).toEqual([['summer', 'siwes', 'field_trip'], { amount: 4, per: 'MONTHS' }]);
    await db(uni).calendarPeriodType.update({ where: type, data: { name: 'Field work', status: 'ARCHIVED' } });
    // Archived: the version naming it keeps it, by its new name, and saves again; a new one isn't offered it, and can't use it.
    expect((await types(id)).at(-1)).toEqual({ key: 'field_trip', name: 'Field work' });
    ok(await put(uni, id, hod.session, named('field_trip')));
    const later = await draft('2051/2052');
    expect((await types(later)).map((t) => t.key)).toEqual(['summer', 'siwes']);
    refused(await put(uni, later, hod.session, named('field_trip')), 422, 'curriculum.period_invalid');
  });
});

describe('[S5 PR A] copies and what changed (Q7)', () => {
  it('copies everything, and lists a course added, one removed, one moved, a group changed and a rule changed', async () => {
    const source = ok(await create(uni, hod.session, { programmeId: prog, cohort: '2032/2033', label: 'src' }), 201).body.id as string;
    const before = contents({
      groups: [group('g', 2, sem(1), { minCourses: 1 })],
      entries: [entry(c[0]!.id, 1, sem(1)), entry(c[1]!.id, 1, sem(2)), entry(c[2]!.id, 2, sem(1), 'ELECTIVE', 'g'), entry(c[3]!.id, 2, sem(1), 'ELECTIVE', 'g')],
      rules: [{ courseId: c[1]!.id, kind: 'PREREQUISITE', condition: passed(c[0]!.id) }],
    });
    ok(await put(uni, source, hod.session, before));
    const copy = ok(await call(uni.host, 'POST', `/api/v1/curricula/${source}/copy`, { cookie: hod2.session, headers: key(), body: { cohort: '2033/2034' } }), 201).body;
    expect([copy.label, copy.copiedFrom.id, copy.entries.length, copy.groups.length, copy.rules.length]).toEqual(['2033.1', source, 4, 1, 1]);
    expect(ok(await read(uni, `curricula/${copy.id as string}/changes`, hod.session)).body.none).toBe(true);
    ok(
      await put(uni, copy.id as string, hod.session, {
        ...before,
        groups: [group('g', 2, sem(1), { minCourses: 2 })],
        entries: [entry(c[0]!.id, 1, sem(2)), entry(c[2]!.id, 2, sem(1), 'ELECTIVE', 'g'), entry(c[3]!.id, 2, sem(1), 'ELECTIVE', 'g'), entry(c[4]!.id, 1, sem(1))],
        rules: [{ courseId: c[4]!.id, kind: 'PREREQUISITE', condition: passed(c[0]!.id) }],
      }),
    );
    const changes = ok(await read(uni, `curricula/${copy.id as string}/changes`, hod.session)).body;
    expect(changes.from).toMatchObject({ id: source, label: 'src' });
    expect(changes.added.map((e: { course: { id: string } }) => e.course.id)).toEqual([c[4]!.id]);
    expect(changes.removed.map((e: { course: { id: string } }) => e.course.id)).toEqual([c[1]!.id]);
    expect(changes.moved.map((m: { course: { id: string }; before: { period: Body }; after: { period: Body } }) => [m.course.id, m.before.period, m.after.period])).toEqual([[c[0]!.id, sem(1), sem(2)]]);
    expect(changes.groupsChanged.map((g: { before: { minCourses: number }; after: { minCourses: number } }) => [g.before.minCourses, g.after.minCourses])).toEqual([[1, 2]]);
    expect(changes.rulesChanged.map((r: { course: { id: string } }) => r.course.id).sort()).toEqual([c[1]!.id, c[4]!.id].sort());
  });
});

describe('[S5 PR A] deletion and the frozen states (Q5, Q6)', () => {
  it('deletes a draft that was never submitted, and nothing else', async () => {
    const draft = ok(await create(uni, hod.session, { programmeId: prog, cohort: '2034/2035' }), 201).body.id as string;
    refused(await remove(uni, draft, hodPhy.session), 404, 'resource.not_found');
    expect((await remove(uni, draft, hod.session)).status).toBe(204);
    refused(await read(uni, `curricula/${draft}`, hod.session), 404, 'resource.not_found');
    const sent = ok(await create(uni, hod.session, { programmeId: prog, cohort: '2034/2035' }), 201).body.id as string;
    await advance(uni, sent, 'IN_REVIEW');
    refused(await remove(uni, sent, hod.session), 409, 'curriculum.not_deletable');
    refused(await patch(uni, sent, hod.session, { notes: 'Late' }), 409, 'curriculum.not_editable');
    refused(await put(uni, sent, hod.session, contents()), 409, 'curriculum.not_editable');
    // Withdrawn to a draft, it still can't be deleted: it was submitted once.
    await db(uni).curriculumVersion.update({ where: { id: sent }, data: { status: 'DRAFT' }, select: { id: true } });
    refused(await remove(uni, sent, hod.session), 409, 'curriculum.not_deletable');
  });

  it('holds, for the app’s own role in the database: nothing in review, approved or published changes, and moves are only those listed', async () => {
    const id = ok(await create(uni, hod.session, { programmeId: prog, cohort: '2035/2036' }), 201).body.id as string;
    ok(await put(uni, id, hod.session, contents({ entries: [entry(c[0]!.id, 1, sem(1)), entry(c[1]!.id, 1, sem(2))] })));
    const app = asApp(uni);
    const inVersion = { tenantId: uni.id, versionId: id };
    const add = () => app.curriculumEntry.create({ data: { ...inVersion, courseId: c[5]!.id, level: 2, semester: 1, kind: 'COMPULSORY', sortOrder: 9 } });
    // A draft skips no state.
    await refusedByDb(db(uni).curriculumVersion.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: new Date() } }), /can't go from DRAFT to PUBLISHED/);
    await advance(uni, id, 'IN_REVIEW');
    await refusedByDb(add(), /contents change only while it's a draft or returned/);
    await refusedByDb(app.curriculumEntry.deleteMany({ where: { versionId: id } }), /contents change only while it's a draft or returned/);
    await refusedByDb(app.curriculumVersion.update({ where: { id }, data: { label: 'renamed' } }), /terms change only while it's a draft or returned/);
    await refusedByDb(app.curriculumVersion.delete({ where: { id } }), /only a draft that was never submitted is deleted/);
    // Approved: publishing writes each entry's course once (Q10), and nothing else.
    await advance(uni, id, 'APPROVED');
    const snapshot = { publishedCode: c[0]!.code, publishedTitle: c[0]!.title, publishedUnits: 3 };
    await app.curriculumEntry.updateMany({ where: { versionId: id, courseId: c[0]!.id }, data: snapshot });
    await refusedByDb(app.curriculumEntry.updateMany({ where: { versionId: id, courseId: c[0]!.id }, data: { ...snapshot, publishedUnits: 4 } }), /contents change only/);
    await refusedByDb(app.curriculumEntry.updateMany({ where: { versionId: id }, data: { level: 2 } }), /permission denied/);
    await app.curriculumEntry.updateMany({ where: { versionId: id, courseId: c[1]!.id }, data: { publishedCode: c[1]!.code, publishedTitle: c[1]!.title, publishedUnits: 3 } });
    await advance(uni, id, 'PUBLISHED');
    await refusedByDb(app.curriculumVersion.update({ where: { id }, data: { notes: 'After' } }), /a published curriculum never changes/);
    await refusedByDb(add(), /contents change only/);
    // Published, it's read by everyone who reads curricula, as it was published (Q10, Q22).
    ok(await call(uni.host, 'PATCH', `/api/v1/courses/${c[0]!.id}`, { cookie: uni.admin, body: { title: 'Renamed since' }, headers: { 'if-match': `"v${String((await db(uni).course.findUniqueOrThrow({ where: { id: c[0]!.id }, select: { version: true } })).version)}"` } }));
    const seen = ok(await read(uni, `curricula/${id}`, lecturer.session)).body;
    expect([seen.status, seen.checks, seen.createdBy, seen.can, seen.entries[0].course.title]).toEqual(['PUBLISHED', null, null, { edit: false, delete: false, copy: false, submit: false, withdraw: false, decide: false, publish: false, recordRegulator: false }, c[0]!.title]);
    // Two published versions of one programme never share a cohort (Q4).
    const twin = ok(await create(uni, hod.session, { programmeId: prog, cohort: '2035/2036' }), 201).body.id as string;
    await advance(uni, twin, 'IN_REVIEW');
    await advance(uni, twin, 'APPROVED');
    await expect(advance(uni, twin, 'PUBLISHED')).rejects.toThrow(/curriculum_version_one_published_key|Unique constraint/);
  });
});

describe('[S5 PR A] the version for a cohort (Q4, Q25)', () => {
  it('applies a published version from its cohort until the next one, and marks the one applying now', async () => {
    const p = await programme(uni, uni.units.csc);
    const early = await published(uni, hod.session, p, '2023/2024', 'early');
    const later = await published(uni, hod.session, p, '2025/2026', 'later');
    const forCohort = async (cohort: string) => ok(await read(uni, `curricula/for?programmeId=${p}&cohort=${cohort}`, lecturer.session)).body.curriculum as { id: string } | null;
    expect(await forCohort('2022/2023')).toBeNull();
    expect((await forCohort('2023/2024'))?.id).toBe(early);
    expect((await forCohort('2024/2025'))?.id).toBe(early);
    expect((await forCohort('2030/2031'))?.id).toBe(later);
    refused(await read(uni, `curricula/for?programmeId=${p}&cohort=2024`, lecturer.session), 422, 'curriculum.cohort_invalid');
    const list = ok(await read(uni, `curricula?programmeId=${p}`, lecturer.session)).body.data as { id: string; current: boolean }[];
    expect(list.map((v) => [v.id, v.current])).toEqual([
      [later, true],
      [early, false],
    ]);
  });
});

/** A well-formed id that names nothing. */
function randomUUIDLike(): string {
  const h = randomBytes(16).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

