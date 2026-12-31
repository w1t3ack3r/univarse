/**
 * Spec 0050 PR C, acceptance 11 and 12: an institution's own colour, logo and letterhead, through the API and against the
 * database's own rules. On two institutions made for the run.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createPlatformClient, forTenant, withTenantTx, type PlatformClient } from '@univarse/db';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { CHANNELS, InvalidationBus } from '../../shared/infra/invalidation-bus.js';
import { app, appShard, call, db, institution, ok, person, refused, shard, startCatalogueTests, stopCatalogueTests, type Inst, type Res } from '../../testing/catalogue-harness.js';

type Person = Awaited<ReturnType<typeof person>>;
type Sheet = { name: string; motto: string | null; address: string[]; phones: string[]; email: string | null; website: string | null; colour: string | null; logoSha256: string | null; template: number };
type View = { preview: Sheet; fingerprint: string; draft: { savedBy: { id: string } } | null; changed: string[]; versions: { number: number; publishedBy: { id: string }; sheet: Sheet }[]; version: number; canManage: boolean };

let a: Inst;
let b: Inst;
let registrar: Person;
let unstepped: Person;
/** Holds what every role holds, across the whole institution, and doesn't see Settings. */
let management: Person;
let platform: PlatformClient;
/** The tenant API's own role on the platform database. */
let appPlatform: PlatformClient;

/** A PNG's signature and header, with distinct trailing bytes for each marker. */
const png = (marker: number, width = 64) => {
  const out = Buffer.alloc(8 + 25 + 4, 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out, 0);
  out.writeUInt32BE(13, 8);
  out.write('IHDR', 12, 'ascii');
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(32, 20);
  out.writeUInt32BE(marker, 33);
  return out;
};
const sha = (x: Buffer) => createHash('sha256').update(x).digest('hex');
const tag = (v: number) => ({ 'if-match': `"v${String(v)}"` });
const colour = (primaryColor: string | null, i = a, cookie = registrar.session) => call(i.host, 'PUT', '/api/v1/branding/colour', { cookie, body: { primaryColor } });
const logo = (bytes: Buffer, i = a, cookie = registrar.session) => call(i.host, 'PUT', '/api/v1/branding/logo', { cookie, body: { base64: bytes.toString('base64') } });
const removeLogo = () => call(a.host, 'DELETE', '/api/v1/branding/logo', { cookie: registrar.session });
const profile = async (i = a) => (await call(i.host, 'GET', '/api/v1/tenant/public-profile')).body.branding as { primaryColor: string | null; textColor: string | null; logoSha256: string | null };
const row = (i: Inst) => platform.tenantBranding.findUnique({ where: { tenantId: i.id } });
const audits = (i: Inst, prefix: string) => db(i).auditEvent.findMany({ where: { action: { startsWith: prefix } }, orderBy: { seq: 'asc' } });

const letterhead = async (i = a, cookie = registrar.session) => ok(await call(i.host, 'GET', '/api/v1/letterhead', { cookie })).body as View;
const WORDS = { motto: 'Knowledge for service', address: ['P.M.B. 1234', 'Ibadan, Oyo State'], phones: ['+234 803 123 4567'], email: 'registry@example.edu.ng', website: 'www.example.edu.ng' };
const saveDraft = async (body: object, version?: number, cookie = registrar.session): Promise<Res> => call(a.host, 'PUT', '/api/v1/letterhead/draft', { cookie, body: { ...WORDS, ...body }, headers: tag(version ?? (await letterhead()).version) });
const publish = async (over: { fingerprint?: string; version?: number; cookie?: string } = {}): Promise<Res> => {
  const now = await letterhead();
  return call(a.host, 'POST', '/api/v1/letterhead/publish', { cookie: over.cookie ?? registrar.session, body: { fingerprint: over.fingerprint ?? now.fingerprint }, headers: tag(over.version ?? now.version) });
};

