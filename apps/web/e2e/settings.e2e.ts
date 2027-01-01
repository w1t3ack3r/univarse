/**
 * Spec 0007 ST13, spec 0050 Q3–Q7: the Settings page, through edge → web → API → DB.
 * The admin switches Academics on (the key belongs to it), then the Registrar edits, resets and
 * meets a concurrent change. Runs on desktop and mobile.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { animationsSettled, cleanup, clearReplayGuardFor, currentTotp, hostUrl, makeUser, navTo, PASSWORD, randomClientIp, setProductEnabled } from './fixtures';

const DEMO = hostUrl('demo-uni');

test.afterAll(async () => {
  await setProductEnabled('demo-uni', 'academics', false); // seeded state
  await cleanup();
});

async function seriousA11y(page: Page) {
  await animationsSettled(page);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`);
}

type User = Awaited<ReturnType<typeof makeUser>>;

/** A fresh browser context, signed in with password + authenticator code. */
async function signedIn(browser: Browser, role: string, viewport: { width: number; height: number } | null): Promise<{ page: Page; u: User }> {
  const context = await browser.newContext({ ...(viewport ? { viewport } : {}), extraHTTPHeaders: { 'x-forwarded-for': randomClientIp() } });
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

/** Answers the step-up dialog. */
async function confirmItsMe(page: Page, u: User) {
  const dialog = page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog).toBeVisible();
  await clearReplayGuardFor('demo-uni', u.username); // sign-in used this 30 s window
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByLabel('Code from your authenticator app').fill(currentTotp(u));
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
}

