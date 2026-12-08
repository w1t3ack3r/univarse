/**
 * Spec 0044 acceptance 16 (spec 0043's acceptance 9) and Q-A2's measurement: 50,000 staff rows, as an HR roll keeps
 * them (a full name, ranks, department codes, emails in capitals, phones starting with 0), read and checked in under 5
 * minutes; the workbook's parts measured against the scanner's limits (ClamAV's MaxFileSize 25 MB a part, MaxScanSize
 * 100 MB in all). It annotates the run with counts, sizes and times only, never a value.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { TextReader, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { keyProviderFrom, provisionTenantKey } from '@univarse/crypto';
import { createPlatformClient, createTenantShardClient, forTenant, projectStaff, projectUnitTypes, seedTenantBase, withTenantTx, type PlatformClient, type TenantShardClient } from '@univarse/db';
import { staffProjection, TEMPLATES } from '@univarse/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../config/config.js';
import { testTree, type TestUnit } from '../../testing/org-units.js';
import { pruneTestTenants } from '../../testing/tenant-cleanup.js';
import { WorkerModule } from '../../worker.module.js';
import { FileStorage } from '../files/file-storage.js';
import { XLSX_MIME } from '../files/file-types.js';
import { ImportRunner } from '../imports/import-runner.js';
import { ImporterRegistry } from '../imports/importer.js';
import { STAGE_ROWS } from '../imports/imports.service.js';
import { columnName, writeXlsx, xmlText } from '../imports/xlsx-write.js';

const rootEnv = new URL('../../../../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const PREFIX = 'sim-speed-';
const ROWS = 50_000;
const DEPARTMENTS = 40;
const FIVE_MINUTES = 5 * 60_000;
const MiB = 1024 * 1024;

let worker: INestApplicationContext;
let runner: ImportRunner;
let storage: FileStorage;
let migrator: PlatformClient;
let shard: TenantShardClient;
let poolId: string;

beforeAll(async () => {
  migrator = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  shard = createTenantShardClient(process.env.TENANT_POOL_01_MIGRATOR_URL!);
  poolId = (await migrator.shard.findUniqueOrThrow({ where: { name: 'pool-01' }, select: { id: true } })).id;
  worker = await NestFactory.createApplicationContext(
    WorkerModule.forRoot(loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent', IMPORT_INTERVAL_MS: '0', EXPORT_INTERVAL_MS: '0', OFFBOARDING_INTERVAL_MS: '0', NOTICE_RELAY_INTERVAL_MS: '0', NOTICE_COUNT_INTERVAL_MS: '0' }, 'worker'), { mailer: { send: () => Promise.resolve() }, subscribe: false }),
    { logger: false },
  );
  runner = worker.get(ImportRunner);
  storage = worker.get(FileStorage);
}, 60_000);

afterAll(async () => {
  for (const t of await migrator.tenant.findMany({ where: { slug: { startsWith: PREFIX } }, select: { id: true } })) {
    for (const key of await storage.listKeys(storage.clean, `tenants/${t.id}/`, 100)) await storage.remove(storage.clean, key);
    await migrator.platformTenantImport.deleteMany({ where: { tenantId: t.id } });
  }
  await Promise.all([shard.$disconnect(), migrator.$disconnect()]);
  await pruneTestTenants({ platformMigratorUrl: process.env.PLATFORM_MIGRATOR_URL, tenantMigratorUrl: process.env.TENANT_POOL_01_MIGRATOR_URL }, PREFIX);
  await worker.close();
}, 300_000);

/** Each part's size unpacked: the largest, and all of them. */
async function parts(file: Buffer): Promise<{ largest: number; total: number }> {
  const zip = new ZipReader(new Uint8ArrayReader(new Uint8Array(file)));
  const entries = await zip.getEntries();
  await zip.close();
  return { largest: Math.max(...entries.map((e) => e.uncompressedSize)), total: entries.reduce((a, e) => a + e.uncompressedSize, 0) };
}

