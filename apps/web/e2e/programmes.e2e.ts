/**
 * Spec 0047 (P2-S4 PR D1), acceptance 17: the Programmes screens through edge → web → API → scanner → worker → DB. The
 * Registrar sets a programme up, gives it its routes and makes it active; the desk shows it among those with none
 * recorded, then among those whose accreditation is ending once an interim decision is recorded. They import the
 * programme template filled in (a value matched on the way), and appoint a Programme Coordinator, who signs in and sees
 * their programme's accreditation and nothing to change. A lecturer reads the programmes, with no desk and nothing to
 * change. axe on every screen. Runs on desktop and mobile. Needs ClamAV (uploads are scanned).
 */
import AxeBuilder from '@axe-core/playwright';
import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { activateStaff, animationsSettled, archiveUnitsNamed, cleanup, clearReplayGuardFor, currentTotp, hostUrl, makeDepartment, makeUser, navTo, PASSWORD, randomClientIp, type TestUser } from './fixtures';

const DEMO = hostUrl('demo-uni');
const tags: string[] = [];

test.afterAll(async () => {
  for (const tag of tags) await archiveUnitsNamed('demo-uni', `E2E Programme Department ${tag}`);
  await cleanup();
});

async function seriousA11y(page: Page) {
  await animationsSettled(page);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`);
}

type Viewport = { width: number; height: number } | null;

async function signIn(browser: Browser, viewport: Viewport, u: TestUser): Promise<Page> {
  const context = await browser.newContext({ ...(viewport ? { viewport } : {}), extraHTTPHeaders: { 'x-forwarded-for': randomClientIp() }, acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(`${DEMO}/login`);
  await page.getByLabel('Matric number, staff number or email').fill(u.username);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${DEMO}/login/verify`);
  await clearReplayGuardFor('demo-uni', u.username);
  await page.getByLabel('6-digit code').fill(currentTotp(u));
  await expect(page).toHaveURL(`${DEMO}/workspace`);
  return page;
}

async function confirmItsMe(page: Page, u: TestUser) {
  const dialog = page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog).toBeVisible();
  await clearReplayGuardFor('demo-uni', u.username);
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByLabel('Code from your authenticator app').fill(currentTotp(u));
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
}

/** A step-up is asked for only when the last one is stale: confirm it if it comes, then wait for the outcome. */
async function thenStepUpIfAsked(page: Page, u: TestUser, outcome: Locator) {
  const dialog = page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog.or(outcome).first()).toBeVisible({ timeout: 30_000 });
  if (await dialog.isVisible()) await confirmItsMe(page, u);
  await expect(outcome).toBeVisible({ timeout: 30_000 });
}

const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')).join('\r\n'), 'utf8');
/** Letters only: the tag goes into names and codes. */
const letters = (n: number) => Array.from({ length: n }, () => 'BCDFGHJKLMNPQRSTVWXZ'[randomInt(20)]).join('');
/** A Lagos day `n` days from today, as a date field takes it. */
const lagosDayPlus = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date(Date.now() + n * 86_400_000));

/** The programme template's headings, in its order (the importer's field labels; the template has no faculty column). */
const HEADINGS = [
  'Programme',
  'Qualification',
  'Code',
  'Department',
  'Study mode',
  'Duration',
  'Minimum duration',
  'Maximum duration',
  'Entry modes',
  'Direct Entry duration',
  'Units to graduate',
  'First session',
  'Status',
  'Description',
];