test('[ST13] Registrar edits course registration limits; admin sees them read-only; conflicts and reset', async ({ browser, viewport }, info) => {
  test.slow(); // three sessions, two step-ups

  // Admin switches Academics on: the registration settings belong to it.
  const admin = await signedIn(browser, 'INSTITUTION_ADMIN', viewport);
  await navTo(admin.page, 'Settings'); // an IT Admin's phone bar has "More" (spec 0038)
  await expect(admin.page.getByText('Course registration settings appear here once Academics is switched on')).toBeVisible();
  await navTo(admin.page, 'Products'); // under "More" on a phone since spec 0042 added Structure
  await admin.page.getByRole('button', { name: 'Confirm it’s me' }).click();
  await confirmItsMe(admin.page, admin.u);
  const academics = admin.page.getByRole('switch', { name: 'Academics' });
  if ((await academics.getAttribute('aria-checked')) === 'false') await academics.click();
  await expect(academics).toHaveAttribute('aria-checked', 'true');

  // Registrar: reads, edits with plain validation, saves after confirming it's them.
  const reg = await signedIn(browser, 'REGISTRAR', viewport);
  await navTo(reg.page, 'Settings'); // under "More" on a Registrar's phone since spec 0043 added Imports
  await expect(reg.page).toHaveTitle('Settings · UniVarse');
  const change = (page: Page) => page.getByRole('button', { name: 'Change: Units per semester' });
  const units = reg.page.getByRole('listitem', { name: 'Units per semester' });
  await expect(units).toBeVisible();
  // A run that stopped halfway leaves it changed.
  const leftChanged = await units.getByText('Custom', { exact: true }).isVisible();
  if (leftChanged) {
    await change(reg.page).click();
    await reg.page.getByRole('button', { name: 'Reset to default' }).click();
    await reg.page.getByRole('button', { name: 'Yes, reset' }).click();
    await confirmItsMe(reg.page, reg.u);
    await expect(units.getByText('Default', { exact: true })).toBeVisible();
  }
  await expect(reg.page.getByLabel('Minimum units')).toHaveCount(0); // the value first; the form opens on asking
  await change(reg.page).click();
  await expect(reg.page.getByLabel('Minimum units')).toBeFocused();
  const min = reg.page.getByLabel('Minimum units');
  const max = reg.page.getByLabel('Maximum units');
  const save = reg.page.getByRole('button', { name: 'Save changes' });
  await expect(save).toBeDisabled(); // nothing changed yet
  expect(await seriousA11y(reg.page)).toEqual([]);

  await min.fill('30');
  await max.fill('20');
  await save.click();
  await expect(reg.page.getByText('The maximum must be at least the minimum.')).toBeVisible();
  await expect(max).toHaveAttribute('aria-invalid', 'true');
  await max.fill('abc');
  await expect(reg.page.getByText('Enter a whole number.')).toBeVisible();
  expect(await seriousA11y(reg.page)).toEqual([]);

  await min.fill('16');
  await max.fill('26');
  await save.click();
  if (!leftChanged) await confirmItsMe(reg.page, reg.u);
  await expect(reg.page.getByText('Saved: 16 to 26 units per semester.')).toBeVisible();
  await expect(change(reg.page)).toBeFocused(); // the form has closed, and focus is back where it began
  await expect(units.getByText('Custom', { exact: true })).toBeVisible();
  await expect(reg.page.getByText(new RegExp(`Set by ${reg.u.displayName} on `))).toBeVisible();
  await reg.page.screenshot({ path: info.outputPath('settings-registrar.png'), fullPage: true });

  // Admin oversight: same values, who changed them, but no form.
  await admin.page.goto(`${DEMO}/workspace/settings`);
  await expect(admin.page.getByText('16–26')).toBeVisible();
  await expect(admin.page.getByText(new RegExp(`Set by ${reg.u.displayName} on `))).toBeVisible();
  await expect(admin.page.getByLabel('Minimum units')).toHaveCount(0);
  await expect(change(admin.page)).toHaveCount(0);
  await expect(admin.page.getByText('Only the Registrar can change this.')).toBeVisible();
  await admin.page.screenshot({ path: info.outputPath('settings-admin-readonly.png'), fullPage: true });

  // A second Registrar tab saves first; this one gets the latest values, not a silent overwrite.
  await change(reg.page).click();
  const other = await reg.page.context().newPage();
  await other.goto(`${DEMO}/workspace/settings`);
  await change(other).click();
  await other.getByLabel('Maximum units').fill('28');
  await other.getByRole('button', { name: 'Save changes' }).click();
  await expect(other.getByText('Saved: 16 to 28 units per semester.')).toBeVisible();
  await max.fill('27');
  await save.click();
  await expect(reg.page.getByText('Someone else changed this while you were editing. Here are the latest values.')).toBeVisible();
  await expect(max).toHaveValue('28');

  // Reset, confirmed inline.
  await reg.page.getByRole('button', { name: 'Reset to default' }).click();
  await reg.page.getByRole('button', { name: 'Yes, reset' }).click();
  await expect(reg.page.getByText('Back to the default: 15 to 24 units per semester.')).toBeVisible();
  await expect(units.getByText('Default', { exact: true })).toBeVisible();
  expect(await seriousA11y(reg.page)).toEqual([]);
  await reg.page.screenshot({ path: info.outputPath('settings-after-reset.png'), fullPage: true });

  // Restore the seeded state through the UI: that also clears the API's product cache, which a
  // direct DB change would leave stale for up to 30 s (the next project's run would see Academics on).
  await admin.page.goto(`${DEMO}/workspace/products`);
  const academicsAgain = admin.page.getByRole('switch', { name: 'Academics' });
  await academicsAgain.click();
  await expect(academicsAgain).toHaveAttribute('aria-checked', 'false');

  await admin.page.context().close();
  await reg.page.context().close();
});