beforeAll(async () => {
  await startCatalogueTests('cur-brand-');
  platform = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  appPlatform = createPlatformClient(process.env.PLATFORM_DATABASE_URL!);
  [a, b] = [await institution('university'), await institution('university')];
  [registrar, unstepped, management] = [await person(a, 'REGISTRAR'), await person(a, 'REGISTRAR', undefined, false), await person(a, 'MANAGEMENT_VIEWER')];
}, 120_000);
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await Promise.all([platform.$disconnect(), appPlatform.$disconnect()]);
  await stopCatalogueTests();
}, 60_000);

describe('the colour and logo (acceptance 11)', () => {
  it('a Registrar sets the colour: seen at once on the public pages, recorded with who and what, told to the other instances', async () => {
    await profile(); // cached
    const told = vi.spyOn(app.get(InvalidationBus), 'publish');
    expect(ok(await colour('#0B3D91')).body).toEqual({ primaryColor: '#0B3D91', textColor: '#FFFFFF', logoSha256: null });
    expect(await profile()).toMatchObject({ primaryColor: '#0B3D91', textColor: '#FFFFFF' });
    expect(told).toHaveBeenCalledWith(CHANNELS.tenants, a.id);
    const last = (await audits(a, 'branding.')).at(-1)!;
    expect(last).toMatchObject({ action: 'branding.colour_changed', actorId: registrar.id, entityId: a.id, before: { primaryColor: null }, after: { primaryColor: '#0B3D91' } });
  });

  it('the console’s checks hold: an unreadable colour, another format, and a file that isn’t a small PNG or WebP', async () => {
    const before = await row(a);
    refused(await colour('#808080'), 422, 'tenant.color_contrast');
    refused(await colour('blue'), 400, 'request.invalid');
    refused(await logo(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), 422, 'tenant.logo_refused');
    refused(await logo(png(1, 2000)), 422, 'tenant.logo_refused');
    refused(await logo(Buffer.concat([png(1), Buffer.alloc(262_144)])), 422, 'tenant.logo_refused');
    expect(await row(a)).toEqual(before);
  });

  it('a logo is served on the institution’s own host; the audit entry holds its hash, never the image', async () => {
    const one = png(1);
    expect(ok(await logo(one)).body).toMatchObject({ primaryColor: '#0B3D91', logoSha256: sha(one) });
    const served = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: '/api/v1/tenant/logo', headers: { host: a.host } });
    expect([served.statusCode, served.headers['content-type'], sha(served.rawPayload)]).toEqual([200, 'image/png', sha(one)]);
    const last = (await audits(a, 'branding.')).at(-1)!;
    expect([last.action, last.before, last.after]).toEqual(['branding.logo_changed', { logoSha256: null }, { logoSha256: sha(one) }]);
    expect(await row(b)).toBeNull();
    expect((await profile(b)).logoSha256).toBeNull();
  });

  it('saving what’s there already changes and records nothing', async () => {
    const [before, count] = [await row(a), (await audits(a, 'branding.')).length];
    ok(await colour('#0B3D91'));
    ok(await logo(png(1)));
    expect([await row(a), (await audits(a, 'branding.')).length]).toEqual([before, count]);
  });

  it('a failed audit undoes the change: the colour, a new logo, and a removed one', async () => {
    const before = await row(a);
    const failing = () => vi.spyOn(app.get(AuditWriter), 'write').mockRejectedValueOnce(new Error('shard unavailable'));
    for (const change of [() => colour('#5A1E5A'), () => logo(png(2)), removeLogo]) {
      failing();
      expect((await change()).status).toBe(500);
      const now = await row(a);
      expect({ ...now, updatedAt: null }).toEqual({ ...before, updatedAt: null });
      expect(await profile()).toMatchObject({ primaryColor: '#0B3D91', logoSha256: sha(png(1)) });
    }
  });

  it('the undo leaves a change someone else made meanwhile', async () => {
    vi.spyOn(app.get(AuditWriter), 'write').mockImplementationOnce(async () => {
      await platform.tenantBranding.update({ where: { tenantId: a.id }, data: { primaryColor: '#1A3A6B', updatedBy: randomUUID() } });
      throw new Error('shard unavailable');
    });
    expect((await colour('#5A1E5A')).status).toBe(500);
    expect((await row(a))?.primaryColor).toBe('#1A3A6B');
    ok(await colour('#0B3D91'));
  });

  it('the undo still puts the colour back when someone changed the logo meanwhile, and leaves their logo and name', async () => {
    const console_ = randomUUID();
    const theirs = png(5);
    const was = await row(a);
    vi.spyOn(app.get(AuditWriter), 'write').mockImplementationOnce(async () => {
      await platform.tenantBranding.update({ where: { tenantId: a.id }, data: { logo: new Uint8Array(theirs), logoMime: 'image/png', logoSha256: sha(theirs), updatedBy: console_ } });
      throw new Error('shard unavailable');
    });
    expect((await colour('#5A1E5A')).status).toBe(500);
    expect(await row(a)).toMatchObject({ primaryColor: was!.primaryColor, logoSha256: sha(theirs), updatedBy: console_ });
    ok(await logo(png(1)));
  });

  it('needs the permission and a fresh code, and only reaches the web address’s own institution', async () => {
    refused(await colour('#5A1E5A', a, unstepped.session), 428, 'auth.step_up_required');
    refused(await logo(png(3), a, unstepped.session), 428, 'auth.step_up_required');
    refused(await colour('#5A1E5A', a, management.session), 403, 'auth.forbidden');
    refused(await colour('#5A1E5A', b), 401, 'auth.unauthenticated'); // A's session means nothing at B
    refused(await call(a.host, 'PUT', '/api/v1/branding/colour', { cookie: registrar.session, body: { primaryColor: '#5A1E5A', tenantId: b.id } }), 400, 'request.invalid');
    expect(await row(b)).toBeNull();
  });

  it('the app’s database role can change these columns and nothing more', async () => {
    const as = (sql: string) => appPlatform.$executeRawUnsafe(sql).then(() => 'done', (e: unknown) => (/permission denied/.test(String(e)) ? 'refused' : String(e)));
    expect(await as(`DELETE FROM tenant_branding WHERE tenant_id = '${a.id}'`)).toBe('refused');
    expect(await as(`UPDATE tenant_branding SET tenant_id = '${b.id}' WHERE tenant_id = '${a.id}'`)).toBe('refused');
  });
});

