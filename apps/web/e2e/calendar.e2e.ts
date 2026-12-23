/**
 * Spec 0049 (P2-S6 PR C1), acceptance 13: the academic calendar through edge → web → API → DB. The Registrar sets up a
 * session, its two semesters and a SIWES period, a course registration window and an override for a department of the
 * run's own, reads which times apply to a programme in that department, then schedules the session, makes it active and
 * starts its second semester (each with step-up). A lecturer reads the same ribbon with nothing to change. axe on every
 * screen, and no screen wider than the phone. Runs on desktop and mobile.
 *
 * Each run's session is a year of its own, far from real dates (3000 onwards), after any session a run left behind:
 * sessions never overlap, and a scheduled one is kept. The run's session ends as demo-uni's active one, which no other
 * journey reads (their cohorts are given).
 */
import { expect, test } from '@playwright/test';
import { api, DEMO, letters, seriousA11y, signIn, thenStepUpIfAsked } from './curriculum-helpers';
import { archiveUnitsNamed, cleanup, makeDepartment, makeUser } from './fixtures';

const tags: string[] = [];

test.afterAll(async () => {
  for (const tag of tags) await archiveUnitsNamed('demo-uni', `E2E Calendar Department ${tag}`);
  await cleanup();
});

type Sessions = { data: { name: string }[] };
type Settings = { qualifications: { id: string; key: string }[] };

