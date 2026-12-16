/**
 * Spec 0048 (P2-S5 PR D1), acceptance 13: the curriculum screens through edge → web → API → DB. The administrator
 * switches Academics on; the Registrar sets up a programme of the run's own department and its courses (through the API,
 * as the catalogue's screens would); the department's HOD starts a draft from the programme's levels, edits it one
 * semester at a time (courses found by code, an elective group with its bounds, a prerequisite), makes a new version
 * from it, changes that, and reads what changed. axe on every screen. Runs on desktop and mobile.
 */
import AxeBuilder from '@axe-core/playwright';
import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { animationsSettled, archiveUnitsNamed, cleanup, clearReplayGuardFor, currentTotp, hostUrl, makeDepartment, makeUser, PASSWORD, randomClientIp, type TestUser } from './fixtures';

const DEMO = hostUrl('demo-uni');
const tags: string[] = [];

type Viewport = { width: number; height: number } | null;
type Signed = { page: Page; u: TestUser };

async function seriousA11y(page: Page) {
  await animationsSettled(page);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`);
}

async function signIn(browser: Browser, viewport: Viewport, u: TestUser): Promise<Signed> {
  const context = await browser.newContext({ ...(viewport ? { viewport } : {}), extraHTTPHeaders: { 'x-forwarded-for': randomClientIp() } });
  const page = await context.newPage();
  await page.goto(`${DEMO}/login`);
  await page.getByLabel('Matric number, staff number or email').fill(u.username);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${DEMO}/login/verify`);
  await clearReplayGuardFor('demo-uni', u.username);
  await page.getByLabel('6-digit code').fill(currentTotp(u));
  await expect(page).toHaveURL(`${DEMO}/workspace`);
  return { page, u };
}

async function confirmItsMe(s: Signed) {
  const dialog = s.page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog).toBeVisible();
  await clearReplayGuardFor('demo-uni', s.u.username);
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByLabel('Code from your authenticator app').fill(currentTotp(s.u));
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
}

/** Switches Academics through the Products page, so the API's product cache is told at once (as settings.e2e.ts does). */
async function academics(admin: Signed, on: boolean) {
  await admin.page.goto(`${DEMO}/workspace/products`);
  const confirm = admin.page.getByRole('button', { name: 'Confirm it’s me' });
  if (await confirm.isVisible()) {
    await confirm.click();
    await confirmItsMe(admin);
  }
  const sw = admin.page.getByRole('switch', { name: 'Academics' });
  if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', String(on));
}

/** A call to the API from the signed-in page, as its own screens make them (same origin, its cookie). */
async function api<T>(page: Page, method: string, path: string, body?: object): Promise<T> {
  const r = await page.evaluate(
    async ([m, p, b, key]) => {
      const res = await fetch(p, { method: m, headers: { 'content-type': 'application/json', 'idempotency-key': key }, ...(b ? { body: b } : {}) });
      return { status: res.status, body: (await res.json()) as unknown };
    },
    [method, path, body ? JSON.stringify(body) : null, randomUUID()] as const,
  );
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body as T;
}

const letters = (n: number) => Array.from({ length: n }, () => 'BCDFGHJKLMNPQRSTVWXZ'[randomInt(20)]).join('');

test.afterAll(async () => {
  for (const tag of tags) await archiveUnitsNamed('demo-uni', `E2E Curriculum Department ${tag}`);
  await cleanup();
});