/** The same workbook as Excel saves it: its one sheet's strings in `xl/sharedStrings.xml`, a whole number as a number. */
async function asExcelSaves(file: Buffer, rows: readonly (readonly string[])[]): Promise<Buffer> {
  const index = new Map<string, number>();
  const strings: string[] = [];
  const cells: string[] = [];
  rows.forEach((row, r) => {
    const n = String(r + 1);
    cells.push(`<row r="${n}">`);
    row.forEach((v, c) => {
      const ref = `${columnName(c)}${n}`;
      if (/^[1-9]\d{0,8}$/.test(v)) cells.push(`<c r="${ref}"><v>${v}</v></c>`);
      else {
        let i = index.get(v);
        if (i === undefined) {
          i = strings.length;
          index.set(v, i);
          strings.push(v);
        }
        cells.push(`<c r="${ref}" t="s"><v>${String(i)}</v></c>`);
      }
    });
    cells.push('</row>');
  });
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${cells.join('')}</sheetData></worksheet>`;
  const sst = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${String(rows.length * (rows[0]?.length ?? 0))}" uniqueCount="${String(strings.length)}">${strings.map((x) => `<si><t>${xmlText(x)}</t></si>`).join('')}</sst>`;
  const from = new ZipReader(new Uint8ArrayReader(new Uint8Array(file)));
  const out = new Uint8ArrayWriter();
  const to = new ZipWriter(out);
  for (const e of await from.getEntries()) {
    if (e.directory) continue;
    let body = await e.getData(new TextWriter());
    if (e.filename === 'xl/worksheets/sheet1.xml') body = sheet;
    if (e.filename === '[Content_Types].xml') body = body.replace('</Types>', '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>');
    if (e.filename === 'xl/_rels/workbook.xml.rels') body = body.replace('</Relationships>', '<Relationship Id="rIdSst" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>');
    await to.add(e.filename, new TextReader(body));
  }
  await to.add('xl/sharedStrings.xml', new TextReader(sst));
  await from.close();
  await to.close();
  return Buffer.from(await out.getData());
}

