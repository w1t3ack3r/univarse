/**
 * Spec 0049: what the calendar journeys share (PR C2's wizard journey and J2): a rollover a run left open cancelled; an
 * active session of the run's own set up through the API (a far-future year after any session a run left, C3); and a
 * rollover from it to the next session through the wizard, as the Registrar does it, with axe on each of its screens.
 */
import { expect } from '@playwright/test';
import { api, DEMO, seriousA11y, stepUp, thenStepUpIfAsked, type Signed } from './curriculum-helpers';

type Run = { id: string; status: string; version: number };

/** One rollover is open at a time: cancel any a run left behind (a dry run too: it holds nothing, but it's tidier). */
export async function cancelOpenRollovers(s: Signed): Promise<void> {
  const runs = await api<{ data: Run[] }>(s.page, 'GET', '/api/v1/calendar/rollover');
  for (const r of runs.data.filter((x) => ['DRY_RUN', 'CONFIRMED', 'AWAITING_ACTIVATION', 'PARTIAL'].includes(x.status))) {
    await api(s.page, 'POST', `/api/v1/calendar/rollover/${r.id}/cancel`, {}, { 'if-match': `"v${String(r.version)}"` });
  }
}

/**
 * The source: a session of the run's own, made active through the API, with two semesters, a course registration window in
 * the first and a fee payment window across the session. Returns its name, the next session's, and its days.
 */
export async function sourceSession(s: Signed): Promise<{ source: string; target: string; y: (offset: number, md: string) => string }> {
  const sessions = await api<{ data: { name: string }[] }>(s.page, 'GET', '/api/v1/calendar/sessions');
  const year = Math.max(3000, ...sessions.data.map((x) => Number(x.name.slice(0, 4)) + 1));
  const source = `${String(year)}/${String(year + 1)}`;
  const target = `${String(year + 1)}/${String(year + 2)}`;
  const y = (offset: number, md: string) => `${String(year + offset)}-${md}`;
  const made = await api<{ id: string }>(s.page, 'POST', '/api/v1/calendar/sessions', { name: source, startDay: y(0, '09-01'), endDay: y(1, '08-31') });
  const first = await api<{ id: string }>(s.page, 'POST', `/api/v1/calendar/sessions/${made.id}/periods`, { typeKey: 'semester', number: 1, name: 'First Semester', startDay: y(0, '09-14'), endDay: y(1, '01-29') });
  await api(s.page, 'POST', `/api/v1/calendar/sessions/${made.id}/periods`, { typeKey: 'semester', number: 2, name: 'Second Semester', startDay: y(1, '02-08'), endDay: y(1, '06-25') });
  await api(s.page, 'POST', `/api/v1/calendar/sessions/${made.id}/windows`, { typeKey: 'course_registration', periodId: first.id, opensOn: y(0, '09-14'), closesOn: y(0, '10-16') });
  await api(s.page, 'POST', `/api/v1/calendar/sessions/${made.id}/windows`, { typeKey: 'fee_payment', periodId: null, opensOn: y(0, '09-01'), closesOn: y(0, '12-31') });
  await api(s.page, 'POST', `/api/v1/calendar/sessions/${made.id}/schedule`, {}, { 'if-match': '"v0"' });
  await stepUp(s);
  await api(s.page, 'POST', `/api/v1/calendar/sessions/${made.id}/activate`, {}, { 'if-match': '"v1"' });
  return { source, target, y };
}

/**
 * Spec 0049 acceptance 14: from the Calendar, a dry run to the next session (it changes nothing), confirmed (step-up), the
 * worker's preparation and check followed until it waits, `review` given the chance to change the new session on its own
 * page, then activated (step-up). Ends with the new session active.
 */
export async function rollOver(s: Signed, source: string, target: string, review?: () => Promise<void>): Promise<void> {
  const { page } = s;
  await page.goto(`${DEMO}/workspace/calendar`);
  await page.getByRole('link', { name: `Roll over to ${target}` }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rollover' })).toBeVisible();
  await expect(page.getByLabel('Roll over to')).toHaveValue(target);
  expect(await seriousA11y(page)).toEqual([]);
  await page.getByRole('button', { name: 'Make a dry run' }).click();
  await expect(page.getByRole('heading', { level: 1, name: `${source} to ${target}` })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: `${target}, as it will be prepared` })).toBeVisible();
  await expect(page.getByText(`A new session, ${target}, is created and scheduled.`, { exact: false })).toBeVisible();
  await expect(page.getByText('2 periods copied from this session, a year on.')).toBeVisible();
  await expect(page.getByText(`${source} is completed, with its running semester.`)).toBeVisible();
  const notYet = await api<{ data: { name: string }[] }>(page, 'GET', '/api/v1/calendar/sessions');
  expect(notYet.data.map((x) => x.name)).not.toContain(target);
  expect(await seriousA11y(page)).toEqual([]);

  await page.getByRole('button', { name: 'Confirm the rollover' }).click();
  await page.getByRole('button', { name: 'Confirm it' }).click();
  await thenStepUpIfAsked(s, page.getByRole('heading', { name: `Review ${target}, then activate it` }));
  await expect(page.getByText(`${target} becomes the active session, with its First Semester running.`)).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  const runUrl = page.url();
  if (review) {
    await page.getByRole('link', { name: `Review ${target}` }).click();
    await expect(page.getByRole('heading', { level: 1, name: target })).toBeVisible();
    await review();
    await page.goto(runUrl);
  }

  await page.getByRole('button', { name: `Activate ${target}` }).click();
  await page.getByRole('button', { name: 'Activate it' }).click();
  await thenStepUpIfAsked(s, page.getByText(`${target} is the active session.`));
  await expect(page.getByRole('list', { name: /Step 5 of 5/ })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
}
