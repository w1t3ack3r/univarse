/**
 * Spec 0044 (P2-S3 PR C), acceptance 18: the Staff screens through edge → web → API → scanner → worker → DB. The
 * Registrar starts from the desk, imports the UniVarse staff template filled in (a value matched on the way), steps up
 * and adds the people, then invites them after a step-up. They appoint a Head of Department, who signs in and sees their
 * department's staff without contact details or management. One of them goes on leave and an acting HOD covers them;
 * the Offices lanes show it, and the Structure page's unit shows its Leadership. The terms are ended at the close. A
 * lecturer sees no Staff management. axe on every screen. Runs on desktop and mobile. Needs ClamAV (uploads are scanned).
 */
import AxeBuilder from '@axe-core/playwright';
import { randomInt } from 'node:crypto';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { activateStaff, animationsSettled, archiveUnitsNamed, cleanup, clearReplayGuardFor, currentTotp, hostUrl, makeDepartment, makeUser, navTo, PASSWORD, randomClientIp, type TestUser } from './fixtures';

const DEMO = hostUrl('demo-uni');
const tags: string[] = [];

test.afterAll(async () => {
  for (const tag of tags) await archiveUnitsNamed('demo-uni', `E2E Staff Department ${tag}`);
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
/** Letters only: the tag goes into names. */
const letters = (n: number) => Array.from({ length: n }, () => 'BCDFGHJKLMNPQRSTVWXZ'[randomInt(20)]).join('');
const phone = () => `+23480${String(randomInt(10_000_000, 99_999_999))}`;

const HEADINGS = ['Staff number', 'Title', 'Surname', 'First name', 'Other names', 'Email', 'Phone', 'Unit', 'Category', 'Cadre', 'Rank', 'Grade', 'Employment type', 'Status', 'Office', 'Appointed from'];

test('[P2-S3] the Registrar imports and invites staff, appoints an HOD and an acting cover; the HOD sees their department without contact details', async ({ browser, viewport }, info) => {
  test.setTimeout(420_000); // three step-ups, an import through the scanner and worker, two sign-ins, axe a dozen times
  const tag = letters(5);
  tags.push(tag);
  const deptName = `E2E Staff Department ${tag}`;
  const code = `S${tag}`;
  await makeDepartment('demo-uni', deptName, code);
  const people = {
    hod: { number: `E2E-${tag}-1`, title: 'Dr', surname: 'Okafor', first: 'Ngozi', other: `Tag ${tag}`, status: 'Active' },
    acting: { number: `E2E-${tag}-2`, title: 'Dr', surname: 'Bello', first: 'Musa', other: `Tag ${tag}`, status: 'Actv' },
    lecturer: { number: `E2E-${tag}-3`, title: 'Mr', surname: 'Eze', first: 'Chidi', other: `Tag ${tag}`, status: 'Active' },
  };
  const roll = (p: { title: string; surname: string; first: string; other: string }) => `${p.surname}, ${p.title} ${p.first} ${p.other}`;
  const named = (p: { title: string; surname: string; first: string; other: string }) => `${p.title} ${p.first} ${p.other} ${p.surname}`;
  /** How an appointment names its holder: no other names. */
  const short = (p: { title: string; surname: string; first: string }) => `${p.title} ${p.first} ${p.surname}`;

  const registrar = await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true });
  const page = await signIn(browser, viewport, registrar);

  // The desk first: what waits on the Registrar, then the roll.
  await navTo(page, 'Staff');
  await expect(page).toHaveTitle('Staff · UniVarse');
  await expect(page.getByRole('heading', { name: 'Staff', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'The staff roll' })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('staff-desk.png'), fullPage: true });

  // "Import staff": the template, filled in. One status is a word UniVarse doesn't have, so it's matched first.
  await page.getByRole('link', { name: 'Import staff' }).click();
  await expect(page).toHaveURL(`${DEMO}/workspace/imports/new?importer=staff.profiles`);
  await expect(page.getByRole('heading', { name: 'Import staff', level: 1 })).toBeVisible();
  await expect(page).toHaveTitle('Import staff · UniVarse');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download the template' }).click()]);
  expect(download.suggestedFilename()).toBe('univarse-staff-profiles-template.xlsx');
  expect(await seriousA11y(page)).toEqual([]);

  const row = (p: (typeof people)[keyof typeof people]) => [p.number, p.title, p.surname, p.first, p.other, `${p.number.toLowerCase()}@test.local`, phone(), code, '', '', '', '', '', p.status, '', ''];
  await page.locator('#import-file').setInputFiles({ name: `staff-${tag}.csv`, mimeType: 'text/csv', buffer: csv([HEADINGS, row(people.hod), row(people.acting), row(people.lecturer)]) });
  await expect(page).toHaveURL(/\/workspace\/imports\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByText('UniVarse recognised its own template, so the columns were matched for you.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Values to match' })).toBeVisible();
  // Held: the row with the unmatched value can't be imported yet, and the add waits for the matching.
  await expect(page.getByRole('button', { name: 'Add 2 staff' })).toBeDisabled();
  await expect(page.getByText('First match the values above.')).toBeVisible();
  const add = page.getByRole('button', { name: 'Add 3 staff' });
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('staff-import-held.png'), fullPage: true });
  await page.getByLabel('What “Actv” means').selectOption('Active');
  await page.getByRole('button', { name: 'Use these and check again' }).click();
  await expect(page.getByRole('heading', { name: 'Values to match' })).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: '3 staff to add' })).toBeVisible({ timeout: 30_000 });
  await expect(add).toBeEnabled();
  await add.click();
  await confirmItsMe(page, registrar);
  await expect(page.getByRole('heading', { name: '3 staff added' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Nobody has been emailed yet. Invite them from Staff when you’re ready.')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('staff-import-done.png'), fullPage: true });

  // Invited from the worklist, after a step-up.
  await page.getByRole('link', { name: 'See them in Staff' }).click();
  await expect(page).toHaveURL(`${DEMO}/workspace/staff?invitable=true`);
  await expect(page.getByRole('heading', { name: 'Not invited yet' })).toBeVisible();
  // The search goes through the API, never the address (a name is personal data).
  await page.getByLabel('Name or staff number').fill(`E2E-${tag}`);
  await page.getByRole('button', { name: 'Show' }).click();
  await expect(page).toHaveURL(`${DEMO}/workspace/staff?invitable=true`);
  await expect(page.getByRole('link', { name: roll(people.hod) })).toBeVisible();
  await page.getByLabel('Choose everyone on this page who can be invited (3)').check();
  await page.getByRole('button', { name: 'Invite 3 people' }).click();
  await thenStepUpIfAsked(page, registrar, page.getByText('3 invitations sent.'));
  // The worklist empties; what the invite did stays above it.
  await expect(page.getByRole('heading', { name: 'No one matches' })).toBeVisible();
  await expect(page.getByText('3 invitations sent.')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('staff-invited.png'), fullPage: true });

  // The HOD, appointed from Offices.
  await page.goto(`${DEMO}/workspace/staff`);
  await page.getByRole('navigation', { name: 'Staff pages' }).getByRole('link', { name: 'Offices' }).click();
  await expect(page.getByRole('heading', { name: 'Offices', level: 1 })).toBeVisible();
  const appoint = async (who: (typeof people)[keyof typeof people], acting: boolean) => {
    await page.getByRole('button', { name: 'Appoint someone' }).first().click();
    const form = page.locator('form.task').filter({ has: page.getByRole('heading', { name: 'Appoint someone' }) });
    await form.getByLabel('Office', { exact: true }).selectOption({ label: 'Head of Department' });
    await form.getByLabel('Unit', { exact: true }).selectOption({ label: `${deptName} (${code})` });
    await form.getByLabel('Find by name or staff number').fill(who.number);
    await form.getByRole('radio', { name: new RegExp(who.number) }).check();
    if (acting) {
      await form.getByLabel('An acting appointment').check();
      await form.getByLabel('Covering').selectOption({ label: `${short(people.hod)}, while they’re away` });
    }
    await form.getByLabel('Reason').fill('Made by the E2E run');
    expect(await seriousA11y(page)).toEqual([]);
    await form.getByRole('button', { name: acting ? 'Make the acting appointment' : 'Appoint them' }).click();
    await thenStepUpIfAsked(page, registrar, page.getByText(`${short(who)} is ${acting ? 'acting ' : ''}Head of Department, ${deptName}`));
  };
  await appoint(people.hod, false);

  // The HOD signs in: their department's staff, no contact details, no management.
  const hod = await activateStaff('demo-uni', people.hod.number);
  const hodPage = await signIn(browser, viewport, hod);
  await navTo(hodPage, 'Staff');
  await expect(hodPage.getByRole('heading', { name: 'Staff', level: 1 })).toBeVisible();
  await expect(hodPage.getByText('The staff of the units you look after: who they are, where they work and their offices.')).toBeVisible();
  for (const p of Object.values(people)) await expect(hodPage.getByRole('link', { name: roll(p) })).toBeVisible();
  await expect(hodPage.getByRole('link', { name: 'Import staff' })).toHaveCount(0);
  await expect(hodPage.getByRole('link', { name: 'Staff settings' })).toHaveCount(0);
  await expect(hodPage.getByRole('columnheader', { name: 'Account' })).toHaveCount(0);
  await expect(hodPage.getByRole('checkbox')).toHaveCount(0);
  await expect(hodPage.getByText('@test.local')).toHaveCount(0);
  expect(await seriousA11y(hodPage)).toEqual([]);
  await hodPage.screenshot({ path: info.outputPath('staff-hod-roll.png'), fullPage: true });
  await hodPage.getByRole('link', { name: roll(people.lecturer) }).click();
  await expect(hodPage.getByRole('heading', { name: named(people.lecturer), level: 1 })).toBeVisible();
  await expect(hodPage.getByRole('term').filter({ hasText: /^(Email|Phone|Grade|Employment)$/ })).toHaveCount(0);
  await expect(hodPage.getByText('@test.local')).toHaveCount(0);
  await expect(hodPage.getByRole('button', { name: 'Change the record' })).toHaveCount(0);
  await expect(hodPage.getByText('History', { exact: true })).toHaveCount(0);
  expect(await seriousA11y(hodPage)).toEqual([]);
  await hodPage.screenshot({ path: info.outputPath('staff-hod-person.png'), fullPage: true });
  await hodPage.context().close();

  // The HOD goes on leave; an acting HOD covers them.
  await page.goto(`${DEMO}/workspace/staff`);
  await page.getByLabel('Name or staff number').fill(people.hod.number);
  await page.getByRole('button', { name: 'Show' }).click();
  expect(page.url()).not.toContain(people.hod.number);
  await page.getByRole('link', { name: roll(people.hod) }).click();
  await expect(page.getByRole('heading', { name: named(people.hod), level: 1 })).toBeVisible();
  await expect(page.getByRole('term').filter({ hasText: /^Email$/ })).toHaveCount(1); // the Registrar sees contact details
  await page.getByRole('button', { name: 'Change the record' }).click();
  await page.getByLabel('Status', { exact: true }).selectOption({ label: 'On Leave' });
  await page.getByLabel('Reason (optional)').fill('On annual leave (E2E run)');
  await page.getByRole('button', { name: 'Save the changes' }).click();
  await thenStepUpIfAsked(page, registrar, page.getByText('The record was changed.'));
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('staff-person.png'), fullPage: true });

  await page.goto(`${DEMO}/workspace/staff/offices`);
  await appoint(people.acting, true);
  // The unit filter: the run's department alone (ids only in the address).
  await page.getByLabel('Unit, with the units under it').selectOption({ label: `${deptName} (${code})` });
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(page).toHaveURL(/[?&]unitId=[0-9a-f-]{36}/);
  const offices = page.url();
  const lane = page.locator('li.lane').filter({ hasText: deptName }).filter({ hasText: 'Head of Department' });
  await expect(lane).toHaveCount(1);
  await expect(page.locator('li.lane')).toHaveCount(await page.locator('li.lane').filter({ hasText: deptName }).count());
  await expect(lane.locator('.bar--term')).toContainText(short(people.hod));
  await expect(lane.locator('.bar--cover')).toContainText(short(people.acting));
  expect(await seriousA11y(page)).toEqual([]);
  await lane.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('staff-offices.png'), fullPage: true });

  // The unit page's Leadership names them; its Staff lists the department.
  await navTo(page, 'Structure');
  await page.getByLabel('Find a unit').fill(code);
  await page.getByRole('button', { name: new RegExp(deptName) }).first().click();
  const panel = page.getByRole('complementary', { name: 'The chosen unit' });
  const leadership = panel.getByRole('region', { name: 'Leadership' });
  await expect(leadership.getByRole('listitem').filter({ hasText: 'Acting Head of Department' }).getByRole('link', { name: short(people.acting) })).toBeVisible();
  await expect(leadership.getByRole('listitem').filter({ hasText: /^Head of Department/ }).getByRole('link', { name: short(people.hod) })).toBeVisible();
  const unitStaff = panel.getByRole('region', { name: 'Staff', exact: true });
  for (const p of Object.values(people)) await expect(unitStaff.getByRole('link', { name: short(p) })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('staff-unit-leadership.png'), fullPage: true });

  // The close: the cover ends, then the term (the run leaves no one in office).
  await page.goto(offices);
  const end = async (label: string, who: string) => {
    await lane.getByRole('button', { name: label }).click();
    await page.getByRole('button', { name: 'End it early' }).click();
    await page.getByLabel('Reason').fill('The E2E run is over');
    await page.getByRole('button', { name: 'End it now' }).click();
    await thenStepUpIfAsked(page, registrar, page.getByText(`${who}’s appointment has ended. Its access went with it.`));
  };
  await end('Change the acting term', short(people.acting));
  await end('Change the term', short(people.hod));
  await expect(lane.locator('.bar--ended')).toHaveCount(2);
});

