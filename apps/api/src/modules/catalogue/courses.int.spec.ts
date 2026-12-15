/**
 * Spec 0047 (P2-S4) PR B, acceptance 10 to 12: courses, their codes and history, who reads and changes them, and the
 * equivalences between them, against the real database through the tenant API. Every response is checked against the
 * OpenAPI document. Institutions here are their own (slug `crs-…`), removed at the end as the migrator.
 */
import { randomBytes, randomInt } from 'node:crypto';
import { withTenantTx } from '@univarse/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appShard, call, daysAgo, daysAhead, db, institution, key, ok, person, refused, startCatalogueTests, stopCatalogueTests, today, unit, type Inst, type Res } from '../../testing/catalogue-harness.js';

type Body = Record<string, unknown>;
type Person = Awaited<ReturnType<typeof person>>;

let n = 100;
const letters = () => Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join('');
const code = () => `${letters()} ${String(++n)}`;
const create = (i: Inst, over: Body = {}, cookie = i.admin, headers = key()) =>
  call(i.host, 'POST', '/api/v1/courses', { cookie, headers, body: { code: code(), title: `Course ${String(n)}`, creditUnits: 3, ownerId: i.units.csc, ...over } });
const made = async (i: Inst, over: Body = {}) => ok(await create(i, over), 201).body;
const read = (i: Inst, path: string, cookie = i.admin) => call(i.host, 'GET', `/api/v1/${path}`, { cookie });
/** A write to a course at its present version. */
async function write(i: Inst, id: string, what: '' | 'retire' | 'reactivate', body: Body, cookie = i.admin): Promise<Res> {
  const { version } = await db(i).course.findUniqueOrThrow({ where: { id }, select: { version: true } });
  return call(i.host, what === '' ? 'PATCH' : 'POST', `/api/v1/courses/${id}${what === '' ? '' : `/${what}`}`, { cookie, body, headers: { 'if-match': `"v${String(version)}"` } });
}
const retire = (i: Inst, id: string, over: Body = {}) => write(i, id, 'retire', { reason: 'Not taught any more', ...over });
const codes = (r: Res) => (ok(r).body.data as { code: string }[]).map((c) => c.code);

/** A role of the institution's own with these permissions, for `person`. */
async function role(i: Inst, permissions: string[]): Promise<string> {
  const k = `R_${randomBytes(3).toString('hex').toUpperCase()}`;
  const r = await db(i).role.create({ data: { tenantId: i.id, key: k, name: k, permissions, grantableAt: ['INSTITUTION', 'ORG_UNIT'] }, select: { id: true } });
  i.roles.set(k, r.id);
  return k;
}
async function listEntry(i: Inst, list: 'course-levels' | 'course-tags', version: number, k: string, status: 'ACTIVE' | 'ARCHIVED') {
  return ok(await call(i.host, 'PUT', `/api/v1/catalogue/settings/${list}/${k}`, { cookie: i.admin, body: { name: `Entry ${k}`, status }, headers: { 'if-match': `"v${String(version)}"` } })).body.id as string;
}

let uni: Inst;
let registrar: Person;
let hod: Person;

beforeAll(async () => {
  await startCatalogueTests('crs-');
  uni = await institution('university');
  registrar = await person(uni, 'REGISTRAR');
  hod = await person(uni, 'HOD', uni.units.csc);
}, 180_000);

afterAll(stopCatalogueTests);

describe('[10] a course’s code (Q15)', () => {
  it('is one code however it’s written, and is found however it’s typed', async () => {
    const l = letters();
    const c = await made(uni, { code: `${l.toLowerCase()}-101`, title: 'Introduction to Computing' });
    expect(c).toMatchObject({ code: `${l} 101`, codeLocked: false, status: 'ACTIVE', version: 0 });
    for (const same of [`${l}101`, `${l}  101`, ` ${l.toLowerCase()} 1 01 `]) refused(await create(uni, { code: same }), 409, 'catalogue.course.code_taken');
    for (const bad of ['CSC', '101', 'CSC 101 102', 'CSC/101']) refused(await create(uni, { code: bad }), 422, 'catalogue.course.code_invalid');
    for (const q of [`${l.toLowerCase()}101`, `${l}-1`, l]) expect(codes(await read(uni, `courses?q=${q}`)), q).toContain(`${l} 101`);
    expect(codes(await read(uni, 'courses?q=introduction%20to%20comp'))).toContain(`${l} 101`);
    expect(codes(await read(uni, `courses?q=${l}102`))).toEqual([]);
    const audit = await db(uni).auditEvent.findFirstOrThrow({ where: { action: 'catalogue.course.created', entityId: c.id } });
    expect(audit.after).toMatchObject({ identifier: `${l} 101`, creditUnits: 3, effectiveFrom: today() });
  });

  it('belongs to one course for ever, a retired one included', async () => {
    const c = await made(uni);
    ok(await retire(uni, c.id));
    refused(await create(uni, { code: c.code }), 409, 'catalogue.course.code_taken');
    const other = await made(uni);
    refused(await write(uni, other.id, '', { code: c.code }), 409, 'catalogue.course.code_taken');
  });

  it('is corrected until a record depends on it; then neither the API nor the database changes it', async () => {
    const c = await made(uni);
    const right = code();
    const fixed = ok(await write(uni, c.id, '', { code: right.replace(' ', '').toLowerCase(), reason: 'Mistyped' })).body;
    expect(fixed).toMatchObject({ code: right, version: 1 });
    // The mistyped one was never used, so another course may have it.
    await made(uni, { code: c.code });
    await db(uni).course.update({ where: { id: c.id }, data: { codeLockedAt: new Date() } });
    refused(await write(uni, c.id, '', { code: code() }), 409, 'catalogue.course.code_locked');
    // The same code, written another way, isn't a change of it.
    ok(await write(uni, c.id, '', { code: right.replace(' ', '-'), title: 'Renamed' }));
    const asApp = (data: object) => withTenantTx(appShard, uni.id, (tx) => tx.course.update({ where: { id: c.id }, data }));
    await expect(asApp({ code: code() })).rejects.toThrow(/a locked code never changes/);
    await expect(asApp({ codeLockedAt: null })).rejects.toThrow(/a locked code never changes/);
  });

  it('the database keeps it in its one form, so no other way of writing it is another course', async () => {
    const insert = (c: string) =>
      withTenantTx(appShard, uni.id, (tx) => tx.course.create({ data: { tenantId: uni.id, code: c, title: 'Raw', creditUnits: 1, ownerId: uni.units.csc ?? '' } }));
    for (const bad of ['CSC101', 'csc 101', 'CSC  101', 'CSC-101', 'CSC 101 ']) await expect(insert(bad), bad).rejects.toThrow(/course_code_check/);
  });
});

