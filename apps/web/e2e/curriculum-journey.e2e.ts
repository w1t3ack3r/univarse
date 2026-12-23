/**
 * Spec 0048 acceptance 14 (P2-S5 PR D2b), and J2 (spec 0040's exit 1; spec 0049 acceptance 15): one journey across S3 to
 * S6, through edge → web → API → scanner → worker → DB. The Registrar imports a faculty and its department (S3's
 * structure importer) and their staff (the staff importer), then a programme and its courses (S4's importers); the programme's coordinator imports its curriculum
 * from the programme's page, bounds its electives and makes the draft, then prepares and submits it; the department's
 * HOD approves; the faculty's Dean returns it; the coordinator corrects and resubmits it; the HOD and the Dean approve;
 * Senate's secretary records Senate's approval; the Registrar publishes it; a lecturer reads it and can change nothing;
 * then the Registrar rolls the institution into its next session through the wizard (S6), which is active with its first
 * semester and its windows.
 * Each person finds it on their desk. axe on every screen; desktop and mobile. Senate's stage is on for the journey and
 * the chain is put back as found. Needs ClamAV (every import's file is scanned).
 */
import { expect, test, type Page } from '@playwright/test';
import { academics, api, DEMO, lagosToday, Leftovers, letters, putChain, seriousA11y, signIn, stepUp, thenStepUpIfAsked, type Chain, type Signed } from './curriculum-helpers';
import { randomInt } from 'node:crypto';
import { cancelOpenRollovers, rollOver, sourceSession } from './calendar-helpers';
import { activateStaff, archiveUnitsNamed, cleanup, grantInstitutionRole, makeUser, type TestUser } from './fixtures';

const tags: string[] = [];
const left = new Leftovers();
/** Memberships the run made (Senate's secretary), ended at the end. */
const memberships: { bodyId: string; memberId: string }[] = [];

const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')).join('\r\n'), 'utf8');
/** The S4 templates' headings, in their order (as programmes.e2e.ts and courses.e2e.ts write them). */
const PROGRAMME_HEADINGS = ['Programme', 'Qualification', 'Code', 'Department', 'Study mode', 'Duration', 'Minimum duration', 'Maximum duration', 'Entry modes', 'Direct Entry duration', 'Units to graduate', 'First session', 'Status', 'Description'];
const COURSE_HEADINGS = ['Course code', 'Course title', 'Credit units', 'Department', 'Level', 'Semester', 'Tags', 'Status', 'Description'];
/** A department's own curriculum sheet: the curriculum template's headings, so its columns are guessed. */
const CURRICULUM_HEADINGS = ['Level', 'Semester', 'Course code', 'Course title', 'Units', 'Status', 'Prerequisites'];
/** The staff template's headings, in their order (as staff.e2e.ts writes them). */
const STAFF_HEADINGS = ['Staff number', 'Title', 'Surname', 'First name', 'Other names', 'Email', 'Phone', 'Unit', 'Category', 'Cadre', 'Rank', 'Grade', 'Employment type', 'Status', 'Office', 'Appointed from'];

/** Uploads a file on an importer's start page and waits for the import's own page. */
async function upload(page: Page, name: string, body: Buffer) {
  await page.locator('#import-file').setInputFiles({ name, mimeType: 'text/csv', buffer: body });
  await expect(page).toHaveURL(/\/workspace\/imports\/[0-9a-f-]{36}(\?.*)?$/, { timeout: 60_000 });
}

// Each step runs even when one before it throws, and the accounts are always disabled last.
test.afterAll(async ({ browser }) => {
  try {
    if (memberships.length > 0) {
      const admin = await signIn(browser, null, await makeUser('demo-uni', { role: 'INSTITUTION_ADMIN', mfa: true }));
      await stepUp(admin);
      for (const m of memberships.splice(0)) await api(admin.page, 'POST', `/api/v1/governance-bodies/${m.bodyId}/members/${m.memberId}/end`, { reason: 'End of the E2E run' });
    }
  } finally {
    try {
      await left.restore(browser);
    } finally {
      try {
        for (const tag of tags) {
          await archiveUnitsNamed('demo-uni', `E2E Journey Department ${tag}`);
          await archiveUnitsNamed('demo-uni', `E2E Journey Faculty ${tag}`);
        }
      } finally {
        await cleanup();
      }
    }
  }
});