test('[P2-S3] the Staff pages: governance bodies, email changes and settings pass axe', async ({ browser, viewport }, info) => {
  test.setTimeout(150_000); // four pages, axe on each
  const registrar = await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true });
  const page = await signIn(browser, viewport, registrar);
  for (const [path, heading, shot] of [
    ['/workspace/staff/bodies', 'Governance bodies', 'staff-bodies'],
    ['/workspace/staff/email-changes', 'Email changes to approve', 'staff-email-changes'],
    ['/workspace/staff/settings', 'Staff settings', 'staff-settings'],
    ['/workspace/staff/offices?vacant=1', 'Offices', 'staff-offices-vacant'],
  ] as const) {
    await page.goto(`${DEMO}${path}`);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    expect(await seriousA11y(page), path).toEqual([]);
    await page.screenshot({ path: info.outputPath(`${shot}.png`), fullPage: true });
  }
});

test('[P2-S3] a lecturer sees no Staff management', async ({ browser, viewport }) => {
  const lecturer = await makeUser('demo-uni', { role: 'LECTURER', mfa: true });
  const page = await signIn(browser, viewport, lecturer);
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  await expect(nav.getByRole('link', { name: 'Staff', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Imports', exact: true })).toHaveCount(0);
  for (const path of ['/workspace/staff', '/workspace/staff/offices', '/workspace/staff/settings', '/workspace/imports/new?importer=staff.profiles']) {
    const res = await page.goto(`${DEMO}${path}`);
    expect(res?.status(), path).toBe(404);
  }
});