describe('a course’s facts (Q15 to Q17)', () => {
  it('holds its level, tags, semester and contact hours, as stated', async () => {
    const tags = await db(uni).courseTag.findMany({ where: { key: { in: ['practical', 'laboratory'] } }, select: { id: true } });
    const level = await db(uni).courseLevel.findFirstOrThrow({ orderBy: { sortOrder: 'asc' }, select: { id: true, key: true, name: true } });
    const c = await made(uni, {
      description: 'What it covers',
      creditUnits: 0,
      levelId: level.id,
      usualSemester: 2,
      tagIds: tags.map((t) => t.id),
      contactHours: [
        { component: 'LABORATORY', hours: '45.0', per: 'SEMESTER' },
        { component: 'THEORY', hours: '1.5', per: 'WEEK' },
      ],
    });
    expect(c).toMatchObject({
      description: 'What it covers',
      creditUnits: 0,
      level,
      usualSemester: 2,
      owner: { id: uni.units.csc, code: 'CSC' },
      tags: [{ key: 'laboratory' }, { key: 'practical' }],
      contactHours: [
        { component: 'THEORY', hours: '1.5', per: 'WEEK' },
        { component: 'LABORATORY', hours: '45', per: 'SEMESTER' },
      ],
    });
    const cleared = ok(await write(uni, c.id, '', { description: null, levelId: null, usualSemester: null, tagIds: [], contactHours: [] })).body;
    expect(cleared).toMatchObject({ description: null, level: null, usualSemester: null, tags: [], contactHours: [] });
  });

  it('refuses units, semesters and hours that can’t be, and a level or tag that isn’t there', async () => {
    refused(await create(uni, { creditUnits: 61 }), 422, 'catalogue.course.units_invalid');
    refused(await create(uni, { usualSemester: 4 }), 422, 'catalogue.course.semester_invalid');
    refused(await create(uni, { contactHours: [{ component: 'THEORY', hours: '1.25', per: 'WEEK' }] }), 422, 'catalogue.course.hours_invalid');
    const twice = { component: 'THEORY', hours: '2', per: 'WEEK' };
    refused(await create(uni, { contactHours: [twice, { ...twice, per: 'SEMESTER' }] }), 422, 'catalogue.course.hours_repeated');
    for (const id of [uni.id, 'nonsense']) {
      refused(await create(uni, { levelId: id }), 404, 'catalogue.level_not_found');
      refused(await create(uni, { tagIds: [id] }), 404, 'catalogue.tag_not_found');
      refused(await create(uni, { ownerId: id }), 404, 'catalogue.unit_not_found');
    }
    const c = await made(uni);
    refused(await write(uni, c.id, '', { creditUnits: 61 }), 422, 'catalogue.course.units_invalid');
    refused(await write(uni, c.id, '', { usualSemester: 0 }), 422, 'catalogue.course.semester_invalid');
    expect((await call(uni.host, 'PATCH', `/api/v1/courses/${c.id}`, { cookie: uni.admin, body: { reason: 'Nothing' }, headers: { 'if-match': '"v0"' } })).status).toBe(400);
  });

  it('any active unit but the root owns one, an administrative one too', async () => {
    expect(await made(uni, { ownerId: uni.units.reg })).toMatchObject({ owner: { id: uni.units.reg } });
    refused(await create(uni, { ownerId: uni.root }), 422, 'catalogue.course.owner_root');
    const closed = await unit(uni, uni.root, 'directorate', 'Closed directorate', 'CLD');
    await db(uni).orgUnit.update({ where: { id: closed }, data: { state: 'INACTIVE' } });
    refused(await create(uni, { ownerId: closed }), 422, 'catalogue.course.owner_inactive');
    const c = await made(uni);
    refused(await write(uni, c.id, '', { ownerId: closed }), 422, 'catalogue.course.owner_inactive');
    refused(await write(uni, c.id, '', { ownerId: uni.root }), 422, 'catalogue.course.owner_root');
  });

  it('an archived level or tag stays where it is, and goes nowhere new', async () => {
    const levelId = await listEntry(uni, 'course-levels', 0, 'old_level', 'ACTIVE');
    const tagId = await listEntry(uni, 'course-tags', 0, 'old_tag', 'ACTIVE');
    const c = await made(uni, { levelId, tagIds: [tagId] });
    await listEntry(uni, 'course-levels', 1, 'old_level', 'ARCHIVED');
    await listEntry(uni, 'course-tags', 1, 'old_tag', 'ARCHIVED');
    ok(await write(uni, c.id, '', { title: 'Kept', levelId, tagIds: [tagId] }));
    refused(await create(uni, { levelId }), 422, 'catalogue.course.level_archived');
    refused(await create(uni, { tagIds: [tagId] }), 422, 'catalogue.course.tag_archived');
    ok(await write(uni, c.id, '', { levelId: null, tagIds: [] }));
    refused(await write(uni, c.id, '', { levelId }), 422, 'catalogue.course.level_archived');
    refused(await write(uni, c.id, '', { tagIds: [tagId] }), 422, 'catalogue.course.tag_archived');
  });

  it('is created once for one request, and the key is its sender’s', async () => {
    const headers = key();
    const body = { code: code(), title: 'Once' };
    const first = ok(await create(uni, body, uni.admin, headers), 201);
    const again = ok(await create(uni, body, uni.admin, headers), 201);
    expect([again.body.id, again.headers['idempotent-replayed']]).toEqual([first.body.id, 'true']);
    refused(await create(uni, body, registrar.session, headers), 409, 'catalogue.key_reused');
    for (let round = 0; round < 5; round += 1) {
      const [one, two] = [key(), { code: code(), title: 'Twice at once' }];
      const both = await Promise.all([create(uni, two, uni.admin, one), create(uni, two, uni.admin, one)]);
      expect(both.map((r) => [r.status, r.body.id])).toEqual([0, 1].map(() => [201, both[0].body.id]));
      const racing = await Promise.all([create(uni, { code: (two.code = code()) }), create(uni, { code: two.code })]);
      expect(racing.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(racing.find((r) => r.status === 409)?.body.code).toBe('catalogue.course.code_taken');
    }
  });
});

describe('its history, and retiring it (Q18)', () => {
  it('reads as at a day, and the app can’t rewrite it', async () => {
    const c = await made(uni, { title: 'Old title', creditUnits: 2, contactHours: [{ component: 'THEORY', hours: '2', per: 'WEEK' }], effectiveFrom: daysAgo(30) });
    ok(await write(uni, c.id, '', { title: 'New title', creditUnits: 3, ownerId: uni.units.phy, contactHours: [], effectiveFrom: daysAgo(10), reason: 'Senate, June' }));
    const at = async (day: string) => ok(await read(uni, `courses/${c.id}?asAt=${day}`)).body;
    expect(await at(daysAgo(11))).toMatchObject({ title: 'Old title', creditUnits: 2, owner: { id: uni.units.csc }, contactHours: [{ hours: '2' }], asAt: daysAgo(11), version: 1 });
    expect(await at(daysAgo(10))).toMatchObject({ title: 'New title', creditUnits: 3, owner: { id: uni.units.phy }, contactHours: [], createdOn: daysAgo(30), lastChangedOn: daysAgo(10) });
    refused(await read(uni, `courses/${c.id}?asAt=${daysAgo(31)}`), 404, 'catalogue.course.not_yet');
    refused(await read(uni, `courses/${c.id}?asAt=${daysAhead(1)}`), 422, 'catalogue.effective_date_future');
    refused(await write(uni, c.id, '', { title: 'Earlier', effectiveFrom: daysAgo(11) }), 422, 'catalogue.effective_date_out_of_order');
    const h = ok(await read(uni, `courses/${c.id}/history`)).body;
    expect(h.data.map((x: Body) => [[...(x.kinds as string[])].sort(), x.effectiveFrom, x.reason])).toEqual([
      [['CONTACT_HOURS_CHANGED', 'OWNER_CHANGED', 'RETITLED', 'UNITS_CHANGED'], daysAgo(10), 'Senate, June'],
      [['CREATED'], daysAgo(30), null],
    ]);
    const asApp = (f: Parameters<typeof withTenantTx<unknown>>[2]) => withTenantTx(appShard, uni.id, f);
    await expect(asApp((tx) => tx.courseChange.updateMany({ where: { courseId: c.id }, data: { title: 'Rewritten' } }))).rejects.toThrow(/permission denied/);
    await expect(asApp((tx) => tx.courseChange.deleteMany({ where: { courseId: c.id } }))).rejects.toThrow(/permission denied/);
    await expect(asApp((tx) => tx.course.deleteMany({ where: { id: c.id } }))).rejects.toThrow(/permission denied/);
  });

  it('a change that changes nothing is no change, and a stale one is refused', async () => {
    const c = await made(uni);
    expect(ok(await write(uni, c.id, '', { title: c.title, creditUnits: 3, tagIds: [] })).body.version).toBe(0);
    expect(await db(uni).courseChange.count({ where: { courseId: c.id } })).toBe(1);
    ok(await write(uni, c.id, '', { title: 'Changed' }));
    expect((await call(uni.host, 'PATCH', `/api/v1/courses/${c.id}`, { cookie: uni.admin, body: { title: 'Late' }, headers: { 'if-match': '"v0"' } })).status).toBe(412);
    expect((await call(uni.host, 'PATCH', `/api/v1/courses/${c.id}`, { cookie: uni.admin, body: { title: 'Blind' } })).status).toBe(428);
  });

  it('a retired course is read, not changed, and comes back under an active owner', async () => {
    const dept = await unit(uni, uni.units.sci ?? '', 'department', 'Statistics', 'STA');
    const c = await made(uni, { ownerId: dept });
    refused(await write(uni, c.id, 'reactivate', { reason: 'It’s active' }), 409, 'catalogue.course.not_retired');
    expect(ok(await retire(uni, c.id)).body).toMatchObject({ status: 'RETIRED', code: c.code });
    refused(await retire(uni, c.id), 409, 'catalogue.course.already_retired');
    refused(await write(uni, c.id, '', { title: 'Changed' }), 422, 'catalogue.course.retired');
    const q = c.code.replace(' ', '');
    expect(codes(await read(uni, `courses?q=${q}`))).toEqual([]);
    expect(codes(await read(uni, `courses?q=${q}&status=RETIRED`))).toEqual([c.code]);
    await db(uni).orgUnit.update({ where: { id: dept }, data: { state: 'INACTIVE' } });
    refused(await write(uni, c.id, 'reactivate', { reason: 'Taught again' }), 422, 'catalogue.course.owner_inactive');
    expect(ok(await write(uni, c.id, 'reactivate', { reason: 'Taught again', ownerId: uni.units.phy })).body).toMatchObject({ status: 'ACTIVE', owner: { id: uni.units.phy } });
    const kinds = ok(await read(uni, `courses/${c.id}/history`)).body.data.map((x: Body) => [...(x.kinds as string[])].sort());
    expect(kinds).toEqual([['OWNER_CHANGED', 'REACTIVATED'], ['RETIRED'], ['CREATED']]);
  });

  it('[Q27] a unit that owns an active course isn’t archived; one whose courses are retired is', async () => {
    const dept = await unit(uni, uni.units.sci ?? '', 'department', 'Geology', 'GEO');
    const c = await made(uni, { ownerId: dept });
    const archive = async () => {
      const { version } = await db(uni).orgUnit.findUniqueOrThrow({ where: { id: dept }, select: { version: true } });
      return call(uni.host, 'POST', `/api/v1/org/units/${dept}/archive`, { cookie: uni.admin, body: { reason: 'Merged' }, headers: { 'if-match': `"v${String(version)}"` } });
    };
    const r = await archive();
    refused(r, 422, 'org.unit.in_use');
    expect(r.body.detail).toContain('1 course.');
    ok(await retire(uni, c.id));
    ok(await archive());
  });

  it('[Q27] a unit archived at the moment it’s given a course: one of the two is refused', async () => {
    for (let round = 0; round < 5; round += 1) {
      const dept = await unit(uni, uni.units.sci ?? '', 'department', `Race ${String(round)}`, `RC${String(round)}`);
      const { version } = await db(uni).orgUnit.findUniqueOrThrow({ where: { id: dept }, select: { version: true } });
      const [given, archived] = await Promise.all([
        create(uni, { ownerId: dept }),
        call(uni.host, 'POST', `/api/v1/org/units/${dept}/archive`, { cookie: uni.admin, body: { reason: 'Merged' }, headers: { 'if-match': `"v${String(version)}"` } }),
      ]);
      expect([
        [201, 422],
        [422, 200],
      ]).toContainEqual([given.status, archived.status]);
    }
  });
});

describe('[11] who reads and who changes (Q24)', () => {
  it('an HOD finds another faculty’s course, can’t change it, and sees its history without names or reasons', async () => {
    const c = await made(uni, { ownerId: uni.units.eng, title: 'Phonetics' });
    ok(await write(uni, c.id, '', { title: 'Phonetics and Phonology', reason: 'Senate, June' }));
    expect(codes(await read(uni, 'courses?q=phonetics', hod.session))).toEqual([c.code]);
    expect(ok(await read(uni, `courses/${c.id}`, hod.session)).body.can).toEqual({ manage: false, proposeEquivalence: false });
    expect((await write(uni, c.id, '', { title: 'Mine' }, hod.session)).status).toBe(403);
    const h = ok(await read(uni, `courses/${c.id}/history`, hod.session)).body;
    expect(h).toMatchObject({ detailed: false, data: [{ actor: null, reason: null, state: { title: 'Phonetics and Phonology' } }, { actor: null }] });
    const full = ok(await read(uni, `courses/${c.id}/history`)).body;
    expect(full).toMatchObject({ detailed: true, data: [{ actor: { id: uni.adminId }, reason: 'Senate, June' }, { actor: { id: uni.adminId } }] });
    // Someone with no role reads nothing.
    const nobody = await person(uni, null);
    for (const path of ['courses', `courses/${c.id}`, `courses/${c.id}/history`, 'equivalences']) expect((await read(uni, path, nobody.session)).status, path).toBe(403);
  });

  it('a unit’s own course manager changes its courses and no others, and gives one only to a unit they also manage', async () => {
    const manager = await person(uni, await role(uni, ['catalogue.course.view', 'catalogue.course.manage']), uni.units.sci);
    const own = ok(await create(uni, {}, manager.session), 201).body;
    const others = await made(uni, { ownerId: uni.units.eng });
    ok(await write(uni, own.id, '', { title: 'Theirs' }, manager.session));
    for (const what of ['', 'retire', 'reactivate'] as const) {
      refused(await write(uni, others.id, what, what === '' ? { title: 'Taken' } : { reason: 'Taken' }, manager.session), 404, 'resource.not_found');
    }
    refused(await create(uni, { ownerId: uni.units.eng }, manager.session), 404, 'catalogue.unit_not_found');
    refused(await write(uni, own.id, '', { ownerId: uni.units.eng }, manager.session), 404, 'catalogue.unit_not_found');
    refused(await write(uni, others.id, '', { ownerId: uni.units.csc }, manager.session), 404, 'resource.not_found');
    ok(await write(uni, own.id, '', { ownerId: uni.units.phy }, manager.session));
    ok(await write(uni, own.id, 'retire', { reason: 'Not taught' }, manager.session));
    refused(await write(uni, own.id, 'reactivate', { reason: 'Taught', ownerId: uni.units.eng }, manager.session), 404, 'catalogue.unit_not_found');
    ok(await write(uni, own.id, 'reactivate', { reason: 'Taught' }, manager.session));
  });

  it('lists by code, a page at a time, with its filters', async () => {
    const i = await institution('college-of-education');
    const tag = await db(i).courseTag.findFirstOrThrow({ where: { key: 'seminar' }, select: { id: true } });
    const level = await db(i).courseLevel.findFirstOrThrow({ select: { id: true } });
    await made(i, { code: 'PHY 201', ownerId: i.units.phy, usualSemester: 1 });
    await made(i, { code: 'CSC 102', tagIds: [tag.id], usualSemester: 2 });
    await made(i, { code: 'ENG 101', ownerId: i.units.eng, levelId: level.id });
    await made(i, { code: 'CSC 101' });
    const first = ok(await read(i, 'courses?limit=3')).body;
    expect([first.data.map((c: Body) => c.code), first.page.hasMore]).toEqual([['CSC 101', 'CSC 102', 'ENG 101'], true]);
    const rest = ok(await read(i, `courses?limit=3&cursor=${first.page.nextCursor}`)).body;
    expect([rest.data.map((c: Body) => c.code), rest.page.hasMore]).toEqual([['PHY 201'], false]);
    const filter = async (q: string) => codes(await read(i, `courses?${q}`));
    expect(await filter(`unitId=${i.units.sci}`)).toEqual(['CSC 101', 'CSC 102', 'PHY 201']);
    expect(await filter(`tagId=${tag.id}`)).toEqual(['CSC 102']);
    expect(await filter(`levelId=${level.id}`)).toEqual(['ENG 101']);
    expect(await filter('semester=2')).toEqual(['CSC 102']);
    expect(await filter('unitId=nonsense')).toEqual([]);
    expect((await read(i, 'courses?cursor=nonsense')).status).toBe(400);
    // The next page misses nothing when the course this one ended with has left the list since.
    ok(await retire(i, first.data[2].id));
    expect(await filter(`limit=3&cursor=${first.page.nextCursor}`)).toEqual(['PHY 201']);
    // Another institution's course is no place to start from.
    expect((await read(uni, `courses?cursor=${first.page.nextCursor}`)).status).toBe(400);
  });
});

describe('[12] equivalences (Q19, Q20)', () => {
  const SENATE = { body: 'Senate', decidedOn: '2026-01-15', reference: 'SEN/2026/14' };
  const course = async (over: Body = {}, i = uni) => (await made(i, over)).id as string;
  const propose = (terms: Body, cookie = hod.session, headers = key()) =>
    call(uni.host, 'POST', '/api/v1/equivalences', { cookie, headers, body: { oneWay: false, appliesFrom: '2025/2026', reason: 'Renumbered', ...terms } });
  const proposed = async (terms: Body = {}) => ok(await propose({ passed: [await course()], countsAs: [await course()], ...terms }), 201).body;
  async function act(id: string, what: 'withdraw' | 'propose-end' | 'approve' | 'reject', body: Body | undefined, cookie: string): Promise<Res> {
    const { version } = await db(uni).courseEquivalence.findUniqueOrThrow({ where: { id }, select: { version: true } });
    return call(uni.host, 'POST', `/api/v1/equivalences/${id}/${what}`, { cookie, ...(body ? { body } : {}), headers: { 'if-match': `"v${String(version)}"` } });
  }
  const approve = (id: string, cookie = registrar.session) => act(id, 'approve', SENATE, cookie);
  const approved = async (terms: Body = {}) => ok(await approve((await proposed(terms)).id)).body;
  const end = (id: string, endsFrom: string, cookie = hod.session) => act(id, 'propose-end', { endsFrom, reason: 'Replaced' }, cookie);

  it('takes each shape, and shows the approver each side’s units', async () => {
    const [a, b, c, d] = [await course({ creditUnits: 2 }), await course({ creditUnits: 3 }), await course({ creditUnits: 1 }), await course()];
    expect(await proposed({ passed: [a], countsAs: [b] })).toMatchObject({ status: 'PROPOSED', passed: [{ id: a }], countsAs: [{ id: b }], passedUnits: 2, countsAsUnits: 3, programmes: [], approval: null });
    const split = await proposed({ passed: [b], countsAs: [a, c] });
    expect([split.countsAs.map((x: Body) => x.id).sort(), split.passedUnits, split.countsAsUnits]).toEqual([[a, c].sort(), 3, 3]);
    await proposed({ passed: [a, c], countsAs: [d], oneWay: true });
    refused(await propose({ passed: [a, b], countsAs: [c, d] }), 422, 'catalogue.equivalence.several_to_several');
    refused(await propose({ passed: [a], countsAs: [a] }), 422, 'catalogue.equivalence.course_repeated');
    refused(await propose({ passed: [d], countsAs: [a], appliesFrom: '2025/2027' }), 422, 'catalogue.session_invalid');
    refused(await propose({ passed: [d], countsAs: [uni.id] }), 404, 'catalogue.course_not_found');
    refused(await propose({ passed: [d], countsAs: [a], programmeIds: [uni.id] }), 404, 'catalogue.programme_not_found');
    expect((await propose({ passed: [], countsAs: [a] })).status).toBe(400);
  });

  it('is proposed for a course in one’s own unit, with any other, and by no one else', async () => {
    const [own, english, physics] = [await course(), await course({ ownerId: uni.units.eng }), await course({ ownerId: uni.units.phy })];
    await proposed({ passed: [english], countsAs: [own] });
    refused(await propose({ passed: [english], countsAs: [physics] }), 404, 'catalogue.course_not_found');
    const lecturer = await person(uni, 'LECTURER', uni.units.csc);
    expect((await propose({ passed: [english], countsAs: [own] }, lecturer.session)).status).toBe(403);
  });

  it('takes two people: no one approves or rejects their own, through the API or the database', async () => {
    const [a, b] = [await course(), await course()];
    const mine = ok(await propose({ passed: [a], countsAs: [b] }, registrar.session), 201).body;
    expect(mine.can).toEqual({ withdraw: true, proposeEnd: false, decide: false });
    refused(await approve(mine.id), 422, 'catalogue.equivalence.own_proposal');
    refused(await act(mine.id, 'reject', { reason: 'Changed my mind' }, registrar.session), 422, 'catalogue.equivalence.own_proposal');
    const decision = await db(uni).courseEquivalenceDecision.findFirstOrThrow({ where: { equivalenceId: mine.id } });
    const asApp = (f: Parameters<typeof withTenantTx<unknown>>[2]) => withTenantTx(appShard, uni.id, f);
    const decide = (data: object) => asApp((tx) => tx.courseEquivalenceDecision.update({ where: { id: decision.id }, data: { decidedAt: new Date(), ...data } }));
    const body = { status: 'APPROVED', body: 'Senate', decidedOn: new Date('2026-01-15') };
    const status = /course_equivalence_decision_status_check/;
    await expect(decide({ ...body, decidedById: registrar.id })).rejects.toThrow(status);
    await expect(decide({ status: 'REJECTED', rejectionReason: 'No', decidedById: registrar.id })).rejects.toThrow(status);
    await expect(decide({ ...body, decidedById: null })).rejects.toThrow(status);
    await expect(decide({ ...body, body: null, decidedById: hod.id })).rejects.toThrow(status);
    await expect(decide({ ...body, decidedOn: null, decidedById: hod.id })).rejects.toThrow(status);
    // Only its proposer withdraws it, and nobody is made its proposer afterwards.
    await expect(decide({ status: 'WITHDRAWN', decidedById: hod.id })).rejects.toThrow(status);
    await expect(decide({ ...body, decidedById: registrar.id, proposedById: hod.id })).rejects.toThrow(/permission denied/);
    await expect(db(uni).courseEquivalenceDecision.update({ where: { id: decision.id }, data: { proposedById: hod.id } })).rejects.toThrow(/what was proposed never changes/);
    // Nor is the equivalence approved without its decision, nor either written as already approved.
    await expect(asApp((tx) => tx.courseEquivalence.update({ where: { id: mine.id }, data: { status: 'APPROVED' } }))).rejects.toThrow(/what was decided/);
    await expect(asApp((tx) => tx.courseEquivalence.create({ data: { tenantId: uni.id, oneWay: false, appliesFrom: '2025/2026', status: 'APPROVED' } }))).rejects.toThrow(/starts as a proposal/);
    const second = await registrarToo();
    expect(ok(await approve(mine.id, second)).body).toMatchObject({ status: 'APPROVED', approval: SENATE });
  });

  const registrarToo = async () => (await person(uni, 'REGISTRAR')).session;

  it('approval needs the permission, a fresh step-up, and the body’s decision already made', async () => {
    const e = await proposed();
    expect((await approve(e.id, hod.session)).status).toBe(403);
    expect((await approve(e.id, uni.admin)).status).toBe(403);
    const plain = (await person(uni, 'REGISTRAR', undefined, false)).session;
    refused(await approve(e.id, plain), 428, 'auth.step_up_required');
    refused(await act(e.id, 'reject', { reason: 'No' }, plain), 428, 'auth.step_up_required');
    refused(await act(e.id, 'approve', { ...SENATE, decidedOn: daysAhead(1) }, registrar.session), 422, 'catalogue.equivalence.decided_future');
    refused(await act(e.id, 'approve', { ...SENATE, decidedOn: '2026-02-30' }, registrar.session), 422, 'catalogue.equivalence.decided_invalid');
    const done = ok(await approve(e.id)).body;
    expect(done).toMatchObject({ status: 'APPROVED', approval: SENATE, version: 1, proposals: [{ proposedBy: { id: hod.id }, decidedBy: { id: registrar.id }, reason: 'Renumbered' }] });
    refused(await approve(e.id, await registrarToo()), 409, 'catalogue.equivalence.not_waiting');
    const audit = await db(uni).auditEvent.findFirstOrThrow({ where: { action: 'catalogue.equivalence.approved', entityId: e.id } });
    expect([audit.actorId, audit.after]).toMatchObject([registrar.id, { ...SENATE, proposedById: hod.id }]);
  });

  it('is approved while another proposal naming its courses is being written, so the two can’t deadlock', async () => {
    const [a, b] = [await course(), await course()];
    const e = await proposed({ passed: [a], countsAs: [b] });
    // What a proposal's foreign keys hold until it commits.
    const done = await withTenantTx(appShard, uni.id, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM course WHERE id = ANY (${[a, b]}::uuid[]) FOR KEY SHARE`;
      return Promise.race([approve(e.id), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
    });
    expect(done?.status).toBe(200);
  });

  it('locks the codes of its courses, so a renumbered one is a new course', async () => {
    const c = await made(uni);
    const e = await proposed({ passed: [c.id] });
    ok(await write(uni, c.id, '', { code: code() }));
    ok(await approve(e.id));
    expect(ok(await read(uni, `courses/${c.id}`)).body.codeLocked).toBe(true);
    refused(await write(uni, c.id, '', { code: code() }), 409, 'catalogue.course.code_locked');
    // A second one leaves the first lock as it was; ending one unlocks nothing.
    const at = async () => (await db(uni).course.findUniqueOrThrow({ where: { id: c.id }, select: { codeLockedAt: true } })).codeLockedAt;
    const first = await at();
    const other = await approved({ passed: [c.id] });
    ok(await end(other.id, '2026/2027'));
    ok(await approve(other.id));
    expect(await at()).toEqual(first);
    // Rejecting or withdrawing one locks nothing.
    const free = await course();
    const no = await proposed({ passed: [free] });
    ok(await act(no.id, 'reject', { reason: 'Not the same learning' }, registrar.session));
    expect(ok(await read(uni, `courses/${free}`)).body.codeLocked).toBe(false);
  });

  it('an approved one is never edited: not its terms, its courses, its programmes or its decision', async () => {
    const e = await approved();
    const extra = await course();
    const asApp = (f: Parameters<typeof withTenantTx<unknown>>[2]) => withTenantTx(appShard, uni.id, f);
    const where = { equivalenceId: e.id };
    await expect(asApp((tx) => tx.courseEquivalence.update({ where: { id: e.id }, data: { appliesFrom: '2020/2021' } }))).rejects.toThrow(/permission denied/);
    await expect(asApp((tx) => tx.courseEquivalenceCourse.deleteMany({ where }))).rejects.toThrow(/permission denied/);
    await expect(asApp((tx) => tx.courseEquivalenceDecision.deleteMany({ where }))).rejects.toThrow(/permission denied/);
    await expect(asApp((tx) => tx.courseEquivalenceCourse.create({ data: { tenantId: uni.id, ...where, courseId: extra, side: 'PASSED' } }))).rejects.toThrow(/its terms never change/);
    await expect(asApp((tx) => tx.courseEquivalence.update({ where: { id: e.id }, data: { status: 'WITHDRAWN' } }))).rejects.toThrow(/what was decided/);
    await expect(asApp((tx) => tx.courseEquivalence.update({ where: { id: e.id }, data: { endsFrom: '2027/2028' } }))).rejects.toThrow(/as was decided/);
    await expect(asApp((tx) => tx.courseEquivalenceDecision.updateMany({ where, data: { body: 'Another body' } }))).rejects.toThrow(/a decision is made once/);
    // The tables' owner is refused too: these are triggers, not only grants.
    await expect(db(uni).courseEquivalence.update({ where: { id: e.id }, data: { oneWay: true } })).rejects.toThrow(/its terms never change/);
    await expect(db(uni).courseEquivalenceCourse.updateMany({ where, data: { side: 'PASSED' } })).rejects.toThrow(/its terms never change/);
  });

  it('[Q19] the database itself refuses several to several, and a proposal with an empty side', async () => {
    const all = [await course(), await course(), await course(), await course()];
    const raw = (sides: ('PASSED' | 'COUNTS_AS')[]) =>
      withTenantTx(appShard, uni.id, async (tx) => {
        const { id } = await tx.courseEquivalence.create({ data: { tenantId: uni.id, oneWay: false, appliesFrom: '2025/2026' }, select: { id: true } });
        await tx.courseEquivalenceCourse.createMany({ data: sides.map((side, i) => ({ tenantId: uni.id, equivalenceId: id, courseId: all[i] ?? '', side })) });
        await tx.courseEquivalenceDecision.create({ data: { tenantId: uni.id, equivalenceId: id, kind: 'APPROVAL', reason: 'Raw', proposedById: hod.id } });
      });
    for (const sides of [['PASSED', 'PASSED', 'COUNTS_AS', 'COUNTS_AS'], ['PASSED'], ['COUNTS_AS']] as ('PASSED' | 'COUNTS_AS')[][]) await expect(raw(sides)).rejects.toThrow(/one side is a single course/);
    await raw(['PASSED', 'PASSED', 'COUNTS_AS']);
  });

  it('is withdrawn by its proposer alone, and rejected with a reason; either may be proposed again', async () => {
    const [a, b] = [await course(), await course()];
    const e = await proposed({ passed: [a], countsAs: [b] });
    refused(await act(e.id, 'withdraw', undefined, registrar.session), 422, 'catalogue.equivalence.not_proposer');
    expect(ok(await act(e.id, 'withdraw', undefined, hod.session)).body).toMatchObject({ status: 'WITHDRAWN', can: { withdraw: false, proposeEnd: false, decide: false } });
    refused(await act(e.id, 'withdraw', undefined, hod.session), 409, 'catalogue.equivalence.not_waiting');
    refused(await approve(e.id), 409, 'catalogue.equivalence.not_waiting');
    const again = await proposed({ passed: [a], countsAs: [b] });
    expect(ok(await act(again.id, 'reject', { reason: 'Not the same learning' }, registrar.session)).body).toMatchObject({ status: 'REJECTED', approval: null, proposals: [{ rejectionReason: 'Not the same learning' }] });
    refused(await end(again.id, '2027/2028'), 409, 'catalogue.equivalence.not_approved');
    await proposed({ passed: [a], countsAs: [b] });
  });

  it('is ended once, from a session, by the same two people’s steps', async () => {
    const e = await approved();
    refused(await end(e.id, '2024/2025'), 422, 'catalogue.equivalence.end_before_start');
    const asked = ok(await end(e.id, '2027/2028')).body;
    expect(asked).toMatchObject({ status: 'APPROVED', endsFrom: null, end: null, proposals: [{ kind: 'END', status: 'PROPOSED', endsFrom: '2027/2028' }, { kind: 'APPROVAL' }] });
    refused(await end(e.id, '2028/2029'), 409, 'catalogue.equivalence.end_waiting');
    // Turned down, it stands, and its end can be asked for again.
    expect(ok(await act(e.id, 'reject', { reason: 'Still needed' }, registrar.session)).body).toMatchObject({ status: 'APPROVED', endsFrom: null });
    ok(await end(e.id, '2027/2028', registrar.session));
    refused(await approve(e.id), 422, 'catalogue.equivalence.own_proposal');
    expect(ok(await approve(e.id, await registrarToo())).body).toMatchObject({ status: 'APPROVED', endsFrom: '2027/2028', approval: SENATE, end: SENATE, can: { proposeEnd: false } });
    refused(await end(e.id, '2028/2029'), 409, 'catalogue.equivalence.ended');
    await expect(withTenantTx(appShard, uni.id, (tx) => tx.courseEquivalence.update({ where: { id: e.id }, data: { endsFrom: null } }))).rejects.toThrow(/as was decided/);
    await expect(
      withTenantTx(appShard, uni.id, (tx) => tx.courseEquivalenceDecision.create({ data: { tenantId: uni.id, equivalenceId: e.id, kind: 'END', endsFrom: '2029/2030', reason: 'Raw', proposedById: hod.id } })),
    ).rejects.toThrow(/hasn't been ended/);
  });

  it('isn’t proposed twice for the same people, even at once; after an end, or for other programmes, it is', async () => {
    const [a, b] = [await course(), await course()];
    const headers = key();
    const terms = { passed: [a], countsAs: [b] };
    const first = ok(await propose(terms, hod.session, headers), 201);
    const replay = ok(await propose(terms, hod.session, headers), 201);
    expect([replay.body.id, replay.headers['idempotent-replayed']]).toEqual([first.body.id, 'true']);
    refused(await propose(terms, registrar.session, headers), 409, 'catalogue.key_reused');
    refused(await propose({ passed: [b], countsAs: [a] }), 409, 'catalogue.equivalence.duplicate');
    ok(await approve(first.body.id));
    refused(await propose(terms), 409, 'catalogue.equivalence.duplicate');
    ok(await end(first.body.id, '2027/2028'));
    refused(await propose({ ...terms, appliesFrom: '2027/2028' }), 409, 'catalogue.equivalence.duplicate');
    ok(await approve(first.body.id));
    refused(await propose({ ...terms, appliesFrom: '2026/2027' }), 409, 'catalogue.equivalence.duplicate');
    ok(await propose({ ...terms, appliesFrom: '2027/2028' }), 201);
    const [c, d] = [await course(), await course()];
    const racing = await Promise.all([propose({ passed: [c], countsAs: [d] }), propose({ passed: [d], countsAs: [c] }), propose({ passed: [c], countsAs: [d] })]);
    expect(racing.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('may be limited to programmes', async () => {
    const programme = async () =>
      ok(
        await call(uni.host, 'POST', '/api/v1/programmes', { cookie: uni.admin, headers: key(), body: { name: `Programme ${letters()}`, qualificationId: uni.qualifications.get('bsc'), studyMode: 'FULL_TIME', ownerId: uni.units.csc, normalSemesters: 8 } }),
        201,
      ).body.id as string;
    const [p, q] = [await programme(), await programme()];
    const [a, b] = [await course(), await course()];
    expect((await proposed({ passed: [a], countsAs: [b], programmeIds: [p] })).programmes).toMatchObject([{ id: p }]);
    refused(await propose({ passed: [a], countsAs: [b], programmeIds: [q, p] }), 409, 'catalogue.equivalence.duplicate');
    refused(await propose({ passed: [a], countsAs: [b] }), 409, 'catalogue.equivalence.duplicate');
    refused(await propose({ passed: [a], countsAs: [b], programmeIds: [q, q] }), 422, 'catalogue.equivalence.programme_repeated');
    await proposed({ passed: [a], countsAs: [b], programmeIds: [q] });
  });

  it('can name a retired course', async () => {
    const old = await course();
    ok(await retire(uni, old));
    expect(await approved({ passed: [old] })).toMatchObject({ passed: [{ id: old, status: 'RETIRED' }] });
  });

  it('[Q24] everyone who reads courses sees the approved ones, without names or reasons; proposals only in scope', async () => {
    const i = await institution('polytechnic');
    const [reg, head, other, lecturer] = [await person(i, 'REGISTRAR'), await person(i, 'HOD', i.units.csc), await person(i, 'HOD', i.units.eng), await person(i, 'LECTURER', i.units.csc)];
    const [a, b, c, d] = [await course({}, i), await course({}, i), await course({}, i), await course({}, i)];
    const post = (path: string, cookie: string, body: Body | undefined, headers: Record<string, string>) => call(i.host, 'POST', `/api/v1/equivalences${path}`, { cookie, ...(body ? { body } : {}), headers });
    const between = async (x: string, y: string) => ok(await post('', head.session, { passed: [x], countsAs: [y], oneWay: false, appliesFrom: '2025/2026', reason: 'Renumbered' }, key()), 201).body.id as string;
    const v = (version: number) => ({ 'if-match': `"v${String(version)}"` });
    const [done, waiting, no] = [await between(a, b), await between(b, c), await between(c, d)];
    ok(await post(`/${done}/approve`, reg.session, SENATE, v(0)));
    ok(await post(`/${no}/reject`, reg.session, { reason: 'No' }, v(0)));
    const list = async (who: Person, q = '') => (ok(await read(i, `equivalences${q}`, who.session)).body.data as Body[]).map((e) => e.id);
    for (const insider of [reg, head]) {
      expect(await list(insider)).toEqual([waiting, done]);
      expect(await list(insider, '?show=TURNED_DOWN')).toEqual([no]);
      expect(await list(insider, '?show=WAITING')).toEqual([waiting]);
      expect(ok(await read(i, `equivalences/${waiting}`, insider.session)).body).toMatchObject({ detailed: true, proposals: [{ reason: 'Renumbered', proposedBy: { id: head.id } }] });
    }
    // What each may do with it: the proposer withdraws, the Registrar decides, and the Dean above them only reads.
    const dean = await person(i, 'DEAN', i.units.sci);
    const can = async (who: Person) => ok(await read(i, `equivalences/${waiting}`, who.session)).body.can;
    expect([await can(head), await can(reg), await can(dean)]).toEqual([
      { withdraw: true, proposeEnd: false, decide: false },
      { withdraw: false, proposeEnd: false, decide: true },
      { withdraw: false, proposeEnd: false, decide: false },
    ]);
    for (const outsider of [other, lecturer]) {
      expect(await list(outsider)).toEqual([done]);
      for (const show of ['WAITING', 'TURNED_DOWN']) expect(await list(outsider, `?show=${show}`)).toEqual([]);
      for (const id of [waiting, no]) refused(await read(i, `equivalences/${id}`, outsider.session), 404, 'resource.not_found');
      expect(ok(await read(i, `equivalences/${done}`, outsider.session)).body).toMatchObject({ detailed: false, proposals: [], approval: SENATE, can: { withdraw: false, proposeEnd: false, decide: false } });
    }
    expect(await list(head, `?courseId=${c}`)).toEqual([waiting]);
    expect(await list(lecturer, `?courseId=${c}`)).toEqual([]);
    // Another department's head can't end it, nor withdraw what waits; a proposed end isn't shown to them either.
    refused(await post(`/${done}/propose-end`, other.session, { endsFrom: '2027/2028', reason: 'x' }, v(1)), 404, 'resource.not_found');
    // Nor learn from a wrong version that there's something there.
    refused(await post(`/${waiting}/withdraw`, other.session, undefined, v(9)), 404, 'resource.not_found');
    ok(await post(`/${done}/propose-end`, head.session, { endsFrom: '2027/2028', reason: 'Replaced' }, v(1)));
    expect(await list(head, '?show=WAITING')).toEqual([waiting, done]);
    expect(await list(other, '?show=WAITING')).toEqual([]);
    expect(ok(await read(i, `equivalences/${done}`, other.session)).body).toMatchObject({ proposals: [], endsFrom: null });
    ok(await post(`/${done}/approve`, reg.session, SENATE, v(2)));
    expect([await list(other, '?show=ENDED'), await list(other, '?show=APPROVED')]).toEqual([[done], []]);
    expect((await post(`/${done}/propose-end`, head.session, { endsFrom: '2027/2028', reason: 'x' }, v(1))).status).toBe(412);
    const page = ok(await read(i, 'equivalences?limit=1', head.session)).body;
    expect([page.data[0].id, page.page.hasMore]).toEqual([waiting, true]);
    expect(await list(head, `?limit=1&cursor=${page.page.nextCursor}`)).toEqual([done]);
  });
});

describe('[D2] what waits for someone’s decision (the desk)', () => {
  it('counts what its list shows: someone else’s proposal, of an equivalence or its end, to those who approve', async () => {
    const i = await institution('university');
    const [head, first, second, lecturer] = [await person(i, 'HOD', i.units.csc), await person(i, 'REGISTRAR'), await person(i, 'REGISTRAR'), await person(i, 'LECTURER', i.units.csc)];
    const course = async () => (await made(i)).id as string;
    const propose = async (cookie: string) =>
      ok(await call(i.host, 'POST', '/api/v1/equivalences', { cookie, headers: key(), body: { passed: [await course()], countsAs: [await course()], oneWay: false, appliesFrom: '2025/2026', reason: 'Renumbered' } }), 201).body
        .id as string;
    async function act(id: string, what: 'approve' | 'propose-end' | 'withdraw', body: Body | undefined, cookie: string) {
      const { version } = await db(i).courseEquivalence.findUniqueOrThrow({ where: { id }, select: { version: true } });
      return ok(await call(i.host, 'POST', `/api/v1/equivalences/${id}/${what}`, { cookie, ...(body ? { body } : {}), headers: { 'if-match': `"v${String(version)}"` } }));
    }
    const toDecide = async (p: Person) => (ok(await read(i, 'equivalences?show=TO_DECIDE&limit=100', p.session)).body.data as { id: string; can: { decide: boolean } }[]);
    const desk = async (p: Person) => ok(await read(i, 'catalogue/desk', p.session)).body.equivalencesToDecide as number | null;
    const agree = async (p: Person) => {
      const rows = await toDecide(p);
      expect(rows.every((r) => r.can.decide)).toBe(true);
      expect(await desk(p)).toBe(rows.length);
      return rows.map((r) => r.id).sort();
    };

    const byHead = await propose(head.session);
    const byFirst = await propose(first.session);
    // Each registrar is shown what someone else proposed, and never their own; the count and the list agree.
    expect(await agree(first)).toEqual([byHead]);
    expect(await agree(second)).toEqual([byHead, byFirst].sort());
    // Those who don't approve are shown nothing and told no count.
    expect([await toDecide(head), await desk(head)]).toEqual([[], null]);
    expect([await toDecide(lecturer), await desk(lecturer)]).toEqual([[], null]);

    // Decided, it's off the list; a proposed end of it is back on; withdrawn, it's gone.
    await act(byHead, 'approve', { body: 'Senate', decidedOn: today(), reference: null }, first.session);
    expect(await agree(second)).toEqual([byFirst]);
    await act(byHead, 'propose-end', { endsFrom: '2027/2028', reason: 'Replaced' }, head.session);
    expect(await agree(first)).toEqual([byHead]);
    await act(byFirst, 'withdraw', undefined, first.session);
    expect(await agree(second)).toEqual([byHead]);

    // Another institution's registrar sees none of it: their session isn't this institution's, and their own list and
    // count leave it out.
    refused(await read(i, 'equivalences?show=TO_DECIDE', registrar.session), 401, 'auth.unauthenticated');
    refused(await read(i, 'catalogue/desk', registrar.session), 401, 'auth.unauthenticated');
    const theirs = ok(await read(uni, 'equivalences?show=TO_DECIDE&limit=100', registrar.session)).body.data as { id: string }[];
    expect(theirs.map((r) => r.id)).not.toContain(byHead);
    expect(ok(await read(uni, 'catalogue/desk', registrar.session)).body.equivalencesToDecide).toBe(theirs.length);
  });
});