test('[CUR14][J2] the structure and staff imported, a curriculum imported, prepared, returned, approved through Senate, published and read, and the next session rolled into: one journey across S3 to S6', async ({ browser, viewport }, info) => {
  test.slow();
  test.setTimeout(900_000); // five imports through the scanner and worker, nine people, many step-ups, the rollover's worker
  const tag = letters(4);
  tags.push(tag);
  const facultyCode = `FJ${tag}${letters(4)}`; // its own prefix and 8 letters: no other run's code
  const deptCode = `J${tag}`;
  let faculty: string;
  let dept: string;
  const programmeName = `E2E Journey Studies ${tag}`;
  const code = (n: number) => `${tag} ${String(n)}`;
  const title = (n: number) => `Journey Course ${String(n)} ${tag}`;
  const today = lagosToday();

  const admin = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'INSTITUTION_ADMIN', mfa: true }));
  left.academicsOn = true;
  await academics(admin, true);
  try {
    // ─── Setup through the API: Senate's stage on; an HOD and a Dean appointed; Senate's secretary.
    const reg = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true }));
    const found = (await api<Chain>(reg.page, 'GET', '/api/v1/curriculum/chain')).stages;
    left.chain = found;
    await putChain(reg, found.map((x) => (x.holder.kind === 'BODY' ? { ...x, enabled: true } : x)));

    // ─── S3 (J2): the Registrar imports the faculty and its department, then their staff.
    await reg.page.goto(`${DEMO}/workspace/imports/new?importer=org.units`);
    await upload(reg.page, `units-${tag}.csv`, csv([['Name', 'Code', 'Sits under', 'Type', 'Description'], [`E2E Journey Faculty ${tag}`, facultyCode, '', 'Faculty', ''], [`E2E Journey Department ${tag}`, deptCode, facultyCode, 'Department', '']]));
    await expect(reg.page.getByRole('heading', { name: '2 units to add' })).toBeVisible({ timeout: 60_000 });
    expect(await seriousA11y(reg.page)).toEqual([]);
    await reg.page.getByRole('button', { name: 'Add 2 units' }).click();
    await thenStepUpIfAsked(reg, reg.page.getByRole('heading', { name: '2 units added' }));
    const unitId = async (c: string) => (await api<{ data: { id: string; code: string | null }[] }>(reg.page, 'GET', `/api/v1/org/units?q=${encodeURIComponent(c)}`)).data.find((u) => u.code === c)?.id ?? '';
    faculty = await unitId(facultyCode);
    dept = await unitId(deptCode);
    expect([faculty, dept].every((x) => x !== '')).toBe(true);
    const row = (n: number, unitCode: string) => [`E2J${tag}${String(n)}`, 'Dr', `Journey${tag}`, `Staff${String(n)}`, '', `e2j-${tag.toLowerCase()}-${String(n)}@e2e.test`, `+23480${String(randomInt(10_000_000, 99_999_999))}`, unitCode, '', '', '', '', '', 'Active', '', ''];
    await reg.page.goto(`${DEMO}/workspace/imports/new?importer=staff.profiles`);
    await upload(reg.page, `staff-${tag}.csv`, csv([STAFF_HEADINGS, row(1, deptCode), row(2, facultyCode), row(3, deptCode)]));
    await expect(reg.page.getByRole('heading', { name: '3 staff to add' })).toBeVisible({ timeout: 60_000 });
    expect(await seriousA11y(reg.page)).toEqual([]);
    await reg.page.getByRole('button', { name: 'Add 3 staff' }).click();
    await thenStepUpIfAsked(reg, reg.page.getByRole('heading', { name: '3 staff added' }));

    await stepUp(admin);
    const offices = await api<{ data: { id: string; key: string }[] }>(admin.page, 'GET', '/api/v1/offices');
    const office = (k: string) => offices.data.find((o) => o.key === k)?.id ?? '';
    // The imported staff, by their numbers.
    const staff = async (_unitId: string, n: number) => {
      const staffNumber = `E2J${tag}${String(n)}`;
      const found = (await api<{ data: { id: string; staffNumber: string }[] }>(admin.page, 'GET', `/api/v1/staff?q=${encodeURIComponent(staffNumber)}`)).data.find((x) => x.staffNumber === staffNumber);
      if (!found) throw new Error(`the imported ${staffNumber} is not listed`);
      return { id: found.id, staffNumber };
    };
    const appointed = async (unitId: string, officeKey: string, n: number): Promise<TestUser> => {
      const s = await staff(unitId, n);
      await api(admin.page, 'POST', '/api/v1/appointments', { officeId: office(officeKey), staffId: s.id, unitId, startsOn: today, reason: 'Appointed' });
      return activateStaff('demo-uni', s.staffNumber);
    };
    const hodUser = await appointed(dept, 'department_head', 1);
    const deanUser = await appointed(faculty, 'dean', 2);
    const bodies = await api<{ data: { id: string; name: string; function: string | null; status: string }[] }>(admin.page, 'GET', '/api/v1/governance-bodies');
    const senate = bodies.data.find((b) => b.function === 'academic_governing_body' && b.status === 'ACTIVE');
    if (!senate) throw new Error('demo-uni has no active academic governing body');
    const sec = await staff(dept, 3);
    const member = await api<{ id: string }>(admin.page, 'POST', `/api/v1/governance-bodies/${senate.id}/members`, { staffId: sec.id, position: 'SECRETARY', startsOn: today });
    memberships.push({ bodyId: senate.id, memberId: member.id });
    const secUser = await activateStaff('demo-uni', sec.staffNumber);
    // Senate's secretary is usually the Registrar: recording a body's decision needs the deciding permission too (Q17).
    await grantInstitutionRole('demo-uni', secUser.id, 'REGISTRAR');

    // ─── S4: the Registrar imports the programme, then its courses.
    await reg.page.goto(`${DEMO}/workspace/imports/new?importer=catalogue.programmes`);
    await upload(reg.page, `programmes-${tag}.csv`, csv([PROGRAMME_HEADINGS, [programmeName, 'B.Sc.', `P${tag}`, deptCode, 'Full-time', '4 years', '', '', 'UTME, Direct Entry', '', '', '', 'Active', '']]));
    await expect(reg.page.getByRole('heading', { name: '1 programme to add' })).toBeVisible({ timeout: 60_000 });
    await reg.page.getByRole('button', { name: 'Add 1 programme' }).click();
    await thenStepUpIfAsked(reg, reg.page.getByRole('heading', { name: '1 programme added' }));

    const sem = (n: number) => (n % 2 === 1 ? 'First' : 'Second');
    const courseRows = [101, 102, 103, 104, 201, 202, 203].map((n) => [code(n), title(n), n === 102 ? '2' : '3', deptCode, `${String(Math.floor(n / 100) * 100)} Level`, sem(n), '', 'Active', '']);
    await reg.page.goto(`${DEMO}/workspace/imports/new?importer=catalogue.courses`);
    await upload(reg.page, `courses-${tag}.csv`, csv([COURSE_HEADINGS, ...courseRows]));
    await expect(reg.page.getByRole('heading', { name: '7 courses to add' })).toBeVisible({ timeout: 60_000 });
    await reg.page.getByRole('button', { name: 'Add 7 courses' }).click();
    await thenStepUpIfAsked(reg, reg.page.getByRole('heading', { name: '7 courses added' }));
    const programme = (await api<{ data: { id: string; name: string }[] }>(reg.page, 'GET', `/api/v1/programmes?q=${encodeURIComponent(programmeName)}`)).data.find((p) => p.name === programmeName);
    if (!programme) throw new Error('the imported programme is not listed');

    // ─── S5: the programme's coordinator imports its curriculum from the programme's page.
    const pc = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'PROGRAMME_COORDINATOR', mfa: true, programmeId: programme.id }));
    await pc.page.goto(`${DEMO}/workspace/programmes/${programme.id}`);
    await pc.page.getByRole('link', { name: 'Import from a spreadsheet' }).click();
    await expect(pc.page).toHaveURL(`${DEMO}/workspace/imports/new?importer=curriculum.versions&programme=${programme.id}`);
    await expect(pc.page.getByRole('heading', { name: 'Import a curriculum', level: 1 })).toBeVisible();
    expect(await seriousA11y(pc.page)).toEqual([]);
    await upload(
      pc.page,
      `curriculum-${tag}.csv`,
      csv([
        CURRICULUM_HEADINGS,
        ['100 Level', 'First', code(101), title(101), '3', 'C', '-'],
        ['100 Level', 'First', code(102), title(102), '2', 'C', ''],
        ['100 Level', 'Second', code(103), title(103), '3', 'E', code(101)],
        ['100 Level', 'Second', code(104), title(104), '3', 'E', ''],
        ['200 Level', 'First', code(201), title(201), '3', 'C', `${code(101)} & ${code(103)}`],
      ]),
    );
    // The bridge: the programme comes from its page, the columns from the headings.
    await expect(pc.page.getByLabel('Programme')).toHaveValue(programme.id, { timeout: 30_000 });
    await expect(pc.page.getByLabel('Course code')).not.toHaveValue('');
    expect(await seriousA11y(pc.page)).toEqual([]);
    await pc.page.screenshot({ path: info.outputPath('1-curriculum-bridge.png'), fullPage: true });
    await pc.page.getByRole('button', { name: 'Check these rows' }).click();
    // The check holds the draft until the electives are bounded.
    const electives = pc.page.getByRole('group', { name: '100 Level, Second semester electives' });
    await expect(electives).toBeVisible({ timeout: 60_000 });
    await expect(pc.page.getByText('First give the electives’ bounds.')).toBeVisible();
    await expect(pc.page.getByRole('button', { name: 'Make the draft' })).toBeDisabled();
    expect(await seriousA11y(pc.page)).toEqual([]);
    await pc.page.screenshot({ path: info.outputPath('2-curriculum-check.png'), fullPage: true });
    // The fields fill their column (a global `.check input` rule once squeezed every input of this step to 22px).
    expect((await electives.getByLabel('Fewest courses').boundingBox())?.width ?? 0).toBeGreaterThan(100);
    await electives.getByLabel('Fewest courses').fill('1');
    await electives.getByLabel('Most courses').fill('1');
    await pc.page.getByRole('button', { name: 'Save the bounds' }).click();
    await expect(pc.page.getByText('First give the electives’ bounds.')).toBeHidden({ timeout: 30_000 });
    await pc.page.getByRole('button', { name: 'Make the draft' }).click();
    await thenStepUpIfAsked(pc, pc.page.getByRole('heading', { name: 'A draft curriculum added' }));
    expect(await seriousA11y(pc.page)).toEqual([]);
    await pc.page.getByRole('link', { name: 'See it on the programme’s page' }).click();
    await expect(pc.page).toHaveURL(`${DEMO}/workspace/programmes/${programme.id}`);
    await pc.page.locator('a[href^="/workspace/curricula/"]').first().click();
    await expect(pc.page).toHaveURL(/\/workspace\/curricula\/[0-9a-f-]{36}$/);
    const versionUrl = pc.page.url();

    // The coordinator prepares it (a course added to the 200 Level's second semester) and submits it.
    const addCourse = async (s: Signed, n: number) => {
      await s.page.getByRole('button', { name: 'Edit 200 Level, Second semester' }).click();
      const editor = s.page.getByRole('region', { name: 'Editing Second semester' });
      await editor.getByLabel('Add a course').fill(code(n));
      await editor.getByRole('button', { name: `Add ${code(n)}` }).click();
      await editor.getByRole('button', { name: 'Save second semester' }).click();
      await expect(editor).toBeHidden();
      await expect(s.page.getByRole('region', { name: '200 Level, Second semester' })).toContainText(code(n));
    };
    await addCourse(pc, 202);
    const pcReview = pc.page.getByRole('region', { name: 'Review', exact: true });
    await pcReview.getByRole('button', { name: 'Submit for review' }).click();
    await pcReview.getByRole('button', { name: 'Submit for review' }).click();
    await expect(pcReview.getByText('In review.', { exact: false }).first()).toBeVisible();

    // A stage's own row in the trail: it reads "Waiting for a decision" until that stage decides.
    const decided = (s: Signed, stage: string, outcome: string) =>
      s.page.getByRole('region', { name: 'Review', exact: true }).getByRole('listitem').filter({ hasText: stage }).getByText(outcome, { exact: true });
    const fromDesk = async (s: Signed, card: RegExp) => {
      await s.page.goto(`${DEMO}/workspace/programmes`);
      const desk = s.page.getByRole('article', { name: card });
      await expect(desk.getByRole('link', { name: new RegExp(programmeName) })).toBeVisible();
      expect(await seriousA11y(s.page)).toEqual([]);
      await desk.getByRole('link', { name: new RegExp(programmeName) }).click();
      await expect(s.page).toHaveURL(versionUrl);
    };

    // ─── The HOD finds it on the desk and approves; the Dean returns it.
    const hod = await signIn(browser, viewport, hodUser);
    await fromDesk(hod, /Curricula to decide/);
    const hodReview = hod.page.getByRole('region', { name: 'Review', exact: true });
    await hodReview.getByRole('button', { name: 'Approve', exact: true }).click();
    await hodReview.getByRole('button', { name: 'Approve it' }).click();
    await thenStepUpIfAsked(hod, decided(hod, 'Head of Department', 'Approved'));

    const dean = await signIn(browser, viewport, deanUser);
    await fromDesk(dean, /Curricula to decide/);
    const deanReview = dean.page.getByRole('region', { name: 'Review', exact: true });
    await deanReview.getByRole('button', { name: 'Return for correction' }).click();
    await deanReview.getByLabel('What to correct').fill(`Add ${code(203)} to the second semester of 200 Level.`);
    await deanReview.getByRole('button', { name: 'Return it' }).click();
    await thenStepUpIfAsked(dean, deanReview.getByText('Returned for correction.', { exact: false }).first());

    // ─── The coordinator reads why, corrects it and resubmits it: the chain starts again.
    await pc.page.reload();
    await expect(pcReview.getByText(`Add ${code(203)} to the second semester of 200 Level.`)).toBeVisible();
    await addCourse(pc, 203);
    await pcReview.getByRole('button', { name: 'Submit for review' }).click();
    await pcReview.getByRole('button', { name: 'Submit for review' }).click();
    await expect(pcReview.getByText(/Submission 2/).first()).toBeVisible();

    // ─── The HOD and the Dean approve it now; it waits at Senate.
    await fromDesk(hod, /Curricula to decide/);
    await hodReview.getByRole('button', { name: 'Approve', exact: true }).click();
    await hodReview.getByRole('button', { name: 'Approve it' }).click();
    await thenStepUpIfAsked(hod, decided(hod, 'Head of Department', 'Approved'));
    await fromDesk(dean, /Curricula to decide/);
    await deanReview.getByRole('button', { name: 'Approve', exact: true }).click();
    await deanReview.getByRole('button', { name: 'Approve it' }).click();
    await thenStepUpIfAsked(dean, decided(dean, 'Dean', 'Approved'));
    await expect(decided(dean, senate.name, 'Waiting for a decision')).toBeVisible();

    // ─── Senate's secretary records Senate's approval, with the day it met and its reference.
    const secretary = await signIn(browser, viewport, secUser);
    await fromDesk(secretary, /Curricula to decide/);
    const secReview = secretary.page.getByRole('region', { name: 'Review', exact: true });
    await secReview.getByRole('button', { name: `Record ${senate.name}’s approval` }).click();
    await expect(secReview.getByLabel(`The day ${senate.name} met`)).toHaveValue(today);
    await secReview.getByLabel('Its reference (optional)').fill(`SEN/${tag}/4`);
    expect(await seriousA11y(secretary.page)).toEqual([]);
    await secReview.getByRole('button', { name: 'Record the approval' }).click();
    await thenStepUpIfAsked(secretary, secReview.getByText('Approved through every stage.', { exact: false }).first());
    await expect(secReview.getByText(`SEN/${tag}/4`, { exact: false })).toBeVisible();

    // ─── The Registrar finds it on the desk and publishes it.
    await fromDesk(reg, /Curricula to publish/);
    const regReview = reg.page.getByRole('region', { name: 'Review', exact: true });
    await regReview.getByRole('button', { name: 'Publish it' }).click();
    await regReview.getByRole('button', { name: 'Publish it' }).click();
    await thenStepUpIfAsked(reg, reg.page.getByText('Published', { exact: true }).first());
    expect(await seriousA11y(reg.page)).toEqual([]);
    await reg.page.screenshot({ path: info.outputPath('3-published.png'), fullPage: true });

    // ─── A lecturer reads it: every course, the outcome, and nothing to change.
    const lect = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'LECTURER', mfa: true, unitId: dept }));
    await lect.page.goto(versionUrl);
    for (const n of [101, 102, 103, 104, 201, 202, 203]) await expect(lect.page.getByText(code(n), { exact: true }).first()).toBeVisible();
    await expect(lect.page.getByRole('region', { name: 'Review', exact: true }).getByText('Approved through every stage.', { exact: false }).first()).toBeVisible();
    await expect(lect.page.getByRole('region', { name: 'Review', exact: true }).getByRole('button')).toHaveCount(0);
    await expect(lect.page.getByRole('button', { name: /^Edit / })).toHaveCount(0);
    await expect(lect.page.getByRole('button', { name: 'Make a new version from it' })).toHaveCount(0);
    expect(await seriousA11y(lect.page)).toEqual([]);

    // ─── S6 (J2): the next session, made by the rollover: prepared a year on, checked, reviewed, activated.
    await cancelOpenRollovers(reg);
    const { source, target } = await sourceSession(reg);
    await rollOver(reg, source, target);
    const now = await api<{ session: { id: string; name: string } | null; semester: { name: string } | null }>(reg.page, 'GET', '/api/v1/calendar');
    expect([now.session?.name, now.semester?.name]).toEqual([target, 'First Semester']);
    const made = await api<{ windows: unknown[] }>(reg.page, 'GET', `/api/v1/calendar/sessions/${now.session?.id ?? ''}`);
    expect(made.windows).toHaveLength(2);

    await putChain(reg, found);
    left.chain = undefined;
  } finally {
    await academics(admin, false); // the seeded state
    left.academicsOn = false;
  }
});
