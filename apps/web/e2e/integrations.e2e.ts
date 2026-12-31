/**
 * Spec 0050 PR B: Payment connections, and Email and SMS, through edge → web → API → DB (and the worker, for the code's
 * email). Runs on desktop and mobile. The keys are made up here and work nowhere.
 */
import { randomBytes } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { animationsSettled, cleanup, clearMessagingIdentity, clearReplayGuardFor, currentTotp, emailedCode, hostUrl, makeUser, navTo, PASSWORD, randomClientIp } from './fixtures';

const DEMO = hostUrl('demo-uni');

test.beforeAll(() => clearMessagingIdentity('demo-uni'));
test.afterAll(async () => {
  await clearMessagingIdentity('demo-uni');
  await cleanup();
});

async function seriousA11y(page: Page) {
  await animationsSettled(page);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`);
}
/** Nothing is wider than the screen. */
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);

type User = Awaited<ReturnType<typeof makeUser>>;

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

async function confirmItsMe(page: Page, u: User) {
  const dialog = page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog).toBeVisible();
  await clearReplayGuardFor('demo-uni', u.username); // sign-in used this 30 s window
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByLabel('Code from your authenticator app').fill(currentTotp(u));
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
}

test('[0050 Q9–Q14] an administrator connects Paystack, changes it and removes it; a key is never shown again; the Registrar only reads', async ({ browser, viewport }, info) => {
  test.slow(); // two sessions
  const secret = `sk_test_${randomBytes(16).toString('hex')}`;
  const { page, u } = await signedIn(browser, 'INSTITUTION_ADMIN', viewport);
  // Whatever an API answer holds, a saved key isn't in it.
  const answers: Promise<string>[] = [];
  page.on('response', (r) => {
    if (r.url().includes('/api/v1/integrations')) answers.push(r.text().catch(() => ''));
  });

  await navTo(page, 'Settings');
  await page.getByRole('link', { name: 'Payment connections' }).click();
  await expect(page).toHaveTitle('Payment connections · UniVarse');
  const paystack = page.getByRole('listitem', { name: 'Paystack' });
  const remita = page.getByRole('listitem', { name: 'Remita' });
  await expect(page.getByRole('list').filter({ has: paystack }).getByRole('heading')).toHaveText(['Paystack', 'Remita', 'Flutterwave', 'Credo']);
  // A run that stopped halfway leaves it connected.
  if (await paystack.getByText('Connected for testing').isVisible()) {
    await paystack.getByRole('button', { name: 'Change Paystack' }).click();
    await paystack.getByRole('button', { name: 'Remove Paystack' }).click();
    await paystack.getByRole('button', { name: 'Yes, remove' }).click();
    await confirmItsMe(page, u);
  }
  await expect(paystack.getByText('Not connected')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  expect(await overflows(page)).toBe(false);
  await page.screenshot({ path: info.outputPath('payments-none.png'), fullPage: true });

  // The form says what's wrong before anything is sent; a live key is refused in words.
  await paystack.getByRole('button', { name: 'Connect Paystack' }).click();
  const publicKey = paystack.getByLabel('Test public key');
  const secretKey = paystack.getByLabel('Test secret key', { exact: true });
  await expect(publicKey).toBeFocused();
  await expect(secretKey).toHaveAttribute('type', 'password');
  await publicKey.fill('pk_test_e2eabcdef12');
  await secretKey.fill(secret.replace('test', 'live'));
  await paystack.getByRole('button', { name: 'Connect Paystack' }).click();
  await expect(paystack.getByText(/live key/i)).toBeVisible();
  await expect(secretKey).toHaveAttribute('aria-invalid', 'true');
  await expect(secretKey).toBeFocused();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('payments-form.png'), fullPage: true });

  // Another provider's form doesn't close this one.
  await remita.getByRole('button', { name: 'Connect Remita' }).click();
  await expect(paystack.getByText('Save or cancel your changes to Paystack first.')).toBeVisible();

  await secretKey.fill(secret);
  await paystack.getByRole('button', { name: 'Connect Paystack' }).click();
  await confirmItsMe(page, u);
  await expect(paystack.getByText('Saved. Payments start with Bursary.')).toBeVisible();
  await expect(paystack.getByText('Connected for testing')).toBeVisible();
  await expect(paystack.getByRole('button', { name: 'Change Paystack' })).toBeFocused();
  await expect(paystack.getByText(new RegExp(`Set on .* by ${u.displayName}`))).toBeVisible();
  await expect(paystack.getByText('Not set')).toBeVisible(); // the optional webhook secret
  expect(await seriousA11y(page)).toEqual([]);
  expect(await overflows(page)).toBe(false);
  await page.screenshot({ path: info.outputPath('payments-connected.png'), fullPage: true });

  // Opened again: the secret's box is empty, and left empty it's kept.
  await page.reload();
  await paystack.getByRole('button', { name: 'Change Paystack' }).click();
  await expect(secretKey).toHaveValue('');
  await expect(paystack.getByText('Already set. Leave this empty to keep it.')).toBeVisible();
  await publicKey.fill('pk_test_e2echanged34');
  await paystack.getByRole('button', { name: 'Save changes' }).click();
  await expect(paystack.getByText('Saved. Payments start with Bursary.')).toBeVisible();
  await expect(paystack.getByText('pk_test_e2echanged34')).toBeVisible();
  expect(await page.content()).not.toContain(secret);
  const seen = await Promise.all(answers);
  expect(seen.length).toBeGreaterThan(1);
  for (const a of seen) expect(a).not.toContain(secret.slice(-6));

  // The Registrar sees the state, and no way to change it.
  const reg = await signedIn(browser, 'REGISTRAR', viewport);
  await reg.page.goto(`${DEMO}/workspace/settings/payments`);
  await expect(reg.page.getByRole('listitem', { name: 'Paystack' }).getByText('Connected for testing')).toBeVisible();
  await expect(reg.page.getByText('Only the Institution Administrator can change these.')).toBeVisible();
  await expect(reg.page.getByRole('button', { name: /^(Change|Connect) / })).toHaveCount(0);

  await paystack.getByRole('button', { name: 'Change Paystack' }).click();
  await paystack.getByRole('button', { name: 'Remove Paystack' }).click();
  await expect(paystack.getByText('Remove Paystack and erase its keys?')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await paystack.getByRole('button', { name: 'Yes, remove' }).click();
  await expect(paystack.getByText('Paystack is removed, and its keys are erased.')).toBeVisible();
  await expect(paystack.getByText('Not connected')).toBeVisible();
  await expect(paystack.getByRole('button', { name: 'Connect Paystack' })).toBeFocused();
});

test('[0050 Q15, Q16] the Registrar sets the name, the reply address by its code, and asks for a sender ID', async ({ browser, viewport }, info) => {
  test.slow(); // an emailed code
  const { page, u } = await signedIn(browser, 'REGISTRAR', viewport);
  await navTo(page, 'Settings');
  await page.getByRole('link', { name: 'Email and SMS' }).click();
  await expect(page).toHaveTitle('Email and SMS · UniVarse');
  const name = page.getByRole('listitem', { name: 'Name on your emails' });
  const reply = page.getByRole('listitem', { name: 'Where replies go' });
  const sender = page.getByRole('listitem', { name: 'Sender ID' });
  await expect(name.locator('.inbox__from')).toHaveText('UniVarse');
  await expect(reply.getByText('A reply to your emails reaches nobody.')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  expect(await overflows(page)).toBe(false);
  await page.screenshot({ path: info.outputPath('messaging-none.png'), fullPage: true });

  // The inbox line shows the choice as it's made.
  await name.getByRole('button', { name: 'Change: Name on your emails' }).click();
  const full = name.getByRole('radio', { name: /Full name$/ });
  await full.check();
  const chosen = ((await name.locator('label', { has: page.getByRole('radio', { name: /Full name$/ }) }).textContent()) ?? '').replace('Full name', '').trim();
  expect(chosen.length).toBeGreaterThan(3);
  await expect(name.locator('.inbox__from')).toHaveText(chosen);
  await name.getByRole('button', { name: 'Save changes' }).click();
  await confirmItsMe(page, u);
  await expect(name.getByText(`Saved. Your next email is from ${chosen}.`)).toBeVisible();
  await expect(name.getByRole('button', { name: 'Change: Name on your emails' })).toBeFocused();

  // The reply address is used only once its code is entered.
  const address = `records-${randomBytes(4).toString('hex')}@demo-uni.test`;
  await reply.getByRole('button', { name: 'Add an address: Where replies go' }).click();
  await reply.getByLabel('New reply address').fill('records at demo-uni');
  await reply.getByRole('button', { name: 'Send the code' }).click();
  await expect(reply.getByLabel('New reply address')).toHaveAttribute('aria-invalid', 'true');
  await reply.getByLabel('New reply address').fill(address);
  const since = new Date();
  await reply.getByRole('button', { name: 'Send the code' }).click();
  await expect(reply.getByText(`We sent a code to ${address}.`)).toBeVisible();
  await expect(reply.getByText('Waiting for its code')).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  expect(await overflows(page)).toBe(false);
  await page.screenshot({ path: info.outputPath('messaging-code.png'), fullPage: true });
  const code = await emailedCode(address, since);
  const box = reply.getByLabel(`Code sent to ${address}`);
  await box.fill(code === '000000' ? '000001' : '000000');
  await reply.getByRole('button', { name: 'Confirm this address' }).click();
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await box.fill(code);
  await reply.getByRole('button', { name: 'Confirm this address' }).click();
  await expect(reply.getByText(`Confirmed. Replies now go to ${address}.`)).toBeVisible();
  await expect(reply.getByRole('button', { name: 'Change: Where replies go' })).toBeFocused();
  await expect(reply.getByText('Waiting for its code')).toHaveCount(0);

  // A general word is refused; the institution's own is requested, not promised.
  await sender.getByRole('button', { name: 'Request one: Sender ID' }).click();
  await sender.getByLabel('Sender ID', { exact: true }).fill('INFO');
  await sender.getByRole('button', { name: 'Request it' }).click();
  await expect(sender.getByLabel('Sender ID', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await sender.getByLabel('Sender ID', { exact: true }).fill('DemoUni');
  await sender.getByRole('button', { name: 'Request it' }).click();
  await expect(sender.getByText('Saved. DemoUni is requested.')).toBeVisible();
  await expect(sender.getByText('Requested', { exact: true })).toBeVisible();
  expect(await seriousA11y(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('messaging-set.png'), fullPage: true });

  // And back: no reply address, no request.
  await reply.getByRole('button', { name: 'Change: Where replies go' }).click();
  await reply.getByRole('button', { name: 'Use no reply address' }).click();
  await expect(reply.getByText('Saved. Your emails have no reply address.')).toBeVisible();
  await sender.getByRole('button', { name: 'Change: Sender ID' }).click();
  await sender.getByRole('button', { name: 'Withdraw the request' }).click();
  await expect(sender.getByText('None requested yet.')).toBeVisible();
});
