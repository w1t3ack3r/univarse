/**
 * Spec 0048 (P2-S5 PR D2a): a curriculum's review through edge → web → API → scanner → worker → DB. The Registrar reads and
 * changes the approval chain (and puts it back); a preparer submits a draft; the department's HOD (appointed) finds it on
 * the desk and approves it with a scanned document; the faculty's Dean (appointed) returns it with a comment; the
 * preparer reads why and submits it again; both approve; the Registrar finds it on the desk, publishes it and records
 * the regulator's decision; a lecturer reads it, sees the outcome without names, comments or documents, and can do
 * nothing. axe on every screen. Runs on desktop and mobile. Needs ClamAV (the document is scanned).
 */
import AxeBuilder from '@axe-core/playwright';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { activateStaff, animationsSettled, archiveUnitsNamed, cleanup, clearReplayGuardFor, currentTotp, hostUrl, makeDepartment, makeFaculty, makeUser, PASSWORD, randomClientIp, type TestUser } from './fixtures';

const DEMO = hostUrl('demo-uni');
const tags: string[] = [];

type Viewport = { width: number; height: number } | null;
type Signed = { page: Page; u: TestUser };

async function seriousA11y(page: Page) {
  await animationsSettled(page);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  // And nothing wider than the screen (a phone then zooms out, and taps land on the wrong thing).
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  return [...r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`), ...(wide > 1 ? [`the page is ${String(wide)}px wider than the screen`] : [])];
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

/** A step-up is asked for only when the last one is stale: confirm it if it comes, then wait for the outcome. */
async function thenStepUpIfAsked(s: Signed, outcome: Locator) {
  const dialog = s.page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog.or(outcome).first()).toBeVisible({ timeout: 30_000 });
  if (await dialog.isVisible()) await confirmItsMe(s);
  await expect(outcome).toBeVisible({ timeout: 30_000 });
}

/** Switches Academics through the Products page, so the API's product cache is told at once. */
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
async function api<T>(page: Page, method: string, path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
  const r = await page.evaluate(
    async ([m, p, b, h]) => {
      const res = await fetch(p, { method: m, headers: { 'content-type': 'application/json', ...h }, ...(b ? { body: b } : {}) });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as unknown };
    },
    [method, path, body ? JSON.stringify(body) : null, { 'idempotency-key': randomUUID(), ...headers }] as const,
  );
  expect(r.status, `${method} ${path}: ${JSON.stringify(r.body)}`).toBeLessThan(300);
  return r.body as T;
}
/** Confirms it's them through the API (the screens' dialog does the same), for the setup's privileged calls. */
async function stepUp(s: Signed) {
  await clearReplayGuardFor('demo-uni', s.u.username);
  await api(s.page, 'POST', '/api/v1/auth/step-up', { password: PASSWORD, code: currentTotp(s.u) });
}

type Holder = { kind: 'OFFICE' | 'BODY'; key: string };
type Chain = { version: number; stages: { holder: Holder; enabled: boolean }[] };
const sameStages = (a: Chain['stages'], b: Chain['stages']) => JSON.stringify(a.map((x) => [x.holder, x.enabled])) === JSON.stringify(b.map((x) => [x.holder, x.enabled]));
/** Puts the chain's stages as given, if they differ (step-up first; a chain write asks for it). */
async function putChain(s: Signed, stages: Chain['stages']) {
  const now = await api<Chain>(s.page, 'GET', '/api/v1/curriculum/chain');
  if (sameStages(now.stages, stages)) return;
  await stepUp(s);
  await api(s.page, 'PUT', '/api/v1/curriculum/chain', { stages: stages.map(({ holder, enabled }) => ({ holder, enabled })) }, { 'if-match': `"v${String(now.version)}"` });
}

const letters = (n: number) => Array.from({ length: n }, () => 'BCDFGHJKLMNPQRSTVWXZ'[randomInt(20)]).join('');
const pdf = () => Buffer.from(`%PDF-1.4\n% e2e minutes ${randomBytes(8).toString('hex')}\n%%EOF\n`);

/**
 * What a run changed and hasn't put back yet: the chain as it found it, and Academics switched on. Put back here when the
 * test ended before it could (a timeout closes its pages, so its own `finally` can't).
 */
let unrestored: Chain['stages'] | undefined;
let academicsLeftOn = false;

test.afterAll(async ({ browser }) => {
  if (unrestored || academicsLeftOn) {
    const admin = await signIn(browser, null, await makeUser('demo-uni', { role: 'INSTITUTION_ADMIN', mfa: true }));
    await academics(admin, true); // the chain answers 404 while Academics is off
    if (unrestored) {
      const reg = await signIn(browser, null, await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true }));
      await putChain(reg, unrestored);
      unrestored = undefined;
    }
    await academics(admin, false);
    academicsLeftOn = false;
  }
  for (const tag of tags) {
    await archiveUnitsNamed('demo-uni', `E2E Review Department ${tag}`);
    await archiveUnitsNamed('demo-uni', `E2E Review Faculty ${tag}`);
  }
  await cleanup();
});

test('[CUR14a] a curriculum through its review: returned with a comment, approved with a document, published, read by a lecturer', async ({ browser, viewport }, info) => {
  test.slow();
  test.setTimeout(300_000); // six people, several step-ups, a scanned upload
  const tag = letters(4);
  tags.push(tag);
  const faculty = await makeFaculty('demo-uni', `E2E Review Faculty ${tag}`, `F${tag}`);
  const dept = await makeDepartment('demo-uni', `E2E Review Department ${tag}`, `D${tag}`, faculty);
  const code = (n: number) => `${tag} ${String(n)}`;

  const admin = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'INSTITUTION_ADMIN', mfa: true }));
  academicsLeftOn = true;
  await academics(admin, true);
  try {
    // ─── Setup, through the API as the screens would: a programme and its courses; an HOD and a Dean, appointed.
    const reg = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true }));
    // The chain as found, put back at the end whatever happens; the journey runs with its governance-body stages off (it
    // has no body's secretary: the integration tests record a body's decision).
    const found = (await api<Chain>(reg.page, 'GET', '/api/v1/curriculum/chain')).stages;
    unrestored = found;
    await putChain(reg, found.map((x) => (x.holder.kind === 'BODY' ? { ...x, enabled: false } : x)));
    const settings = await api<{ qualifications: { id: string; family: string }[] }>(reg.page, 'GET', '/api/v1/catalogue/settings');
    const bsc = settings.qualifications.find((q) => q.family === 'bachelor');
    if (!bsc) throw new Error('demo-uni has no bachelor’s qualification');
    const prog = await api<{ id: string }>(reg.page, 'POST', '/api/v1/programmes', { name: `E2E Review Studies ${tag}`, qualificationId: bsc.id, studyMode: 'FULL_TIME', ownerId: dept, normalSemesters: 8 });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
    const courses: string[] = [];
    for (const [n, units] of [
      [101, 3],
      [102, 3],
      [103, 2],
    ] as const) {
      courses.push((await api<{ id: string }>(reg.page, 'POST', '/api/v1/courses', { code: code(n), title: `Review Course ${String(n)} ${tag}`, creditUnits: units, ownerId: dept, effectiveFrom: today })).id);
    }
    await stepUp(admin);
    const offices = await api<{ data: { id: string; key: string }[] }>(admin.page, 'GET', '/api/v1/offices');
    const office = (k: string) => offices.data.find((o) => o.key === k)?.id ?? '';
    const holder = async (unitId: string, officeKey: string, n: number): Promise<TestUser> => {
      const staffNumber = `E2R${tag}${String(n)}`;
      const s = await api<{ id: string }>(admin.page, 'POST', '/api/v1/staff', { staffNumber, surname: `Reviewer${tag}`, firstName: `Staff${String(n)}`, primaryUnitId: unitId, email: `e2r-${tag.toLowerCase()}-${String(n)}@e2e.test` });
      await api(admin.page, 'POST', '/api/v1/appointments', { officeId: office(officeKey), staffId: s.id, unitId, startsOn: today, reason: 'Appointed' });
      return activateStaff('demo-uni', staffNumber);
    };
    const hodUser = await holder(dept, 'department_head', 1);
    const deanUser = await holder(faculty, 'dean', 2);

    // A preparer of the department (prepares; holds no office, so decides no stage) and a draft with two courses.
    const prep = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'HOD', mfa: true, unitId: dept }));
    const v = await api<{ id: string; version: number }>(prep.page, 'POST', '/api/v1/curricula', { programmeId: prog.id, cohort: '2025/2026' });
    const entry = (courseId: string, semester: number) => ({ courseId, level: 1, period: { semester }, kind: 'COMPULSORY', group: null });
    await api(prep.page, 'PUT', `/api/v1/curricula/${v.id}/contents`, { entries: [entry(courses[0] ?? '', 1), entry(courses[1] ?? '', 2)], groups: [], rules: [], requirements: [] }, { 'if-match': `"v${String(v.version)}"` });

    // ─── The Registrar: the approval chain on screen; the body's stage switched on, saved, switched off again, saved.
    // A second tab, opened first, is left behind by those saves (below).
    const regOld = await reg.page.context().newPage();
    await regOld.goto(`${DEMO}/workspace/academic-settings`);
    await reg.page.goto(`${DEMO}/workspace/academic-settings`);
    const chain = reg.page.getByRole('region', { name: 'Curriculum approval chain' });
    const bodyStage = chain.getByRole('listitem').filter({ hasText: 'A governance body' }).first();
    await expect(bodyStage).toContainText('off: skipped');
    expect(await seriousA11y(reg.page)).toEqual([]);
    await bodyStage.getByRole('checkbox', { name: 'On' }).check();
    await chain.getByRole('button', { name: 'Save the chain' }).click();
    await thenStepUpIfAsked(reg, chain.getByText('The chain is saved.'));
    await expect(bodyStage).not.toContainText('off: skipped');
    await bodyStage.getByRole('checkbox', { name: 'On' }).uncheck();
    await chain.getByRole('button', { name: 'Save the chain' }).click();
    await expect(bodyStage).toContainText('off: skipped', { timeout: 30_000 });
    await chain.screenshot({ path: info.outputPath('0-chain.png') });
    // The old tab saves a change: 412, and it then shows the chain as it is now (its own change dropped), so a retry is
    // made on the latest.
    const oldChain = regOld.getByRole('region', { name: 'Curriculum approval chain' });
    const oldDean = oldChain.getByRole('listitem').filter({ hasText: 'Dean' }).first();
    await oldDean.getByRole('checkbox', { name: 'On' }).uncheck();
    await oldChain.getByRole('button', { name: 'Save the chain' }).click();
    await expect(oldChain.getByText('Someone else changed this while you were editing.', { exact: false })).toBeVisible({ timeout: 30_000 });
    await expect(oldDean.getByRole('checkbox', { name: 'On' })).toBeChecked();
    await expect(oldChain.getByRole('button', { name: 'Save the chain' })).toBeDisabled();
    await regOld.close();

    // ─── The preparer submits it. A second tab, opened first, then tries to submit too: 412, and it shows the review.
    const prepOld = await prep.page.context().newPage();
    await prepOld.goto(`${DEMO}/workspace/curricula/${v.id}`);
    await prep.page.goto(`${DEMO}/workspace/curricula/${v.id}`);
    const review = prep.page.getByRole('region', { name: 'Review', exact: true });
    await expect(review.getByText('Not submitted yet.')).toBeVisible();
    await review.getByRole('button', { name: 'Submit for review' }).click();
    await review.getByRole('button', { name: 'Submit for review' }).click();
    await expect(review.getByText('In review.', { exact: false }).first()).toBeVisible();
    await expect(review.getByText('Waiting for a decision')).toBeVisible();
    expect(await seriousA11y(prep.page)).toEqual([]);
    const oldReview = prepOld.getByRole('region', { name: 'Review', exact: true });
    await oldReview.getByRole('button', { name: 'Submit for review' }).click();
    await oldReview.getByRole('button', { name: 'Submit for review' }).click();
    await expect(oldReview.getByText('Someone else changed this while you were editing.', { exact: false })).toBeVisible({ timeout: 30_000 });
    await expect(oldReview.getByText('In review.', { exact: false }).first()).toBeVisible({ timeout: 30_000 });
    await prepOld.close();

    // ─── The HOD: the desk shows it; approved with the department's minutes, scanned first.
    const hod = await signIn(browser, viewport, hodUser);
    await hod.page.goto(`${DEMO}/workspace/programmes`);
    const toDecide = hod.page.getByRole('article', { name: /Curricula to decide/ });
    await expect(toDecide).toBeVisible();
    expect(await seriousA11y(hod.page)).toEqual([]);
    await toDecide.screenshot({ path: info.outputPath('0-desk.png') });
    await toDecide.getByRole('link', { name: new RegExp(`E2E Review Studies ${tag}`) }).click();
    await expect(hod.page).toHaveURL(`${DEMO}/workspace/curricula/${v.id}`);
    const hodReview = hod.page.getByRole('region', { name: 'Review', exact: true });
    await hodReview.getByRole('button', { name: 'Approve', exact: true }).click();
    await hodReview.locator('input[type="file"]').setInputFiles({ name: `Department minutes ${tag}.pdf`, mimeType: 'application/pdf', buffer: pdf() });
    await expect(hodReview.getByText('Ready')).toBeVisible({ timeout: 60_000 });
    await hodReview.getByLabel('Comment (optional)').fill('The department approves.');
    expect(await seriousA11y(hod.page)).toEqual([]);
    await hod.page.screenshot({ path: info.outputPath('1-approving.png'), fullPage: true });
    await hodReview.getByRole('button', { name: 'Approve it' }).click();
    await thenStepUpIfAsked(hod, hodReview.getByRole('link', { name: `Department minutes ${tag}.pdf` }));

    // ─── The Dean: returned for correction, with a comment.
    const dean = await signIn(browser, viewport, deanUser);
    await dean.page.goto(`${DEMO}/workspace/curricula/${v.id}`);
    const deanReview = dean.page.getByRole('region', { name: 'Review', exact: true });
    await expect(deanReview.getByRole('link', { name: `Department minutes ${tag}.pdf` })).toBeVisible();
    await deanReview.getByRole('button', { name: 'Return for correction' }).click();
    await deanReview.getByRole('button', { name: 'Return it' }).click();
    await expect(deanReview.getByText('Say what to correct.')).toBeVisible();
    await deanReview.getByLabel('What to correct').fill('Add the third course to the second semester.');
    await deanReview.getByRole('button', { name: 'Return it' }).click();
    await thenStepUpIfAsked(dean, deanReview.getByText('Returned for correction.', { exact: false }).first());

    // ─── The preparer reads why, corrects it, and submits it again: the chain starts again at the first stage.
    await prep.page.reload();
    await expect(review.getByText('Add the third course to the second semester.')).toBeVisible();
    await prep.page.getByRole('button', { name: 'Edit 100 Level, Second semester' }).click();
    const editor = prep.page.getByRole('region', { name: 'Editing Second semester' });
    await editor.getByLabel('Add a course').fill(code(103));
    await editor.getByRole('button', { name: `Add ${code(103)}` }).click();
    await editor.getByRole('button', { name: 'Save second semester' }).click();
    await expect(editor).toBeHidden(); // it closes once the saved version is drawn
    await expect(prep.page.getByRole('region', { name: '100 Level, Second semester' })).toContainText(code(103));
    await review.getByRole('button', { name: 'Submit for review' }).click();
    await review.getByRole('button', { name: 'Submit for review' }).click();
    await expect(review.getByText(/Submission 2/).first()).toBeVisible();

    // ─── Both approve it now.
    await hod.page.reload();
    await hodReview.getByRole('button', { name: 'Approve', exact: true }).click();
    await hodReview.getByRole('button', { name: 'Approve it' }).click();
    // The HOD's own row in the trail: it reads “Waiting for a decision” until the approval lands (the form's help text
    // also says “approved”, so a bare text match would pass before it did).
    await thenStepUpIfAsked(hod, hodReview.getByRole('listitem').filter({ hasText: 'Head of Department' }).getByText('Approved', { exact: true }));
    await dean.page.reload();
    await deanReview.getByRole('button', { name: 'Approve', exact: true }).click();
    await deanReview.getByRole('button', { name: 'Approve it' }).click();
    await thenStepUpIfAsked(dean, deanReview.getByText('Approved through every stage.', { exact: false }).first());

    // ─── The Registrar: on the desk to publish; published; the regulator's decision recorded beside it.
    await reg.page.goto(`${DEMO}/workspace/programmes`);
    const toPublish = reg.page.getByRole('article', { name: /Curricula to publish/ });
    await toPublish.getByRole('link', { name: new RegExp(`E2E Review Studies ${tag}`) }).click();
    const regReview = reg.page.getByRole('region', { name: 'Review', exact: true });
    await regReview.getByRole('button', { name: 'Publish it' }).click();
    await regReview.getByRole('button', { name: 'Publish it' }).click();
    await thenStepUpIfAsked(reg, reg.page.getByText('Published', { exact: true }).first());
    await regReview.getByRole('button', { name: 'Record a regulator’s decision' }).click();
    await regReview.getByLabel('Its reference (optional)').fill(`NUC/${tag}/1`);
    await regReview.getByRole('button', { name: 'Record the decision' }).click();
    await expect(regReview.getByText(`NUC/${tag}/1`, { exact: false })).toBeVisible();
    expect(await seriousA11y(reg.page)).toEqual([]);
    await reg.page.screenshot({ path: info.outputPath('2-published.png'), fullPage: true });

    // ─── A lecturer reads it: the outcome, no names, comments or documents, and nothing to do.
    const lect = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'LECTURER', mfa: true, unitId: dept }));
    await lect.page.goto(`${DEMO}/workspace/curricula/${v.id}`);
    const lectReview = lect.page.getByRole('region', { name: 'Review', exact: true });
    await expect(lectReview.getByText('Approved through every stage.', { exact: false }).first()).toBeVisible();
    await expect(lectReview.getByText('The department approves.')).toHaveCount(0);
    await expect(lectReview.getByRole('link', { name: /Department minutes/ })).toHaveCount(0);
    await expect(lectReview.getByRole('button')).toHaveCount(0);
    expect(await seriousA11y(lect.page)).toEqual([]);
    await lect.page.screenshot({ path: info.outputPath('3-lecturer.png'), fullPage: true });
    await putChain(reg, found);
    unrestored = undefined;
  } finally {
    await academics(admin, false); // the seeded state
    academicsLeftOn = false;
  }
});