describe('the letterhead (acceptance 12)', () => {
  it('starts empty, with the institution’s own name, colour and logo; it can’t be published without an address', async () => {
    const v = await letterhead();
    expect(v).toMatchObject({ preview: { motto: null, address: [], colour: '#0B3D91', logoSha256: sha(png(1)), template: 1 }, draft: null, changed: [], versions: [], version: 0, canManage: true });
    expect(v.preview.name).toMatch(/^Catalogue Test /);
    refused(await publish(), 422, 'letterhead.incomplete');
    expect(await db(a).letterheadVersion.count()).toBe(0);
  });

  it('a draft is kept as it’ll be printed, and only its fields’ names are recorded', async () => {
    const v = ok(await saveDraft({ motto: '  Knowledge  for service ', website: 'https://www.example.edu.ng/', email: 'Registry@Example.edu.ng', phones: ['+234 803 123 4567', ''], address: ['P.M.B. 1234', '  ', 'Ibadan, Oyo State'] })).body as View;
    expect(v.preview).toMatchObject(WORDS);
    expect(v).toMatchObject({ version: 1, versions: [], draft: { savedBy: { id: registrar.id } } });
    const [saved] = await audits(a, 'letterhead.');
    expect(saved).toMatchObject({ action: 'letterhead.draft_saved', after: { changed: ['motto', 'address', 'phones', 'email', 'website'], version: 1 } });
    expect(JSON.stringify(saved!.after)).not.toContain('example.edu.ng');
    // The same again is no change.
    expect((ok(await saveDraft({})).body as View).version).toBe(1);
  });

  it('refuses hidden characters, too many lines, and an address that isn’t one', async () => {
    for (const bad of [{ motto: 'Two\nlines' }, { motto: 'Hidden\u200Bmark' }, { motto: 'x'.repeat(121) }, { address: ['1', '2', '3', '4', '5'] }, { address: ['x'.repeat(81)] }, { phones: ['call us'] }, { email: 'registry' }, { website: 'javascript:alert(1)' }, { other: 'field' }])
      refused(await saveDraft(bad), 400, 'request.invalid');
  });

  it('publishing keeps exactly what the preview showed, as version 1', async () => {
    const seen = await letterhead();
    const v = ok(await publish()).body as View;
    expect(v.versions).toEqual([{ number: 1, publishedAt: expect.any(String), publishedBy: { id: registrar.id, displayName: expect.any(String) }, sheet: seen.preview }]);
    expect(v).toMatchObject({ draft: null, changed: [], preview: seen.preview });
    expect((await audits(a, 'letterhead.')).at(-1)).toMatchObject({ action: 'letterhead.published', actorId: registrar.id, after: { number: 1, fingerprint: seen.fingerprint } });
    refused(await publish(), 409, 'letterhead.unchanged');
  });

  it('a new logo or colour leaves version 1 as it was, and shows it’s out of date; publishing makes version 2', async () => {
    const was = (await letterhead()).versions[0]!;
    ok(await logo(png(7)));
    ok(await colour('#5A1E5A'));
    const v = await letterhead();
    expect([v.changed, v.versions]).toEqual([['colour', 'logo'], [was]]);
    expect((ok(await publish()).body as View).versions.map((x) => [x.number, x.sheet.colour, x.sheet.logoSha256])).toEqual([[2, '#5A1E5A', sha(png(7))], [1, '#0B3D91', sha(png(1))]]);
    const served = async (n: string) => {
      const r = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url: `/api/v1/letterhead/versions/${n}/logo`, headers: { host: a.host, cookie: registrar.session } });
      return [r.statusCode, r.statusCode === 200 ? sha(r.rawPayload) : null];
    };
    expect(await Promise.all(['1', '2', '3', '0', 'x', '99999999999'].map(served))).toEqual([[200, sha(png(1))], [200, sha(png(7))], [404, null], [404, null], [404, null], [404, null]]);
  });

  it('what wasn’t seen is never published: a colour changed after the page opened, and an older page', async () => {
    const open = await letterhead();
    ok(await colour('#0B3D91'));
    refused(await publish({ fingerprint: open.fingerprint }), 412, 'precondition.failed');
    ok(await saveDraft({ motto: 'Another motto' }));
    refused(await publish({ version: open.version }), 412, 'precondition.failed');
    refused(await saveDraft({ motto: 'Lost' }, open.version), 412, 'precondition.failed');
    refused(await call(a.host, 'POST', '/api/v1/letterhead/publish', { cookie: registrar.session, body: { fingerprint: open.fingerprint } }), 428, 'precondition.required');
    expect((await letterhead()).versions).toHaveLength(2);
  });

  it('two publishing at once make one version', async () => {
    const now = await letterhead();
    const both = await Promise.all([publish({ version: now.version, fingerprint: now.fingerprint }), publish({ version: now.version, fingerprint: now.fingerprint })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 412]);
    expect((await letterhead()).versions.map((v) => v.number)).toEqual([3, 2, 1]);
  });

  it('an audit that can’t be written publishes nothing', async () => {
    ok(await saveDraft({ motto: 'Not yet' }));
    vi.spyOn(app.get(AuditWriter), 'write').mockRejectedValueOnce(new Error('no audit'));
    expect((await publish()).status).toBe(500);
    expect(await letterhead()).toMatchObject({ draft: { savedBy: { id: registrar.id } }, versions: [{ number: 3 }, { number: 2 }, { number: 1 }] });
  });

  it('the database refuses any change to a published version, a skipped number, a second draft and a draft with a number', async () => {
    const d = forTenant(appShard, a.id);
    const one = await d.letterheadVersion.findFirstOrThrow({ where: { number: 1 } });
    const said = (p: Promise<unknown>) => p.then(() => 'done', (e: unknown) => String(e));
    expect(await said(d.letterheadVersion.update({ where: { id: one.id }, data: { motto: 'Changed' } }))).toMatch(/never changes/);
    expect(await said(d.letterheadVersion.update({ where: { id: one.id }, data: { status: 'DRAFT' } }))).toMatch(/never changes/);
    expect(await said(d.letterheadVersion.delete({ where: { id: one.id } }))).toMatch(/permission denied/);
    // The tables' owner can't change one either.
    expect(await said(db(a).letterheadVersion.update({ where: { id: one.id }, data: { motto: 'Changed' } }))).toMatch(/never changes/);
    const { id: _, createdAt: __, updatedAt: ___, ...copy } = one;
    const published = { ...copy, logo: one.logo ? new Uint8Array(one.logo) : null };
    expect(await said(d.letterheadVersion.create({ data: { ...published, number: 9 } }))).toMatch(/Unique constraint|next number/);
    expect(await said(d.letterheadVersion.create({ data: { ...published, number: 4, logoSha256: sha(png(9)) } }))).toMatch(/logo_check/);
    expect(await said(d.letterheadVersion.create({ data: { ...published, number: 4, address: [] } }))).toMatch(/status_check/);
    const draft = { tenantId: a.id, address: ['x'], phones: [], updatedById: registrar.id };
    expect(await said(d.letterheadVersion.create({ data: draft }))).toMatch(/Unique constraint/); // one is saved already
    expect(await said(forTenant(appShard, b.id).letterheadVersion.create({ data: { ...draft, tenantId: b.id, colour: '#0B3D91' } }))).toMatch(/status_check/);
  });

  it('needs the permission and a fresh code; another institution’s letterhead is never seen or touched', async () => {
    refused(await saveDraft({ motto: 'No' }, undefined, unstepped.session), 428, 'auth.step_up_required');
    refused(await publish({ cookie: unstepped.session }), 428, 'auth.step_up_required');
    refused(await call(a.host, 'GET', '/api/v1/letterhead', { cookie: management.session }), 403, 'auth.forbidden');
    refused(await call(a.host, 'GET', '/api/v1/letterhead/versions/1/logo', { cookie: management.session }), 403, 'auth.forbidden');
    expect(await letterhead(b, b.admin)).toMatchObject({ draft: null, versions: [], preview: { motto: null, colour: null } });
    expect((await call(b.host, 'GET', '/api/v1/letterhead/versions/1/logo', { cookie: b.admin })).status).toBe(404);
    expect(await withTenantTx(appShard, b.id, (tx) => tx.letterheadVersion.count())).toBe(0);
  });

  it('shows the latest 20 of more', async () => {
    const last = (await letterhead()).versions[0]!;
    const from = await db(a).letterheadVersion.findFirstOrThrow({ where: { number: last.number } });
    const { id: _, createdAt: __, updatedAt: ___, ...copy } = from;
    for (let n = last.number + 1; n <= 22; n++) await forTenant(shard, a.id).letterheadVersion.create({ data: { ...copy, logo: from.logo ? new Uint8Array(from.logo) : null, number: n, motto: randomBytes(4).toString('hex') } });
    const { versions } = await letterhead();
    expect([versions.length, versions[0]?.number, versions.at(-1)?.number]).toEqual([20, 22, 3]);
  });
});
