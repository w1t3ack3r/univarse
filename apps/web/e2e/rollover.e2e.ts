/**
 * Spec 0049 (P2-S6 PR C2), acceptance 14: the rollover wizard through edge → web → API → worker → DB. The Registrar makes
 * a dry run to the next session (it changes nothing), confirms it (step-up), watches the worker prepare and check it, reviews
 * the new session and adjusts a window on its own page, then activates it (step-up): the old session completes and the new
 * one is active with its first semester. axe on every screen; desktop and mobile.
 *
 * The run sets up its own source session first, through the API (calendar-helpers.ts), and cancels any rollover a run left
 * open (one is open at a time).
 */
import { expect, test } from '@playwright/test';
import { cancelOpenRollovers, rollOver, sourceSession } from './calendar-helpers';
import { api, signIn } from './curriculum-helpers';
import { cleanup, makeUser } from './fixtures';

test.afterAll(async () => {
  await cleanup();
});

test('[CAL14] the rollover wizard: a dry run, confirmed, the new session reviewed and adjusted, then activated', async ({ browser, viewport }) => {
  test.slow(); // two step-ups and the worker's passes
  const reg = await signIn(browser, viewport, await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true }));
  const { page } = reg;
  await cancelOpenRollovers(reg);
  const { source, target, y } = await sourceSession(reg);

  await rollOver(reg, source, target, async () => {
    // Reviewed and adjusted on the new session's own page: course registration closes two days later.
    await expect(page.getByText('Scheduled', { exact: true }).first()).toBeVisible();
    await page.getByRole('link', { name: /^Course Registration: Upcoming,/ }).click();
    await page.getByRole('button', { name: 'Change its times' }).click();
    await page.getByLabel('Closes on').fill(y(1, '10-18'));
    await page.getByRole('button', { name: 'Save the times' }).click();
    await expect(page.getByText('The times were saved.')).toBeVisible();
  });

  const now = await api<{ session: { name: string; id: string } | null; semester: { name: string } | null }>(page, 'GET', '/api/v1/calendar');
  expect([now.session?.name, now.semester?.name]).toEqual([target, 'First Semester']);
  const session = await api<{ windows: { typeKey: string; closesAt: string }[] }>(page, 'GET', `/api/v1/calendar/sessions/${now.session?.id ?? ''}`);
  expect(session.windows.map((w) => w.typeKey).sort()).toEqual(['course_registration', 'fee_payment']);
  expect(session.windows.find((w) => w.typeKey === 'course_registration')?.closesAt).toBe(new Date(`${y(1, '10-18')}T23:59:59+01:00`).toISOString());
  await page.context().close();
});