test('[CAL13] the Registrar sets up a session, a window and an override, reads which times apply, and starts the second semester', async ({ browser, viewport }) => {
  test.slow(); // two step-ups, a dozen screens
  const tag = letters(5);
  tags.push(tag);
  const reg = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true }));
  const { page } = reg;

  // The run's own department and a programme in it (set up through the API, as the screens would).
  const dept = await makeDepartment('demo-uni', `E2E Calendar Department ${tag}`, `C${tag}`);
  const settings = await api<Settings>(page, 'GET', '/api/v1/catalogue/settings');
  const bsc = settings.qualifications.find((q) => q.key === 'bsc')?.id;
  const programme = await api<{ id: string; name: string }>(page, 'POST', '/api/v1/programmes', { name: `E2E Calendar ${tag}`, qualificationId: bsc, studyMode: 'FULL_TIME', ownerId: dept, normalSemesters: 8 });

  // A year no run has used: after the latest session there, 3000 at the earliest.
  const sessions = await api<Sessions>(page, 'GET', '/api/v1/calendar/sessions');
  const year = Math.max(3000, ...sessions.data.map((s) => Number(s.name.slice(0, 4)) + 1));
  const name = `${String(year)}/${String(year + 1)}`;
  const y = (offset: number, md: string) => `${String(year + offset)}-${md}`;

  // The Calendar, and a new session as a draft.
  await page.goto(`${DEMO}/workspace/calendar`);
  await expect(page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.getByRole('button', { name: 'New session' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Starts on').fill(y(0, '09-01'));
  await page.getByLabel('Ends on').fill(y(1, '08-31'));
  await page.getByRole('button', { name: 'Create the draft' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();

  // Its periods: two semesters and a SIWES period beside the second.
  const addPeriod = async (kind: string, periodName: string, from: string, to: string, number?: string) => {
    await page.getByRole('button', { name: 'Add a period' }).click();
    await page.getByLabel('Kind').selectOption({ label: kind });
    if (number) await page.getByLabel('Number').selectOption(number);
    await page.getByLabel('Name').fill(periodName);
    await page.getByLabel('Starts on').fill(from);
    await page.getByLabel('Ends on').fill(to);
    await page.getByRole('button', { name: 'Add it' }).click();
    await expect(page.getByText(`${periodName} was added.`)).toBeVisible();
  };
  await addPeriod('Semester', 'First Semester', y(0, '09-14'), y(1, '01-29'), '1');
  await addPeriod('Semester', 'Second Semester', y(1, '02-08'), y(1, '06-25'), '2');
  await addPeriod('SIWES', 'SIWES', y(1, '06-01'), y(1, '08-31'));
  const periods = page.getByRole('list', { name: 'The session’s periods' });
  await expect(periods.getByText('First Semester')).toBeVisible();
  await expect(periods.getByText('SIWES', { exact: true })).toBeVisible();

  // A course registration window in the first semester: it opens selected, beside the ribbon.
  await page.getByRole('button', { name: 'Add a window' }).click();
  await page.getByLabel('Kind of window').selectOption({ label: 'Course Registration' });
  await page.getByLabel('Period', { exact: true }).selectOption({ label: 'First Semester' });
  await page.getByLabel('Opens on').fill(y(0, '09-14'));
  await page.getByLabel('Closes on').fill(y(0, '10-16'));
  await page.getByRole('button', { name: 'Add the window' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Course Registration' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Course Registration: Upcoming,/ })).toHaveAttribute('aria-current', 'true');
  expect(await seriousA11y(page)).toEqual([]);

  // An override for the run's department: four more days.
  await page.getByRole('button', { name: 'Add an override' }).click();
  await page.getByLabel('Find the unit').fill(`E2E Calendar Department ${tag}`);
  await page.getByRole('button', { name: new RegExp(`E2E Calendar Department ${tag}`) }).click();
  await page.getByLabel('Closes on').fill(y(0, '10-20'));
  await page.getByLabel('Reason').fill('Late allocation of laboratories');
  await page.getByRole('button', { name: 'Set the override' }).click();
  await expect(page.getByText(`The override for E2E Calendar Department ${tag} was set.`)).toBeVisible();
  const overrides = page.getByRole('region', { name: 'Overrides' });
  await expect(overrides.getByText(`E2E Calendar Department ${tag}`)).toBeVisible();
  await expect(overrides.getByText('Why: Late allocation of laboratories')).toBeVisible();

  // Which times apply to the department's programme: the department's override decided.
  await page.getByLabel('For a programme').fill(`E2E Calendar ${tag}`);
  await page.getByRole('button', { name: new RegExp(`E2E Calendar ${tag}`) }).click();
  await expect(page.getByText(`For ${programme.name}:`)).toBeVisible();
  await expect(page.getByText(`Decided by: E2E Calendar Department ${tag}’s override (the unit that owns it).`)).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);

  // Schedule it, make it active (step-up), and start the second semester (step-up).
  await page.getByRole('link', { name: 'Close this window’s details' }).click();
  await page.getByRole('button', { name: 'Schedule it' }).click();
  await page.getByRole('button', { name: 'Schedule it' }).click();
  await expect(page.getByText(`${name} is scheduled.`)).toBeVisible();
  await page.getByRole('button', { name: 'Make it active' }).click();
  await page.getByRole('button', { name: 'Make it active' }).click();
  await thenStepUpIfAsked(reg, page.getByText(`${name} is the active session.`));
  await page.getByRole('button', { name: 'Start this semester' }).click();
  await page.getByRole('button', { name: 'Start it' }).click();
  await thenStepUpIfAsked(reg, page.getByText('Second Semester is running.'));
  await expect(periods.getByText('Running')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);

  // A lecturer reads the same calendar, with nothing to change and no reasons.
  const lecturer = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'LECTURER', mfa: true, unitId: dept }));
  await lecturer.page.goto(`${DEMO}/workspace/calendar`);
  await expect(lecturer.page.getByRole('heading', { level: 1, name: 'Calendar' })).toBeVisible();
  await expect(lecturer.page.getByRole('button', { name: 'New session' })).toHaveCount(0);
  await lecturer.page.getByRole('link', { name: /Course Registration/ }).first().click();
  await expect(lecturer.page.getByRole('heading', { level: 2, name: 'Course Registration' })).toBeVisible();
  await expect(lecturer.page.getByText('Late allocation of laboratories')).toHaveCount(0);
  await expect(lecturer.page.getByRole('button', { name: 'Change its times' })).toHaveCount(0);
  expect(await seriousA11y(lecturer.page)).toEqual([]);
  await lecturer.page.context().close();
  await page.context().close();
});