test('[spec 0050 Q3–Q7] an IT Admin shortens sign-in times and file retention, sees storage, and finds the other settings', async ({ browser, viewport }, info) => {
  test.slow(); // one session, one step-up, four saves
  const { page, u } = await signedIn(browser, 'INSTITUTION_ADMIN', viewport);
  await navTo(page, 'Settings');
  const times = page.getByRole('listitem', { name: 'How long people stay signed in' });
  const files = page.getByRole('listitem', { name: 'Keep imported files for' });
  await expect(times.getByRole('row', { name: 'Staff 30 minutes 10 hours', exact: true })).toBeVisible();
  await expect(files.getByText('30 days')).toBeVisible();
  await expect(page.getByRole('listitem', { name: 'Storage' }).getByText(/of 1 GB\s*used/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Storage/ })).toHaveCount(0); // UniVarse's to set
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('settings-home.png'), fullPage: true });

  // Past UniVarse's own limit: refused in the form, beside the field it's about.
  await times.getByRole('button', { name: 'Change: How long people stay signed in' }).click();
  const staff = times.getByRole('group', { name: 'Staff', exact: true });
  await staff.getByLabel('In total (hours)').fill('11');
  await times.getByRole('button', { name: 'Save changes' }).click();
  await expect(staff.getByText('Can’t be more than 10 hours.')).toBeVisible();
  await expect(staff.getByLabel('In total (hours)')).toBeFocused();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('settings-times-open.png'), fullPage: true });

  // Another setting's form doesn't take unsaved changes with it.
  await files.getByRole('button', { name: 'Change: Keep imported files for' }).click();
  await expect(times.getByText('Save or cancel your changes to “How long people stay signed in” first.')).toBeVisible();
  await expect(files.getByLabel('Days')).toHaveCount(0);

  await staff.getByLabel('In total (hours)').fill('9');
  await times.getByRole('button', { name: 'Save changes' }).click();
  await confirmItsMe(page, u);
  await expect(times.getByText('Saved.', { exact: true })).toBeVisible();
  await expect(times.getByRole('row', { name: 'Staff 30 minutes 9 hours', exact: true })).toBeVisible();

  await files.getByRole('button', { name: 'Change: Keep imported files for' }).click();
  await files.getByLabel('Days').fill('6');
  await files.getByRole('button', { name: 'Save changes' }).click();
  await expect(files.getByText('Must be at least 7 days.')).toBeVisible();
  await files.getByLabel('Days').fill('14');
  await files.getByRole('button', { name: 'Save changes' }).click();
  await expect(files.getByText('Saved: 14 days.')).toBeVisible();

  // Both back to what they were.
  for (const [item, name, done] of [[times, 'How long people stay signed in', 'Back to the default.'], [files, 'Keep imported files for', 'Back to the default: 30 days.']] as const) {
    await item.getByRole('button', { name: `Change: ${name}` }).click();
    await item.getByRole('button', { name: 'Reset to default' }).click();
    await item.getByRole('button', { name: 'Yes, reset' }).click();
    await expect(item.getByText(done, { exact: true })).toBeVisible();
  }

  // A reset still on its way when another setting's form is opened: that form stays, with what's typed in it.
  await files.getByRole('button', { name: 'Change: Keep imported files for' }).click();
  await files.getByLabel('Days').fill('21');
  await files.getByRole('button', { name: 'Save changes' }).click();
  await expect(files.getByText('Saved: 21 days.')).toBeVisible();
  let answer = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/v1/settings/imports.retentionDays', async (route) => {
    await held;
    await route.continue();
  });
  await files.getByRole('button', { name: 'Change: Keep imported files for' }).click();
  await files.getByRole('button', { name: 'Reset to default' }).click();
  await files.getByRole('button', { name: 'Yes, reset' }).click();
  await times.getByRole('button', { name: 'Change: How long people stay signed in' }).click();
  await staff.getByLabel('In total (hours)').fill('9');
  answer();
  await expect(files.getByText('Back to the default: 30 days.')).toBeVisible();
  await expect(staff.getByLabel('In total (hours)')).toHaveValue('9');
  await expect(staff.getByLabel('In total (hours)')).toBeFocused();
  await times.getByRole('button', { name: 'Cancel' }).click();
  await page.unroute('**/api/v1/settings/imports.retentionDays');

  // The rest of what the institution configures, each on its own page.
  const elsewhere = page.getByRole('region', { name: 'On their own pages' });
  await expect(elsewhere.getByRole('link')).toHaveText([/^Setup checklist/, /^Branding/, /^Payment connections/, /^Email and SMS/, /^Products/, /^Unit types/, /^Staff settings/, /^Academic settings/, /^Calendar types/]);
  await expect(elsewhere.getByRole('link', { name: /Staff settings/ })).toContainText('Changed by the Institution Administrator or the Registrar.');
  await elsewhere.getByRole('link', { name: /Calendar types/ }).click();
  await expect(page).toHaveURL(/\/workspace\/academic-settings#calendar-types$/);
  await expect(page.getByRole('heading', { name: 'Calendar periods' })).toBeInViewport();
  await page.context().close();
});