test('[P2-S4] the Registrar sets up, imports and accredits programmes and appoints a coordinator; the desk shows what needs attention', async ({ browser, viewport }, info) => {
  test.setTimeout(480_000); // several step-ups, an import through the scanner and worker, three sign-ins, axe on every screen
  const tag = letters(5);
  tags.push(tag);
  const deptName = `E2E Programme Department ${tag}`;
  const deptCode = `P${tag}`;
  const deptId = await makeDepartment('demo-uni', deptName, deptCode);
  const name = `E2E Informatics ${tag}`;
  const code = `E${tag}`;

  const registrar = await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true });
  const page = await signIn(browser, viewport, registrar);

  // The desk first, then the list.
  await navTo(page, 'Programmes');
  await expect(page).toHaveTitle('Programmes · UniVarse');
  await expect(page.getByRole('heading', { name: 'Programmes', level: 1 })).toBeVisible();
  // What waits on the Registry, or the calm line when nothing does (other runs may have left programmes waiting).
  await expect(page.getByRole('heading', { name: /^(Accreditation ending|Active, none recorded)/ }).or(page.getByText(/^Nothing is waiting on you/)).first()).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);

  // A programme set up: planned, with no routes yet.
  await page.getByRole('link', { name: 'Add a programme' }).click();
  await expect(page.getByRole('heading', { name: 'Add a programme', level: 1 })).toBeVisible();
  await page.getByLabel('Qualification').selectOption({ label: 'B.Sc. (Bachelor of Science)' });
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Owned by').selectOption({ label: 'Department of Computer Science (CSC)' });
  await page.getByLabel('Code (optional)').fill(code);
  await page.getByLabel('Normal duration, in semesters').fill('8');
  // Eight semesters take the award's first four levels: the hint names them.
  await expect(page.getByLabel('Normal duration, in semesters')).toHaveAccessibleDescription(/^\S.* to \S.*\.$/);
  expect(await seriousA11y(page)).toEqual([]);
  await page.getByRole('button', { name: 'Add the programme' }).click();
  await expect(page).toHaveURL(/\/workspace\/programmes\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const programmeUrl = page.url();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(page.getByText('No entry routes yet.')).toBeVisible();

  // Its routes: UTME at the first level, Direct Entry at the second. Each arrives at its rung of the ladder.
  await page.getByRole('button', { name: 'Entry routes' }).click();
  const routes = page.locator('form.task').filter({ has: page.getByRole('heading', { name: 'Entry routes' }) });
  await routes.getByRole('button', { name: 'Add a route' }).click();
  await routes.getByRole('button', { name: 'Add a route' }).click();
  await routes.getByLabel('Route 1: entry mode').selectOption({ label: 'UTME' });
  await routes.getByLabel('Route 2: entry mode').selectOption({ label: 'Direct Entry' });
  await routes.getByLabel('Arrives at').nth(1).selectOption('2');
  expect(await seriousA11y(page)).toEqual([]);
  await routes.getByRole('button', { name: 'Save the routes' }).click();
  await expect(page.getByText('2 entry routes are saved.')).toBeVisible({ timeout: 30_000 });
  const ladder = page.getByRole('list', { name: /^Levels of the programme/ });
  await expect(ladder.getByRole('list', { name: /^Entry at / })).toHaveCount(2);
  await expect(ladder.getByText('UTME')).toBeVisible();
  await expect(ladder.getByText('Direct Entry')).toBeVisible();

  // Made active, after a step-up.
  await page.getByRole('button', { name: 'Change the status' }).click();
  const status = page.locator('form.task').filter({ has: page.getByRole('heading', { name: 'Change the status' }) });
  await status.getByRole('radio', { name: 'Make it active' }).check();
  await status.getByLabel('Reason').fill('Made by the E2E run');
  await status.getByRole('button', { name: 'Change it' }).click();
  await thenStepUpIfAsked(page, registrar, page.getByText('It’s active now.'));
  await expect(page.locator('.phead .pstatus')).toHaveText('Active');
  await expect(page.getByRole('heading', { name: 'Accreditation' })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('programme-page.png'), fullPage: true });

  // Active with nothing recorded: the desk has a card of those now, and its list has this one.
  await page.goto(`${DEMO}/workspace/programmes`);
  await expect(page.getByRole('heading', { name: 'Active, none recorded' })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('programmes-desk.png'), fullPage: true });
  await page.goto(`${DEMO}/workspace/programmes?attention=ACCREDITATION_NONE&q=${tag}`);
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  await page.goto(`${DEMO}/workspace/programmes?attention=ACCREDITATION_ENDING&q=${tag}`);
  await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);

  // An interim decision that ends within the window: ending now, no longer "none recorded".
  await page.goto(programmeUrl);
  await page.getByRole('button', { name: 'Record a decision' }).click();
  const record = page.locator('form.task').filter({ has: page.getByRole('heading', { name: 'Record a decision' }) });
  await record.getByLabel('Decision').selectOption({ label: 'Interim accreditation' });
  await record.getByLabel('Valid to (optional)').fill(lagosDayPlus(60));
  await record.getByLabel('Reference (optional)').fill(`NUC/E2E/${tag}`);
  expect(await seriousA11y(page)).toEqual([]);
  await record.getByRole('button', { name: 'Record it' }).click();
  await expect(page.getByText('Interim accreditation from NUC is recorded.')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.acc__standing').getByText('Interim')).toBeVisible();
  await page.goto(`${DEMO}/workspace/programmes`);
  await expect(page.getByRole('heading', { name: 'Accreditation ending' })).toBeVisible();
  await page.goto(`${DEMO}/workspace/programmes?attention=ACCREDITATION_ENDING&q=${tag}`);
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  await page.goto(`${DEMO}/workspace/programmes?attention=ACCREDITATION_NONE&q=${tag}`);
  await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  expect(await seriousA11y(page)).toEqual([]);

  // "Import programmes": the template, filled in. One study mode is written "FT", a word UniVarse doesn't have, so it's matched first.
  await page.goto(`${DEMO}/workspace/programmes`);
  await page.getByRole('link', { name: 'Import programmes' }).click();
  await expect(page).toHaveURL(`${DEMO}/workspace/imports/new?importer=catalogue.programmes`);
  await expect(page.getByRole('heading', { name: 'Import programmes', level: 1 })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download the template' }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  expect(await seriousA11y(page)).toEqual([]);
  const imported = { physics: `E2E Imported Physics ${tag}`, chemistry: `E2E Imported Chemistry ${tag}` };
  const row = (n: string, award: string, c: string, s: string, mode = 'Full-time') => [n, award, c, deptCode, mode, '4 years', '', '', 'UTME, Direct Entry', '', '', '', s, ''];
  await page.locator('#import-file').setInputFiles({
    name: `programmes-${tag}.csv`,
    mimeType: 'text/csv',
    buffer: csv([HEADINGS, row(imported.physics, 'B.Sc.', `I${tag}1`, 'Active'), row(imported.chemistry, 'BSc', `I${tag}2`, 'Planned', 'FT')]),
  });
  await expect(page).toHaveURL(/\/workspace\/imports\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByText('UniVarse recognised its own template, so the columns were matched for you.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Values to match' })).toBeVisible();
  await expect(page.getByText('First match the values above.')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('programmes-import-held.png'), fullPage: true });
  await page.getByLabel('What “FT” means').selectOption('Full-time');
  await page.getByRole('button', { name: 'Use these and check again' }).click();
  await expect(page.getByRole('heading', { name: 'Values to match' })).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: '2 programmes to add' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('cell', { name: new RegExp(imported.physics) })).toBeVisible();
  await page.getByRole('button', { name: 'Add 2 programmes' }).click();
  await thenStepUpIfAsked(page, registrar, page.getByRole('heading', { name: '2 programmes added' }));
  expect(await seriousA11y(page)).toEqual([]);
  await page.getByRole('link', { name: 'See them in Programmes' }).click();
  await expect(page).toHaveURL(`${DEMO}/workspace/programmes`);
  await page.goto(`${DEMO}/workspace/programmes?attention=ACCREDITATION_NONE&q=${tag}`);
  await expect(page.getByRole('link', { name: imported.physics, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: imported.chemistry, exact: true })).toHaveCount(0); // planned: not yet expected to have any

  // A coordinator: a staff member added for the run, appointed to the programme's office.
  const coordinatorNumber = `E2E-${tag}-C`;
  const added = await page.request.post(`${DEMO}/api/v1/staff`, {
    headers: { 'idempotency-key': randomUUID(), origin: DEMO },
    data: { staffNumber: coordinatorNumber, surname: 'Adeyemi', firstName: 'Funke', primaryUnitId: deptId, email: `${coordinatorNumber.toLowerCase()}@test.local` },
  });
  expect(added.status()).toBe(201);
  await page.goto(programmeUrl);
  await expect(page.getByRole('heading', { name: 'Programme Coordinator' })).toBeVisible();
  await expect(page.getByText('No programme coordinator today.')).toBeVisible();
  await page.getByRole('button', { name: 'Appoint a programme coordinator' }).click();
  const appoint = page.locator('form.task').filter({ has: page.getByRole('heading', { name: 'Appoint a programme coordinator' }) });
  await appoint.getByLabel('Find by name or staff number').fill(coordinatorNumber);
  await appoint.getByRole('radio', { name: new RegExp(coordinatorNumber) }).check();
  await appoint.getByLabel('Reason').fill('Made by the E2E run');
  expect(await seriousA11y(page)).toEqual([]);
  await appoint.getByRole('button', { name: 'Appoint them' }).click();
  await thenStepUpIfAsked(page, registrar, page.getByText(/is programme coordinator from/));
  await expect(page.getByRole('link', { name: /Funke/ })).toBeVisible();
  await page.screenshot({ path: info.outputPath('programme-coordinated.png'), fullPage: true });

  // The coordinator signs in: their programme and its accreditation, nothing to change, no desk.
  const coordinator = await activateStaff('demo-uni', coordinatorNumber);
  const cPage = await signIn(browser, viewport, coordinator);
  await navTo(cPage, 'Programmes');
  await expect(cPage.getByRole('heading', { name: 'Programmes', level: 1 })).toBeVisible();
  await expect(cPage.getByRole('heading', { name: 'Accreditation ending' })).toHaveCount(0);
  await expect(cPage.getByRole('link', { name: 'Add a programme' })).toHaveCount(0);
  // The list is paged by name: other runs' programmes can push this one off the first page, so find it.
  await cPage.getByLabel('Name or code').fill(tag);
  await cPage.getByRole('button', { name: 'Find' }).click();
  await expect(cPage).toHaveURL(`${DEMO}/workspace/programmes?q=${tag}`);
  await cPage.getByRole('link', { name, exact: true }).click();
  await expect(cPage.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(cPage.getByRole('heading', { name: 'Accreditation' })).toBeVisible();
  await expect(cPage.locator('.acc__standing').getByText('Interim')).toBeVisible();
  await expect(cPage.getByRole('button', { name: 'Record a decision' })).toHaveCount(0);
  await expect(cPage.getByRole('button', { name: 'Edit the facts' })).toHaveCount(0);
  expect(await seriousA11y(cPage)).toEqual([]);
  await cPage.screenshot({ path: info.outputPath('programme-coordinator.png'), fullPage: true });
  await cPage.context().close();

  // A lecturer in CSC: reads the programmes, with no desk and nothing to change.
  const lecturer = await makeUser('demo-uni', { role: 'LECTURER', mfa: true });
  const lPage = await signIn(browser, viewport, lecturer);
  await navTo(lPage, 'Programmes');
  await expect(lPage.getByRole('heading', { name: 'Programmes', level: 1 })).toBeVisible();
  await expect(lPage.getByRole('heading', { name: 'Accreditation ending' })).toHaveCount(0);
  await expect(lPage.getByText('Nothing is waiting on you')).toHaveCount(0);
  await expect(lPage.getByRole('link', { name: 'Add a programme' })).toHaveCount(0);
  await expect(lPage.getByRole('link', { name: 'Import programmes' })).toHaveCount(0);
  await expect(lPage.getByRole('link', { name: 'Academic settings' })).toHaveCount(0);
  // The search goes in the address: a programme's name isn't personal data.
  await lPage.getByLabel('Name or code').fill(tag);
  await lPage.getByRole('button', { name: 'Find' }).click();
  await expect(lPage).toHaveURL(`${DEMO}/workspace/programmes?q=${tag}`);
  await lPage.getByRole('link', { name, exact: true }).click();
  await expect(lPage.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(lPage.getByRole('list', { name: /^Levels of the programme/ })).toBeVisible();
  await expect(lPage.getByRole('heading', { name: 'Accreditation' })).toHaveCount(0);
  await expect(lPage.getByRole('button', { name: 'Edit the facts' })).toHaveCount(0);
  expect(await seriousA11y(lPage)).toEqual([]);
  await lPage.screenshot({ path: info.outputPath('programme-lecturer.png'), fullPage: true });
  await lPage.context().close();

  // Academic settings: the Registry's lists, each changed in place.
  await page.goto(`${DEMO}/workspace/programmes`);
  await page.getByRole('link', { name: 'Academic settings' }).click();
  await expect(page.getByRole('heading', { name: 'Academic settings', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Qualifications' })).toBeVisible();
  await expect(page.getByText('B.Sc. · Bachelor of Science')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('academic-settings.png'), fullPage: true });
});
