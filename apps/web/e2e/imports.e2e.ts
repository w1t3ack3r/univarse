/**
 * Spec 0043 (P2-S2 PR B): Imports through edge → web → API → scanner → worker → DB. The Registrar starts from the
 * Structure page, downloads the UniVarse template, uploads it filled in (recognised: straight to the check), skips the
 * row that can't be imported, steps up and adds the units, and sees them on the Structure page. A sheet of their own
 * goes through the bridge (matching its columns) to the check, and is cancelled. A lecturer has no Imports. axe on
 * every step. Runs on desktop and mobile. Needs ClamAV (uploads are scanned).
 */
import AxeBuilder from '@axe-core/playwright';
import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { animationsSettled, archiveUnitsNamed, cleanup, clearReplayGuardFor, currentTotp, hostUrl, makeUser, navTo, PASSWORD, randomClientIp } from './fixtures';

const DEMO = hostUrl('demo-uni');
const tags: string[] = [];

test.afterAll(async () => {
  for (const tag of tags) await archiveUnitsNamed('demo-uni', `E2E Imported Department ${tag}`).then(() => archiveUnitsNamed('demo-uni', `E2E Imported Faculty ${tag}`));
  await cleanup();
});

async function seriousA11y(page: Page) {
  await animationsSettled(page);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`);
}

type User = Awaited<ReturnType<typeof makeUser>>;

async function signedIn(browser: Browser, role: string, viewport: { width: number; height: number } | null): Promise<{ page: Page; u: User }> {
  const context = await browser.newContext({ ...(viewport ? { viewport } : {}), extraHTTPHeaders: { 'x-forwarded-for': randomClientIp() }, acceptDownloads: true });
  const page = await context.newPage();
  const u = await makeUser('demo-uni', { role, mfa: true });
  await page.goto(`${DEMO}/login`);
  await page.getByLabel('Matric number, staff number or email').fill(u.username);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${DEMO}/login/verify`);
  await page.getByLabel('6-digit code').fill(currentTotp(u));
  await expect(page).toHaveURL(`${DEMO}/workspace`);
  return { page, u };
}

async function confirmItsMe(page: Page, u: User) {
  const dialog = page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog).toBeVisible();
  await clearReplayGuardFor('demo-uni', u.username);
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByLabel('Code from your authenticator app').fill(currentTotp(u));
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
}

const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')).join('\r\n'), 'utf8');

test('the Registrar fills in the UniVarse template, adds the units, and matches a sheet of their own on the bridge', async ({ browser, viewport, isMobile }, info) => {
  test.setTimeout(180_000);
  const tag = randomBytes(3).toString('hex').toUpperCase();
  tags.push(tag);
  const faculty = `E2E Imported Faculty ${tag}`;
  const department = `E2E Imported Department ${tag}`;
  const { page, u } = await signedIn(browser, 'REGISTRAR', viewport);

  // From the Structure page.
  await navTo(page, 'Structure');
  await page.getByRole('link', { name: 'Import units' }).click();
  await expect(page).toHaveURL(`${DEMO}/workspace/imports/new?importer=org.units`);
  await expect(page.getByRole('heading', { name: 'Import units', level: 1 })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('imports-start.png'), fullPage: true });

  // The template: a workbook made for the institution.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download the template' }).click()]);
  expect(download.suggestedFilename()).toBe('univarse-org-units-template.xlsx');
  const chunks: Buffer[] = [];
  for await (const c of await download.createReadStream()) chunks.push(c as Buffer);
  expect(Buffer.concat(chunks).subarray(0, 2).toString('latin1')).toBe('PK');

  // Filled in (its headings as they are): recognised, so straight to the check. One row has no type.
  await page.locator('#import-file').setInputFiles({
    name: `units-${tag}.csv`,
    mimeType: 'text/csv',
    buffer: csv([
      ['Name', 'Code', 'Sits under', 'Type', 'Description'],
      [faculty, `F${tag}`, '', 'Faculty', ''],
      [department, `D${tag}`, `F${tag}`, 'Department', 'Made by the E2E run'],
      [`E2E Untyped ${tag}`, `U${tag}`, '', '', ''],
    ]),
  });
  await expect(page).toHaveURL(/\/workspace\/imports\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByText('UniVarse recognised its own template, so the columns were matched for you.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: /1\s*Can’t import/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('No type: choose one from the Type list.')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('imports-check.png'), fullPage: true });

  // Add the rest: the row in error is left out; a fresh step-up.
  const add = page.getByRole('button', { name: 'Add 2 units' });
  await expect(page.getByRole('heading', { name: '2 units to add' })).toBeVisible();
  await expect(add).toBeDisabled();
  await page.getByLabel(/Add the rest, leaving out the 1 row/).check();
  await add.click();
  await confirmItsMe(page, u);
  await expect(page.getByRole('heading', { name: '2 units added' })).toBeVisible({ timeout: 30_000 });
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('imports-done.png'), fullPage: true });
  await page.getByRole('link', { name: 'See them in the Structure' }).click();
  await page.getByLabel('Find a unit').fill(tag);
  await expect(page.getByRole('button', { name: new RegExp(department) }).first()).toBeVisible();

  // A sheet of their own: a title row, other headings, a column that isn't needed. The bridge matches it.
  await page.goto(`${DEMO}/workspace/imports`);
  await expect(page.getByRole('link', { name: `units-${tag}.csv` })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('imports-list.png'), fullPage: true });
  await page.getByRole('link', { name: 'Import units' }).click();
  await page.locator('#import-file').setInputFiles({
    name: `registry-${tag}.csv`,
    mimeType: 'text/csv',
    buffer: csv([
      ['REGISTRY: ACADEMIC UNITS', '', '', ''],
      ['S/N', 'Unit name', 'Abbreviation', 'Remarks'],
      ['1', `E2E Bridge Centre ${tag}`, `B${tag}`, 'New in 2026'],
    ]),
  });
  await expect(page.getByRole('heading', { name: 'In UniVarse' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel('Headings are in row')).toHaveValue('2');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('1');
  await expect(page.getByLabel('Code', { exact: true })).toHaveValue('2');
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('3');
  // Every matched column has its line; one left out has none.
  if (!isMobile) await expect(page.locator('.bridge__lines path')).toHaveCount(3);
  await page.getByLabel('Description', { exact: true }).selectOption({ label: 'Leave out' });
  if (!isMobile) await expect(page.locator('.bridge__lines path')).toHaveCount(2);
  await page.getByLabel('Description', { exact: true }).selectOption('3');
  await page.getByLabel('When a row has no type').selectOption({ label: 'Make it a directorate' });
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('imports-bridge.png'), fullPage: true });
  await page.getByRole('button', { name: 'Check these rows' }).click();
  await expect(page.getByRole('heading', { name: '1 unit to add' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Cancel the import' }).click();
  await expect(page.getByText('This import was cancelled. Nothing was added.')).toBeVisible();
});

test('a lecturer has no Imports', async ({ browser, viewport }) => {
  const { page } = await signedIn(browser, 'LECTURER', viewport);
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  await expect(nav.getByRole('link', { name: 'Imports', exact: true })).toHaveCount(0);
  const res = await page.goto(`${DEMO}/workspace/imports`);
  expect(res?.status()).toBe(404);
});
