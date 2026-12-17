/**
 * Spec 0048: what the curriculum journeys share (PR D2a's review, PR D2b's journey across S4 and S5): signing in with a
 * second factor, step-up when it's asked for, Academics switched through the Products page, the API called as the screens
 * call it, the approval chain read and put back, and axe with a check that no screen is wider than the phone.
 */
import AxeBuilder from '@axe-core/playwright';
import { randomInt, randomUUID } from 'node:crypto';
import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { animationsSettled, clearReplayGuardFor, currentTotp, hostUrl, makeUser, PASSWORD, randomClientIp, type TestUser } from './fixtures';

export const DEMO = hostUrl('demo-uni');

export type Viewport = { width: number; height: number } | null;
export type Signed = { page: Page; u: TestUser };

export async function seriousA11y(page: Page) {
  await animationsSettled(page);
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  // And nothing wider than the screen (a phone then zooms out, and taps land on the wrong thing).
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  return [...r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help}`), ...(wide > 1 ? [`the page is ${String(wide)}px wider than the screen`] : [])];
}

export async function signIn(browser: Browser, viewport: Viewport, u: TestUser): Promise<Signed> {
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

export async function confirmItsMe(s: Signed) {
  const dialog = s.page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog).toBeVisible();
  await clearReplayGuardFor('demo-uni', s.u.username);
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await dialog.getByLabel('Code from your authenticator app').fill(currentTotp(s.u));
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog).toBeHidden();
}

/** A step-up is asked for only when the last one is stale: confirm it if it comes, then wait for the outcome. */
export async function thenStepUpIfAsked(s: Signed, outcome: Locator) {
  const dialog = s.page.getByRole('dialog', { name: 'Confirm it’s you' });
  await expect(dialog.or(outcome).first()).toBeVisible({ timeout: 30_000 });
  if (await dialog.isVisible()) await confirmItsMe(s);
  await expect(outcome).toBeVisible({ timeout: 30_000 });
}

/** Switches Academics through the Products page, so the API's product cache is told at once. */
export async function academics(admin: Signed, on: boolean) {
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
export async function api<T>(page: Page, method: string, path: string, body?: object, headers: Record<string, string> = {}): Promise<T> {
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
export async function stepUp(s: Signed) {
  await clearReplayGuardFor('demo-uni', s.u.username);
  await api(s.page, 'POST', '/api/v1/auth/step-up', { password: PASSWORD, code: currentTotp(s.u) });
}

export type Holder = { kind: 'OFFICE' | 'BODY'; key: string };
export type Chain = { version: number; stages: { holder: Holder; enabled: boolean }[] };
const sameStages = (a: Chain['stages'], b: Chain['stages']) => JSON.stringify(a.map((x) => [x.holder, x.enabled])) === JSON.stringify(b.map((x) => [x.holder, x.enabled]));

/** Puts the chain's stages as given, if they differ (step-up first; a chain write asks for it). */
export async function putChain(s: Signed, stages: Chain['stages']) {
  const now = await api<Chain>(s.page, 'GET', '/api/v1/curriculum/chain');
  if (sameStages(now.stages, stages)) return;
  await stepUp(s);
  await api(s.page, 'PUT', '/api/v1/curriculum/chain', { stages: stages.map(({ holder, enabled }) => ({ holder, enabled })) }, { 'if-match': `"v${String(now.version)}"` });
}

/** Letters only: a run's tag goes into names and codes. */
export const letters = (n: number) => Array.from({ length: n }, () => 'BCDFGHJKLMNPQRSTVWXZ'[randomInt(20)]).join('');

/** Today in Lagos, as the API's days are written. */
export const lagosToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());

/**
 * What a run changed in the institution and hasn't put back yet: the chain as it found it, and Academics switched on.
 * Each test file has its own. `restore` puts them back when the test ended before it could (a timeout closes its pages,
 * so its own `finally` can't).
 */
export class Leftovers {
  chain: Chain['stages'] | undefined;
  academicsOn = false;

  async restore(browser: Browser) {
    if (!this.chain && !this.academicsOn) return;
    const admin = await signIn(browser, null, await makeUser('demo-uni', { role: 'INSTITUTION_ADMIN', mfa: true }));
    await academics(admin, true); // the chain answers 404 while Academics is off
    if (this.chain) {
      const reg = await signIn(browser, null, await makeUser('demo-uni', { role: 'REGISTRAR', mfa: true }));
      await putChain(reg, this.chain);
      this.chain = undefined;
    }
    await academics(admin, false);
    this.academicsOn = false;
  }
}
