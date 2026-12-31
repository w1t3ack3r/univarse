/**
 * Spec 0050 PR C, acceptance 14: the Institution Administrator follows the setup checklist to their branding, sets the
 * colour and logo, and publishes a letterhead, through edge → web → API → DB. Desktop and mobile. A published version is
 * never deleted, so a run finds those of earlier runs; the colour and logo are put back at the end. (The test payment
 * gateway, and the Registrar who only reads, are in integrations.e2e.ts.)
 */
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { confirmItsMe, overflows, seriousA11y, signedIn } from './admin-helpers';
import { cleanup, clearMessagingIdentity, hostUrl } from './fixtures';
import { solidPng } from './png';

const DEMO = hostUrl('demo-uni');

// With no confirmed reply address, demo-uni's checklist always has something left, so Home always shows its card.
test.beforeAll(() => clearMessagingIdentity('demo-uni'));
test.afterAll(cleanup);

const rowOf = (page: Page, title: string) => page.getByRole('listitem', { name: title, exact: true });
const rendered = (page: Page, selector: string) => page.locator(selector).first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);

test('[0050 Q17, Q18, Q22] from the checklist to a colour, a logo and a published letterhead', async ({ browser, viewport }, info) => {
  test.setTimeout(120_000); // one long journey
  const { page, u } = await signedIn(browser, 'INSTITUTION_ADMIN', viewport);

  // Home says what's left; the checklist says where.
  await expect(page.getByText(/^Setting up: \d+ of \d+ done$/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('home.png'), fullPage: true });
  await page.getByRole('link', { name: 'See the checklist' }).click();
  await expect(page).toHaveTitle('Setup checklist · UniVarse');
  const item = (title: string) => page.getByRole('link').filter({ has: page.getByText(title, { exact: true }) });
  await expect(item('Where replies go').getByText('To do')).toBeVisible();
  await expect(item('Structure').getByText('Done', { exact: true })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  expect(await overflows(page)).toBe(false);
  await page.screenshot({ path: info.outputPath('checklist.png'), fullPage: true });
  await item('Your colour').click();
  await expect(page).toHaveTitle('Branding · UniVarse');

  const colour = rowOf(page, 'Colour');
  const logo = rowOf(page, 'Logo');
  const sheet = rowOf(page, 'Preview');
  let confirmed = false;
  /** The first sensitive change asks who they are; the next ones, within five minutes, don't. */
  const itsMe = async () => {
    if (!confirmed) await confirmItsMe(page, u);
    confirmed = true;
  };
  const openColour = async () => {
    await colour.getByRole('button', { name: /: Colour$/ }).click();
    await expect(colour.getByLabel('Colour code')).toBeFocused();
  };
  const plainColour = async () => {
    await openColour();
    await colour.getByRole('button', { name: 'Use UniVarse’s colours' }).click();
    await itsMe();
    await expect(colour.getByText('You haven’t chosen a colour yet.')).toBeVisible();
  };
  const noLogo = async () => {
    await logo.getByRole('button', { name: 'Change: Logo' }).click();
    await logo.getByRole('button', { name: 'Remove the logo' }).click();
    await itsMe();
    await expect(logo.getByText('The logo is removed.')).toBeVisible();
  };
  // A run that stopped halfway leaves them set.
  if (await colour.getByRole('button', { name: 'Change: Colour' }).isVisible()) await plainColour();
  if (await logo.getByRole('button', { name: 'Change: Logo' }).isVisible()) await noLogo();
  expect(await seriousA11y(page)).toEqual([]);
  expect(await overflows(page)).toBe(false);
  await page.screenshot({ path: info.outputPath('branding-none.png'), fullPage: true });

  // A colour text can't be read on is refused in words, before anything is sent.
  await openColour();
  const code = colour.getByLabel('Colour code');
  await code.fill('#808080');
  await colour.getByRole('button', { name: 'Save the colour' }).click();
  await expect(code).toHaveAttribute('aria-invalid', 'true');
  await expect(code).toBeFocused();
  await code.fill('0b3d91');
  await expect(colour.getByText('Text on it will be white, and easy to read.')).toBeVisible();
  await expect(colour.locator('.sample__band')).toHaveCSS('background-color', 'rgb(11, 61, 145)');
  // Another row's form doesn't close this one.
  await logo.getByRole('button', { name: 'Add your logo: Logo' }).click();
  await expect(colour.getByText('Save or cancel these changes first.')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('colour-form.png'), fullPage: true });
  await colour.getByRole('button', { name: 'Save the colour' }).click();
  await itsMe();
  await expect(colour.getByText('Saved. Everyone sees your colour from their next page.')).toBeVisible();
  await expect(colour.getByRole('button', { name: 'Change: Colour' })).toBeFocused();
  await expect(page.locator('.ws')).toHaveAttribute('data-brand', 'dark'); // the menu, without a reload

  // The logo: a file that isn't an image is refused, and a picked one is described until it's saved.
  await logo.getByRole('button', { name: 'Add your logo: Logo' }).click();
  const file = logo.locator('input[type=file]');
  await file.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
  await expect(logo.getByRole('alert')).toContainText('isn’t a PNG or WebP image');
  await expect(logo.getByRole('button', { name: 'Save the logo' })).toBeDisabled();
  await expect(file).toHaveValue(''); // so the same file, saved again smaller, can be picked again
  await file.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.alloc(300_000) });
  await expect(logo.getByRole('alert')).toContainText('over 256 KB');
  await file.setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: solidPng(120, 90, [11, 61, 145]) });
  await expect(logo.getByText('PNG, 120 × 90. Save it to see it here.')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await logo.getByRole('button', { name: 'Save the logo' }).click();
  await expect(logo.getByText('Saved. Everyone sees your logo from their next page.')).toBeVisible();
  await expect.poll(() => rendered(page, '.logo-shown')).toBe(true);
  await expect.poll(() => rendered(page, '.lh__logo')).toBe(true); // and on the letterhead's preview

  // The letterhead: drawn as it's typed, saved as a draft, published only once it's confirmed.
  const motto = `Knowledge for service ${randomBytes(3).toString('hex')}`;
  await sheet.getByRole('button', { name: 'Edit the wording: Preview' }).click();
  await expect(sheet.getByLabel('Motto (optional)')).toBeFocused();
  await sheet.getByLabel('Motto (optional)').fill(motto);
  await sheet.getByLabel('Address', { exact: true }).fill('P.M.B. 1234\nUniversity Road\nIbadan, Oyo State');
  await sheet.getByLabel('Phone numbers (optional)').fill('0803 123 4567');
  await sheet.getByLabel('Email address (optional)').fill('registry');
  await sheet.getByLabel('Website (optional)').fill('https://www.demo-uni.test/');
  await expect(sheet.locator('.lh__motto')).toHaveText(motto);
  await sheet.getByRole('button', { name: 'Save the draft' }).click();
  const email = sheet.getByLabel('Email address (optional)');
  await expect(email).toHaveAttribute('aria-invalid', 'true');
  await expect(email).toBeFocused();
  expect(await seriousA11y(page)).toEqual([]);
  expect(await overflows(page)).toBe(false);
  await page.screenshot({ path: info.outputPath('letterhead-form.png'), fullPage: true });
  await email.fill('registry@demo-uni.test');
  await sheet.getByRole('button', { name: 'Save the draft' }).click();
  await expect(sheet.getByText('Saved as a draft. Publish it when it looks right.')).toBeVisible();
  await expect(sheet.locator('.lh__contact')).toContainText('www.demo-uni.test');
  await expect(sheet.locator('.lh__contact')).not.toContainText('https');

  const publish = sheet.getByRole('button', { name: /^Publish version \d+$/ });
  const number = Number(((await publish.textContent()) ?? '').replace(/\D/g, ''));
  await publish.click();
  await expect(sheet.getByText(`Publish this as version ${String(number)}?`, { exact: false })).toBeVisible();
  await sheet.getByRole('button', { name: 'Yes, publish' }).click();
  await expect(sheet.getByText(`Version ${String(number)} is published. New documents will carry it.`)).toBeVisible();
  await expect(sheet.getByText(`Version ${String(number)}, in use`)).toBeVisible();
  await expect(publish).toHaveCount(0);
  const published = page.getByRole('region', { name: `Letterhead version ${String(number)}`, exact: true });
  await page.getByText(`Version ${String(number)}`, { exact: true }).click();
  await expect(published.locator('.lh__motto')).toHaveText(motto);
  await expect.poll(() => published.locator('.lh__logo').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(await seriousA11y(page)).toEqual([]);
  expect(await overflows(page)).toBe(false);
  await page.screenshot({ path: info.outputPath('letterhead-published.png'), fullPage: true });

  // The checklist ticks them itself.
  await page.goto(`${DEMO}/workspace/settings/setup`);
  for (const title of ['Your colour', 'Your logo', 'Letterhead']) await expect(item(title).getByText('Done', { exact: true })).toBeVisible();

  // A new colour doesn't touch what's published: the page says it's out of date.
  await page.goto(`${DEMO}/workspace/settings/branding`);
  await plainColour();
  await expect(sheet.getByText(`Your colour has changed since version ${String(number)}.`, { exact: false })).toBeVisible();
  await page.getByText(`Version ${String(number)}`, { exact: true }).click();
  await expect(published.locator('.lh')).toHaveAttribute('style', /#0B3D91/i);
  await noLogo();
  await expect(sheet.getByText(`Your colour and logo have changed since version ${String(number)}.`, { exact: false })).toBeVisible();
});
