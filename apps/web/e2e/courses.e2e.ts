/**
 * Spec 0047 (P2-S4 PR D2), acceptance 18: the Courses and Equivalences screens through edge → web → API → scanner →
 * worker → DB, in one journey across both PRs. The Registrar imports a programme (D1's template), then the course
 * template filled in (a semester written "Harmattan" is matched on the way); the HOD of the run's department proposes an
 * equivalence between two of those courses, limited to that programme; the Registrar finds it on the desk and approves
 * it with the academic body's decision; the unit page shows the department's programmes and courses. A lecturer reads
 * the catalogue and the approved equivalence, and can change nothing. axe on every screen. Runs on desktop and mobile.
 * Needs ClamAV (uploads are scanned). The struck-through question needs an .xlsx (a CSV can't strike text through): the
 * API's import tests cover it.
 */
import AxeBuilder from '@axe-core/playwright';
import { randomInt } from 'node:crypto';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { animationsSettled, archiveUnitsNamed, cleanup, clearReplayGuardFor, currentTotp, hostUrl, makeDepartment, makeUser, navTo, PASSWORD, randomClientIp, type TestUser } from './fixtures';

const DEMO = hostUrl('demo-uni');
const tags: string[] = [];

test.afterAll(async () => {
  for (const tag of tags) await archiveUnitsNamed('demo-uni', `E2E Course Department ${tag}`);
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
/** Letters only: the tag goes into names and codes (a course code is two to six letters, then digits). */
const letters = (n: number) => Array.from({ length: n }, () => 'BCDFGHJKLMNPQRSTVWXZ'[randomInt(20)]).join('');

/** The two templates' headings, in their order (the importers' field labels; neither template has a faculty column). */
const PROGRAMME_HEADINGS = ['Programme', 'Qualification', 'Code', 'Department', 'Study mode', 'Duration', 'Minimum duration', 'Maximum duration', 'Entry modes', 'Direct Entry duration', 'Units to graduate', 'First session', 'Status', 'Description'];
const COURSE_HEADINGS = ['Course code', 'Course title', 'Credit units', 'Department', 'Level', 'Semester', 'Tags', 'Status', 'Description'];

/** Uploads a filled template on the importer's start page and waits for the import's own page. */
async function upload(page: Page, name: string, body: Buffer) {
  await page.locator('#import-file').setInputFiles({ name, mimeType: 'text/csv', buffer: body });
  await expect(page).toHaveURL(/\/workspace\/imports\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  await expect(page.getByText('UniVarse recognised its own template, so the columns were matched for you.')).toBeVisible({ timeout: 30_000 });
}

test('[P2-S4] programmes, then courses, are imported; an HOD proposes an equivalence and the Registrar approves it; a lecturer reads', async ({ browser, viewport }, info) => {
  test.setTimeout(540_000); // two imports through the scanner and worker, step-ups, three sign-ins, axe on every screen
  const tag = letters(5);
  tags.push(tag);
  const deptName = `E2E Course Department ${tag}`;
  const deptCode = `C${tag}`;
  const deptId = await makeDepartment('demo-uni', deptName, deptCode);
  const programme = `E2E Software Studies ${tag}`;
  const courses = {
    next: { code: `${tag} 201`, title: `E2E Structured Programming ${tag}` },
    old: { code: `${tag} 101`, title: `E2E Programming Methods ${tag}` },
    lab: { code: `${tag} 202`, title: `E2E Data Laboratory ${tag}` },
  };
  const pair = `${courses.next.code} and ${courses.old.code} count for one another`;

  const registrar = await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true });
  const hod = await makeUser('demo-uni', { role: 'HOD', mfa: true, unitId: deptId });
  const page = await signIn(browser, viewport, registrar);

  // ─── The programme first (D1's importer), so the equivalence can be limited to it.
  await page.goto(`${DEMO}/workspace/imports/new?importer=catalogue.programmes`);
  await expect(page.getByRole('heading', { name: 'Import programmes', level: 1 })).toBeVisible();
  await upload(page, `programmes-${tag}.csv`, csv([PROGRAMME_HEADINGS, [programme, 'B.Sc.', `S${tag}`, deptCode, 'Full-time', '4 years', '', '', 'UTME, Direct Entry', '', '', '', 'Active', '']]));
  await expect(page.getByRole('heading', { name: '1 programme to add' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Add 1 programme' }).click();
  await thenStepUpIfAsked(page, registrar, page.getByRole('heading', { name: '1 programme added' }));

  // ─── Courses: the list, then "Import courses" with the template filled in.
  await navTo(page, 'Courses');
  await expect(page).toHaveURL(`${DEMO}/workspace/courses`);
  await expect(page.getByRole('heading', { name: 'Courses', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Every course' })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.getByRole('link', { name: 'Import courses' }).click();
  await expect(page).toHaveURL(`${DEMO}/workspace/imports/new?importer=catalogue.courses`);
  await expect(page.getByRole('heading', { name: 'Import courses', level: 1 })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download the template' }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  expect(await seriousA11y(page)).toEqual([]);
  const row = (c: { code: string; title: string }, units: string, level: string, semester: string, tagged: string, status: string) => [c.code, c.title, units, deptCode, level, semester, tagged, status, ''];
  await upload(
    page,
    `courses-${tag}.csv`,
    csv([
      COURSE_HEADINGS,
      row(courses.next, '3', '200 Level', 'Second', '', 'Active'),
      row(courses.old, '3 units', '100L', 'First', '', 'Retired'),
      row(courses.lab, '2', '200 Level', 'Harmattan', 'Laboratory', 'Active'),
    ]),
  );
  // "Harmattan" isn't a semester UniVarse knows: it's the person's to match, and the add waits for it.
  await expect(page.getByRole('heading', { name: 'Values to match' })).toBeVisible();
  await expect(page.getByText('First match the values above.')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('courses-import-held.png'), fullPage: true });
  await page.getByLabel('What “Harmattan” means').selectOption({ label: 'Second semester' });
  await page.getByRole('button', { name: 'Use these and check again' }).click();
  await expect(page.getByRole('heading', { name: 'Values to match' })).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: '3 courses to add' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('cell', { name: new RegExp(courses.lab.title) })).toBeVisible();
  await page.getByRole('button', { name: 'Add 3 courses' }).click();
  await thenStepUpIfAsked(page, registrar, page.getByRole('heading', { name: '3 courses added' }));
  expect(await seriousA11y(page)).toEqual([]);
  await page.getByRole('link', { name: 'See them in Courses' }).click();
  await expect(page).toHaveURL(`${DEMO}/workspace/courses`);
  // The retired one is left out of the list, and found among the retired.
  await page.getByLabel('Code or title').fill(tag);
  await page.getByRole('button', { name: 'Find' }).click();
  await expect(page).toHaveURL(`${DEMO}/workspace/courses?q=${tag}`);
  await expect(page.getByRole('link', { name: new RegExp(courses.next.title) })).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(courses.lab.title) })).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(courses.old.title) })).toHaveCount(0);
  await page.goto(`${DEMO}/workspace/courses?q=${tag}&status=RETIRED`);
  await expect(page.getByRole('link', { name: new RegExp(courses.old.title) })).toBeVisible();
  await page.screenshot({ path: info.outputPath('courses-list.png'), fullPage: true });

  // ─── The HOD of the department proposes: the new course counts for the old one, and back, for the programme.
  const hPage = await signIn(browser, viewport, hod);
  await navTo(hPage, 'Courses');
  await expect(hPage.getByRole('link', { name: 'Add a course' })).toHaveCount(0); // proposing isn't changing the catalogue
  await hPage.goto(`${DEMO}/workspace/courses?q=${encodeURIComponent(courses.next.code)}`);
  await hPage.getByRole('link', { name: new RegExp(courses.next.title) }).click();
  await expect(hPage.getByRole('heading', { name: new RegExp(courses.next.title), level: 1 })).toBeVisible();
  await expect(hPage.getByRole('button', { name: 'Edit the facts' })).toHaveCount(0);
  expect(await seriousA11y(hPage)).toEqual([]);
  await hPage.getByRole('link', { name: 'Propose one' }).click();
  await expect(hPage.getByRole('heading', { name: 'Propose an equivalence', level: 1 })).toBeVisible();
  const other = hPage.getByRole('group', { name: 'The other side' });
  await other.getByLabel('Find a course').fill(courses.old.code);
  await other.getByRole('button', { name: 'Find' }).click();
  await other.getByRole('button', { name: `Add ${courses.old.code}` }).click(); // retired, and still nameable (Q18)
  const scope = hPage.getByRole('group', { name: 'For which programmes' });
  await scope.getByLabel('Find a programme').fill(tag);
  await scope.getByRole('button', { name: 'Find' }).click();
  await scope.getByRole('button', { name: 'Limit it to this' }).first().click();
  await hPage.getByLabel('Reason').fill('Renumbered in the new curriculum; the content is the same.');
  expect(await seriousA11y(hPage)).toEqual([]);
  await hPage.screenshot({ path: info.outputPath('equivalence-propose.png'), fullPage: true });
  await hPage.getByRole('button', { name: 'Propose it' }).click();
  await expect(hPage).toHaveURL(/\/workspace\/equivalences\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const equivalence = hPage.url();
  await expect(hPage.getByRole('heading', { name: pair, level: 1 })).toBeVisible();
  await expect(hPage.getByText('Waiting for a decision').first()).toBeVisible();
  await expect(hPage.getByText(`Proposed ${hod.displayName}`)).toBeVisible();
  await expect(hPage.getByRole('button', { name: 'Approve it' })).toHaveCount(0); // never one's own, nor without the permission
  await expect(hPage.getByRole('button', { name: 'Withdraw your proposal' })).toBeVisible();
  expect(await seriousA11y(hPage)).toEqual([]);

  // ─── The Registrar: the desk shows it; they record the Senate's decision.
  await navTo(page, 'Courses');
  await expect(page.getByRole('heading', { name: /^Equivalences to decide/ })).toBeVisible();
  await page.goto(`${DEMO}/workspace/equivalences?show=TO_DECIDE`);
  await expect(page.getByRole('link', { name: 'Yours to decide' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: pair }).click();
  await expect(page).toHaveURL(equivalence);
  await expect(page.getByText(programme)).toBeVisible();
  await page.getByRole('button', { name: 'Approve it' }).click();
  await expect(page.getByRole('heading', { name: 'Approve this equivalence' })).toBeFocused();
  await page.getByLabel('Its reference (optional)').fill(`SEN/E2E/${tag}`);
  expect(await seriousA11y(page)).toEqual([]);
  await page.getByRole('button', { name: 'Approve it' }).click();
  await thenStepUpIfAsked(page, registrar, page.getByText('The equivalence is approved.'));
  await expect(page.getByText(`Approved ${registrar.displayName}`)).toBeVisible();
  await expect(page.getByText(`(SEN/E2E/${tag})`)).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('equivalence-approved.png'), fullPage: true });

  // ─── The unit page: the department's programme and courses.
  await navTo(page, 'Structure');
  await page.getByLabel('Find a unit').fill(deptCode);
  await page.getByRole('button', { name: new RegExp(deptName) }).first().click();
  const panel = page.getByRole('complementary', { name: 'The chosen unit' });
  await expect(panel.getByRole('region', { name: 'Programmes' }).getByRole('link', { name: new RegExp(programme) })).toBeVisible();
  const unitCourses = panel.getByRole('region', { name: 'Courses' });
  await expect(unitCourses.getByRole('link', { name: new RegExp(courses.next.title) })).toBeVisible();
  await expect(unitCourses.getByRole('link', { name: new RegExp(courses.lab.title) })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('unit-catalogue.png'), fullPage: true });

  // ─── A lecturer reads the catalogue and the approved equivalence, and can change nothing.
  const lecturer = await makeUser('demo-uni', { role: 'LECTURER', mfa: true });
  const lPage = await signIn(browser, viewport, lecturer);
  await navTo(lPage, 'Courses');
  await expect(lPage.getByRole('link', { name: 'Add a course' })).toHaveCount(0);
  await expect(lPage.getByRole('link', { name: 'Import courses' })).toHaveCount(0);
  await expect(lPage.getByRole('heading', { name: /^Equivalences to decide/ })).toHaveCount(0);
  await lPage.goto(`${DEMO}/workspace/courses?q=${encodeURIComponent(courses.old.code)}&status=RETIRED`);
  await lPage.getByRole('link', { name: new RegExp(courses.old.title) }).click();
  await expect(lPage.getByRole('button', { name: 'Bring it back' })).toHaveCount(0);
  await expect(lPage.getByRole('link', { name: 'Propose one' })).toHaveCount(0);
  await expect(lPage.getByRole('link', { name: pair })).toBeVisible();
  expect(await seriousA11y(lPage)).toEqual([]);
  await lPage.getByRole('link', { name: pair }).click();
  await expect(lPage.getByText('Approved', { exact: true }).first()).toBeVisible();
  await expect(lPage.getByText(/^Who proposed and decided it shows to those/)).toBeVisible();
  await expect(lPage.getByRole('group', { name: 'Act on this equivalence' })).toHaveCount(0);
  expect(await seriousA11y(lPage)).toEqual([]);
  await lPage.screenshot({ path: info.outputPath('equivalence-lecturer.png'), fullPage: true });
  await lPage.goto(`${DEMO}/workspace/equivalences`);
  await expect(lPage.getByRole('link', { name: 'Approved' })).toHaveAttribute('aria-current', 'page');
  await expect(lPage.getByRole('link', { name: 'Yours to decide' })).toHaveCount(0);
});
