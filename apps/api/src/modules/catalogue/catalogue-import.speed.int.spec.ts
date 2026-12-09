/**
 * Spec 0047 acceptance 16: 20,000 course rows, as an academic office keeps them, read and checked in under 3 minutes. It
 * annotates the run with counts and times only. Its institution is its own (slug `cat-spd-…`), removed at the end.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { institution, startCatalogueTests, stopCatalogueTests } from '../../testing/catalogue-harness.js';
import { commit, job, mapped, started, startImportTests, stopImportTests, uploaded, workbook, type Who } from '../../testing/import-harness.js';

const ROWS = 20_000;
const THREE_MINUTES = 3 * 60_000;

beforeAll(async () => {
  await startCatalogueTests('cat-spd-');
  await startImportTests(100);
}, 180_000);
afterAll(async () => {
  await stopImportTests();
  await stopCatalogueTests();
}, 300_000);

describe('[16] 20,000 course rows', () => {
  it('are read and checked in under 3 minutes', async ({ annotate }) => {
    const i = await institution('university');
    const who: Who = { id: i.adminId, session: i.admin };
    const letters = (n: number) => String.fromCharCode(65 + (Math.floor(n / 676) % 26), 65 + (Math.floor(n / 26) % 26), 65 + (n % 26));
    const rows = Array.from({ length: ROWS }, (_, k) => [String(k + 1), `${letters(Math.floor(k / 400))} ${String(100 + (k % 400))}`, `Course number ${String(k + 1)}`, `${String((k % 6) + 1)} units`, k % 2 ? 'CSC' : 'English', '100 Level', k % 2 ? 'First' : '2nd']);
    const fileId = await uploaded(i, who.id, await workbook([{ name: 'Courses', rows: [['S/N', 'Course Code', 'Course Title', 'CU', 'Dept', 'Level', 'Semester'], ...rows] }]));

    const asked = performance.now();
    const id = await started(i, who, 'catalogue.courses', fileId);
    const readAt = performance.now();
    await mapped(i, who, id, { kind: 'courses', code: { column: 1 }, title: { column: 2 }, creditUnits: { column: 3 }, unit: { column: 4 }, level: { column: 5 }, semester: { column: 6 } });
    const checkedAt = performance.now();
    await annotate(`read ${((readAt - asked) / 1000).toFixed(1)} s, checked ${((checkedAt - readAt) / 1000).toFixed(1)} s`);
    expect(await job(i, id)).toMatchObject({ state: 'PREVIEW_READY', rows: ROWS, toCreate: ROWS, errors: 0, held: null });
    expect(checkedAt - asked).toBeLessThan(THREE_MINUTES);
    // Its commit is accepted; writing it isn't measured here.
    expect((await commit(i, who, id)).status).toBe(202);
  }, 400_000);
});