test('[CUR13] an HOD prepares a draft from the programme’s levels, edits it, makes a new version from it, and reads what changed', async ({ browser, viewport }, info) => {
  test.slow(); // three sessions, a step-up, and a draft edited semester by semester
  const tag = letters(4);
  tags.push(tag);
  const dept = await makeDepartment('demo-uni', `E2E Curriculum Department ${tag}`, `C${tag}`);
  const code = (n: number) => `${tag} ${String(n)}`;

  const admin = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'INSTITUTION_ADMIN', mfa: true }));
  await academics(admin, true);
  try {
    // The Registrar: the programme and its courses, as the catalogue's screens make them.
    const reg = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true }));
    const settings = await api<{ qualifications: { id: string; family: string }[] }>(reg.page, 'GET', '/api/v1/catalogue/settings');
    const bsc = settings.qualifications.find((q) => q.family === 'bachelor');
    if (!bsc) throw new Error('demo-uni has no bachelor’s qualification');
    const prog = await api<{ id: string; name: string }>(reg.page, 'POST', '/api/v1/programmes', {
      name: `E2E Curriculum Studies ${tag}`,
      qualificationId: bsc.id,
      studyMode: 'FULL_TIME',
      ownerId: dept,
      normalSemesters: 8,
    });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
    for (const [n, title, units] of [
      [101, 'Introduction to the Discipline', 3],
      [103, 'Foundations of Method', 2],
      [105, 'Field Methods', 2],
      [102, 'Further Method', 3],
    ] as const) {
      await api(reg.page, 'POST', '/api/v1/courses', { code: code(n), title: `${title} ${tag}`, creditUnits: units, ownerId: dept, effectiveFrom: today });
    }

    // The HOD of the run's department: the programme's page has its Curricula, empty.
    const hod = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'HOD', mfa: true, unitId: dept }));
    const page = hod.page;
    await page.goto(`${DEMO}/workspace/programmes/${prog.id}`);
    const curricula = page.getByRole('region', { name: 'Curricula' });
    await expect(curricula.getByText('No curriculum yet.')).toBeVisible();
    expect(await seriousA11y(page)).toEqual([]);

    // A draft from the programme's levels.
    await curricula.getByRole('button', { name: 'Start a curriculum' }).click();
    await curricula.getByLabel('First cohort').fill('2025/2026');
    await curricula.getByLabel('Nothing: the programme’s levels, ready to fill').check();
    await curricula.getByRole('button', { name: 'Start the draft' }).click();
    await expect(page).toHaveURL(/\/workspace\/curricula\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: /^Curriculum 2025\.\d+$/ })).toBeVisible();
    await expect(page.getByText('Draft', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: '100 Level' })).toBeVisible();
    expect(await seriousA11y(page)).toEqual([]);
    await page.screenshot({ path: info.outputPath('1-draft.png'), fullPage: true });

    // 100 Level, first semester: two courses found by code, one of them an elective with its bounds.
    await page.getByRole('button', { name: 'Edit 100 Level, First semester' }).click();
    const editor = page.getByRole('region', { name: 'Editing First semester' });
    for (const n of [101, 103, 105]) {
      await editor.getByLabel('Add a course').fill(code(n));
      await editor.getByRole('button', { name: `Add ${code(n)}` }).click();
    }
    // The row whose own code chip is this course (every row also lists the others as possible prerequisites).
    await editor.locator('.erow', { has: page.locator('.erow__line .code-chip', { hasText: code(105) }) }).getByLabel('It’s').selectOption('ELECTIVE');
    // Saving without a bound is refused in plain words.
    await editor.getByRole('button', { name: 'Save first semester' }).click();
    await expect(editor.getByRole('alert')).toContainText('at least one bound');
    await editor.getByLabel('At least (courses)').fill('1');
    expect(await seriousA11y(page)).toEqual([]);
    await page.screenshot({ path: info.outputPath('2-editing.png'), fullPage: true });
    await editor.getByRole('button', { name: 'Save first semester' }).click();
    await expect(editor).toBeHidden();
    const first = page.getByRole('region', { name: '100 Level, First semester' });
    await expect(first.getByText(`Introduction to the Discipline ${tag}`)).toBeVisible();
    await expect(first.getByText('Choose at least 1 course')).toBeVisible();

    // The second semester: a course that needs one from the first.
    await page.getByRole('button', { name: 'Edit 100 Level, Second semester' }).click();
    const second = page.getByRole('region', { name: 'Editing Second semester' });
    await second.getByLabel('Add a course').fill(code(102));
    await second.getByRole('button', { name: `Add ${code(102)}` }).click();
    await second.getByText('No prerequisites').click();
    await second.getByRole('checkbox', { name: code(101) }).check();
    await second.getByRole('button', { name: 'Save second semester' }).click();
    await expect(second).toBeHidden();
    await expect(page.getByRole('region', { name: '100 Level, Second semester' }).getByText(`Needs ${code(101)}`)).toBeVisible();
    expect(await seriousA11y(page)).toEqual([]);
    await page.screenshot({ path: info.outputPath('3-draft-filled.png'), fullPage: true });

    // A new version from it, for the next cohort: nothing has changed yet.
    await page.getByRole('button', { name: 'Make a new version from it' }).click();
    await expect(page.getByLabel('First cohort')).toHaveValue('2026/2027');
    await page.getByRole('button', { name: 'Make the new version' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /^Curriculum 2026\.\d+$/ })).toBeVisible();
    const changes = page.getByRole('region', { name: /^What changed since version 2025\.\d+$/ });
    await expect(changes.getByText(/Nothing yet/)).toBeVisible();

    // Changed: one course out of the first semester. What changed says so.
    await page.getByRole('button', { name: 'Edit 100 Level, First semester' }).click();
    const again = page.getByRole('region', { name: 'Editing First semester' });
    await again.getByRole('button', { name: `Remove ${code(103)}` }).click();
    await again.getByRole('button', { name: 'Save first semester' }).click();
    await expect(again).toBeHidden();
    await expect(changes.getByRole('heading', { name: 'Removed' })).toBeVisible();
    await expect(changes.getByText(`Foundations of Method ${tag}`)).toBeVisible();
    await expect(changes.getByText('Was 100 Level, First semester, compulsory')).toBeVisible();
    expect(await seriousA11y(page)).toEqual([]);
    await page.screenshot({ path: info.outputPath('4-what-changed.png'), fullPage: true });

    // The programme's page lists both, in progress.
    await page.goto(`${DEMO}/workspace/programmes/${prog.id}`);
    await expect(curricula.getByText('In progress')).toBeVisible();
    await expect(curricula.getByRole('link', { name: /Version 2025\.\d+/ })).toBeVisible();
    await expect(curricula.getByRole('link', { name: /Version 2026\.\d+/ })).toBeVisible();
    await expect(curricula.getByText('None is published for new students yet.')).toBeVisible();
    expect(await seriousA11y(page)).toEqual([]);
    await page.screenshot({ path: info.outputPath('5-programme.png'), fullPage: true });
  } finally {
    await academics(admin, false); // the seeded state
  }
});
