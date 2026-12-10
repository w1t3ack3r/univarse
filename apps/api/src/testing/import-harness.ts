// Spec 0047 PR C: what the catalogue importers' tests share, on top of the catalogue's own harness: the worker's side of an
// import, driven step by step, a file put in storage as a clean upload, and a workbook with struck-through cells.
import { createHash, randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { TextReader, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { createPlatformClient } from '@univarse/db';
import { loadConfig } from '../config/config.js';
import { FileStorage } from '../modules/files/file-storage.js';
import { XLSX_MIME } from '../modules/files/file-types.js';
import { ImportRunner } from '../modules/imports/import-runner.js';
import { writeXlsx, XLSX_STYLE } from '../modules/imports/xlsx-write.js';
import { WorkerModule } from '../worker.module.js';
import { call, db, ok, poolId, today, type Inst } from './catalogue-harness.js';

export let worker: INestApplicationContext;
export let runner: ImportRunner;
let storage: FileStorage;
const seen = new Set<string>();

/** After `startCatalogueTests`. Batches of `batchRows` rows, so a handful of records spans several. */
export async function startImportTests(batchRows = 3): Promise<void> {
  const off = { IMPORT_INTERVAL_MS: '0', EXPORT_INTERVAL_MS: '0', OFFBOARDING_INTERVAL_MS: '0', NOTICE_RELAY_INTERVAL_MS: '0', NOTICE_COUNT_INTERVAL_MS: '0' };
  const config = loadConfig({ ...process.env, NODE_ENV: 'test', LOG_LEVEL: 'silent', ...off, IMPORT_BATCH_ROWS: String(batchRows) }, 'worker');
  worker = await NestFactory.createApplicationContext(WorkerModule.forRoot(config, { mailer: { send: () => Promise.resolve() }, subscribe: false }), { logger: false });
  runner = worker.get(ImportRunner);
  storage = worker.get(FileStorage);
}

/** Before `stopCatalogueTests`, which removes the institutions. */
export async function stopImportTests(): Promise<void> {
  const platform = createPlatformClient(process.env.PLATFORM_MIGRATOR_URL!);
  for (const id of seen) {
    for (const key of await storage.listKeys(storage.clean, `tenants/${id}/`, 100)) await storage.remove(storage.clean, key);
    await platform.platformTenantImport.deleteMany({ where: { tenantId: id } });
  }
  await platform.$disconnect();
  await worker.close();
}

/** A clean file this person uploaded for an import. */
export async function uploaded(i: Inst, userId: string, content: string | Buffer): Promise<string> {
  seen.add(i.id);
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  const type = typeof content === 'string' ? 'text/csv' : XLSX_MIME;
  const id = randomUUID();
  const key = `tenants/${i.id}/c/${id}/${randomUUID()}`;
  await storage.put(storage.clean, key, bytes, type);
  await db(i).fileObject.create({
    data: {
      id,
      tenantId: i.id,
      bucketKey: key,
      cleanKey: key,
      originalName: type === XLSX_MIME ? 'import.xlsx' : 'import.csv',
      mime: type,
      sizeBytes: BigInt(bytes.length),
      state: 'CLEAN',
      sha256: createHash('sha256').update(bytes).digest(),
      detectedType: type,
      ownerType: 'import',
      uploadedById: userId,
    },
  });
  return id;
}

export const job = (i: Inst, id: string) => db(i).importJob.findUniqueOrThrow({ where: { id } });
/** One step of the worker, whatever the import waits for. */
export const step = async (i: Inst, id: string) => runner.step({ id: i.id, shardId: poolId }, id, (await job(i, id)).state);

export interface Who {
  readonly id: string;
  readonly session: string;
}
const ifMatch = async (i: Inst, id: string) => ({ 'if-match': `"v${String((await job(i, id)).version)}"` });

/** An import of the file, read by the worker. */
export async function started(i: Inst, who: Who, importer: string, fileId: string): Promise<string> {
  const id = ok(await call(i.host, 'POST', '/api/v1/imports', { cookie: who.session, body: { importer, fileId } }), 202).body.id as string;
  await step(i, id);
  return id;
}
/** The mapping set, and every row checked. */
export async function mapped(i: Inst, who: Who, id: string, layout: object, at: { sheet?: number; headerRow?: number } = {}): Promise<void> {
  ok(await call(i.host, 'PUT', `/api/v1/imports/${id}/mapping`, { cookie: who.session, body: { sheet: 0, headerRow: 1, ...at, layout }, headers: await ifMatch(i, id) }), 202);
  await step(i, id);
}
export const commit = async (i: Inst, who: Who, id: string, skipRowsInError = false) =>
  call(i.host, 'POST', `/api/v1/imports/${id}/commit`, { cookie: who.session, body: { takesEffect: today(), skipRowsInError }, headers: { ...(await ifMatch(i, id)), 'idempotency-key': randomUUID() } });
export const read = (i: Inst, who: Who, path: string) => call(i.host, 'GET', `/api/v1/imports/${path}`, { cookie: who.session });

export const csv = (...rows: readonly (readonly string[])[]): string => rows.map((r) => r.map((c) => (/[",]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n');

/** A workbook whose cells given as `{ struck }` are struck through: the writer's hint font, made a struck one. */
export async function workbook(sheets: readonly { readonly name: string; readonly rows: readonly (readonly (string | { readonly struck: string })[])[] }[]): Promise<Buffer> {
  const plain = await writeXlsx(sheets.map((s) => ({ name: s.name, rows: s.rows.map((r) => r.map((c) => (typeof c === 'string' ? c : { v: c.struck, s: XLSX_STYLE.hint }))) })));
  const from = new ZipReader(new Uint8ArrayReader(new Uint8Array(plain)));
  const to = new ZipWriter(new Uint8ArrayWriter());
  for (const e of await from.getEntries()) {
    if (e.directory) continue;
    const body = await e.getData(new TextWriter());
    await to.add(e.filename, new TextReader(e.filename === 'xl/styles.xml' ? body.replace('<font><i/>', '<font><strike/>') : body));
  }
  await from.close();
  return Buffer.from(await to.close());
}