describe('[16] 50,000 staff rows', () => {
  it('are read and checked in under 5 minutes, and the workbook’s parts are within the scanner’s limits (Q-A2)', async ({ annotate }) => {
    const slug = `${PREFIX}${randomBytes(4).toString('hex')}`;
    const t = await migrator.tenant.create({ data: { slug, legalName: `Staff Speed Test ${slug}`, shortName: 'SST', type: 'UNIVERSITY', ownership: 'PRIVATE', status: 'ACTIVE', shardId: poolId }, select: { id: true } });
    await migrator.tenantDomain.create({ data: { tenantId: t.id, hostname: `${slug}.univarse.localhost`, kind: 'SUBDOMAIN', verifiedAt: new Date() } });
    await provisionTenantKey(migrator, keyProviderFrom(loadConfig({ ...process.env, NODE_ENV: 'test' })), t.id);
    const roles = await withTenantTx(shard, t.id, async (tx) => {
      const ids = await seedTenantBase(tx, t.id, `Staff Speed Test ${slug}`);
      await projectUnitTypes(tx, t.id, TEMPLATES.university.profile.unitTypes);
      await projectStaff(tx, t.id, staffProjection(TEMPLATES.university.profile));
      return ids;
    });
    const tree: TestUnit[] = [{ ref: 'SCI', type: 'faculty', name: 'Faculty of Science', code: 'SCI' }];
    for (let d = 1; d <= DEPARTMENTS; d++) tree.push({ ref: `D${String(d)}`, type: 'department', name: `Department ${String(d)}`, code: `D${String(d).padStart(2, '0')}`, parent: 'SCI' });
    await testTree(shard, t.id, tree);
    const db = forTenant(shard, t.id);
    const registrar = await db.userAccount.create({ data: { tenantId: t.id, username: `SS-${randomBytes(3).toString('hex').toUpperCase()}`, displayName: 'Registrar', status: 'ACTIVE' }, select: { id: true } });
    await db.roleAssignment.create({ data: { tenantId: t.id, userId: registrar.id, roleId: roles.get('REGISTRAR')!, scopeType: 'INSTITUTION' } });
    const ranks = (await db.staffRank.findMany({ where: { status: 'ACTIVE' }, select: { name: true } })).map((r) => r.name);
    const types = (await db.employmentType.findMany({ where: { status: 'ACTIVE' }, select: { name: true } })).map((r) => r.name);
    expect(ranks.length).toBeGreaterThan(5);

    // The roll: synthetic people, every one distinct; surnames in capitals (a certain split), as many rolls keep them.
    const letters = (i: number) => {
      let s = '';
      for (let k = i + 1; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
      return s;
    };
    const heading = ['S/N', 'Staff No.', 'Name', 'Rank', 'Dept', 'Email', 'Phone', 'Employment'];
    const rows: string[][] = [heading];
    for (let i = 0; i < ROWS; i++) {
      const no = `PU/AC/${String(i + 1).padStart(5, '0')}`;
      rows.push([String(i + 1), no, `Ada ${letters(i)}SON`, ranks[i % ranks.length]!, `D${String((i % DEPARTMENTS) + 1).padStart(2, '0')}`, `STAFF${String(i + 1)}@EXAMPLE.TEST`, `080${String(10_000_000 + i).padStart(8, '0')}`, types[i % types.length]!]);
    }
    const bytes = await writeXlsx([{ name: 'Nominal roll', rows }]);

    // Q-A2: the parts unpacked, against ClamAV's limits (our writer keeps strings inline: Excel's shared strings make
    // the sheet part smaller, so this is the larger case).
    const inline = await parts(bytes);
    // As Excel saves the same roll: the strings shared, the serial number a number.
    const excel = await asExcelSaves(bytes, rows);
    const shared = await parts(excel);
    for (const [form, file, m] of [['inline strings (UniVarse’s writer)', bytes, inline], ['shared strings (as Excel saves it)', excel, shared]] as const) {
      await annotate(`${String(ROWS)} rows, ${form}: the file ${(file.length / MiB).toFixed(1)} MiB, its largest part ${(m.largest / MiB).toFixed(1)} MiB unpacked, ${(m.total / MiB).toFixed(1)} MiB in all`);
    }
    expect(shared.largest).toBeLessThan(25 * MiB);
    expect(shared.total).toBeLessThan(100 * MiB);

    const fileId = randomUUID();
    const key = `tenants/${t.id}/c/${fileId}/${randomUUID()}`;
    await storage.put(storage.clean, key, excel, XLSX_MIME);
    await db.fileObject.create({
      data: { id: fileId, tenantId: t.id, bucketKey: key, cleanKey: key, originalName: 'roll.xlsx', mime: XLSX_MIME, sizeBytes: BigInt(excel.length), state: 'CLEAN', sha256: createHash('sha256').update(excel).digest(), detectedType: XLSX_MIME, ownerType: 'import', uploadedById: registrar.id },
    });
    const job = await db.importJob.create({
      data: { tenantId: t.id, importer: 'staff.profiles', fileId, fileSha256: new Uint8Array(createHash('sha256').update(excel).digest()), createdBy: registrar.id, state: 'READING', expiresAt: new Date(Date.now() + 86_400_000) },
      select: { id: true },
    });
    const tref = { id: t.id, shardId: poolId };
    const state = async () => (await db.importJob.findUniqueOrThrow({ where: { id: job.id }, select: { state: true } })).state;

    const started = performance.now();
    await runner.step(tref, job.id, 'READING');
    const read = performance.now();
    expect(await state()).toBe('MAPPING');
    // No transaction writes more than its share, so none nears the limit on how long one may take (each has its own xmin).
    const written = async () => {
      const each = await withTenantTx(shard, t.id, (tx) => tx.$queryRaw<{ rows: number }[]>`SELECT count(*)::int AS rows FROM import_row WHERE import_id = ${job.id}::uuid GROUP BY xmin::text`);
      return { all: each.reduce((a, x) => a + x.rows, 0), most: Math.max(...each.map((x) => x.rows)) };
    };
    expect(await written()).toEqual({ all: ROWS + 1, most: STAGE_ROWS });
    // As the bridge would map it: the full name split, the department by code.
    const layout = { kind: 'staff', staffNumber: { column: 1 }, fullName: { column: 2 }, rank: { column: 3 }, unit: { column: 4 }, email: { column: 5 }, phone: { column: 6 }, employmentType: { column: 7 } };
    await db.importJob.update({ where: { id: job.id }, data: { state: 'VALIDATING', mapping: { sheet: 0, headerRow: 1, layout }, version: { increment: 1 } } });
    const mapped = performance.now();
    await runner.step(tref, job.id, 'VALIDATING');
    const checked = performance.now();
    const done = await db.importJob.findUniqueOrThrow({ where: { id: job.id }, select: { state: true, rows: true, toCreate: true, errors: true, held: true } });
    await annotate(`read ${((read - started) / 1000).toFixed(1)} s, checked ${((checked - mapped) / 1000).toFixed(1)} s`);
    expect(done).toMatchObject({ state: 'PREVIEW_READY', rows: ROWS, toCreate: ROWS, errors: 0 });
    expect(done.held).toBeNull();
    expect(await written()).toEqual({ all: ROWS + 1, most: STAGE_ROWS });
    expect(read - started + (checked - mapped)).toBeLessThan(FIVE_MINUTES);

    // Its commit is planned the same way, and its first batch written; it stops there, as each batch is like the one before.
    await db.importJob.update({ where: { id: job.id }, data: { state: 'COMMITTING', committedBy: registrar.id, committedAt: new Date(), takesEffect: new Date('2026-12-01'), commitKey: randomUUID(), skipErrors: false, attempts: 0 } });
    const importer = worker.get(ImporterRegistry).get('staff.profiles')!;
    const write = importer.commit.bind(importer);
    let batches = 0;
    const spy = vi.spyOn(importer, 'commit').mockImplementation((...args) => (++batches === 2 ? Promise.reject(new Error('the second batch')) : write(...args)));
    const asked = performance.now();
    await runner.step(tref, job.id, 'COMMITTING');
    await annotate(`planned, with a batch written, ${((performance.now() - asked) / 1000).toFixed(1)} s`);
    spy.mockRestore();
    expect(await db.importJob.findUniqueOrThrow({ where: { id: job.id }, select: { state: true, batches: true, batchesDone: true } })).toEqual({ state: 'COMMITTING', batches: ROWS / 100, batchesDone: 1 });
    expect(await db.staffProfile.count()).toBe(100);
    expect(await written()).toEqual({ all: ROWS + 1, most: STAGE_ROWS });
  }, 600_000);
});
