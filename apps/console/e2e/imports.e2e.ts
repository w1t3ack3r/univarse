// Spec 0051 Q21 to Q24: the import monitor. SUPPORT opens the inbox, follows a stuck import to the Imports page, and
// reads the same thing there and on the institution's page; the filters, the address and "Show more" work; nothing on
// any of them changes an import. Desktop and phone, with axe. The rows are the worker's copy, written for a scratch
// institution, and go with it.
import { expect, test, type Page } from '@playwright/test';
import { createPlatformClient } from '@univarse/db';
import { randomUUID } from 'node:crypto';
import { expectAccessible } from './a11y';
import { enrol, makeInstitution, makeMember, migratorUrl, PASSWORD, randomClientIp } from './fixtures';

test.beforeEach(async ({ context }) => {
  await context.setExtraHTTPHeaders({ 'x-forwarded-for': randomClientIp() });
});

async function signIn(page: Page): Promise<void> {
  const { email } = await makeMember('SUPPORT');
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/setup$/, { timeout: 20_000 });
  await enrol(page);
}

const MINUTE = 60_000;

test('[spec 0051 Q21–Q24] SUPPORT sees which imports need attention and which only wait for the institution', async ({ page }) => {
  test.setTimeout(120_000);
  const migrator = createPlatformClient(migratorUrl());
  const institution = await makeInstitution();
  const now = Date.now();
  const made = (n: number, importer: string, state: string, more: object = {}) => ({ id: randomUUID(), tenantId: institution.id, importer, state, createdAt: new Date(now - n * MINUTE), changedAt: new Date(now - MINUTE), ...more });
  const done = (n: number) => made(n, 'org.units', 'DONE', { rows: 30, toCreate: 24, createdCount: 24, existing: 5, skipped: 1, errors: 0, endedAt: new Date(now - MINUTE) });
  await migrator.platformTenantImport.createMany({
    data: [
      made(30, 'staff.profiles', 'COMMITTING', { changedAt: new Date(now - 25 * MINUTE), batches: 12, batchesDone: 3, createdCount: 300, existing: 4, skipped: 0, errors: 2, toCreate: 1200 }),
      made(40, 'catalogue.courses', 'PREVIEW_READY', { changedAt: new Date(now - 39 * MINUTE), rows: 645, toCreate: 640, existing: 5, skipped: 0, errors: 0 }),
      made(50, 'catalogue.programmes', 'FAILED', { failure: 'import.file.encrypted', endedAt: new Date(now - MINUTE) }),
      ...Array.from({ length: 56 }, (_, n) => done(60 + n)),
    ],
  });
  try {
    await signIn(page);

    // The inbox: what stopped and what failed, never the one waiting for a person.
    await page.goto('/inbox');
    const stuck = page.getByRole('link', { name: new RegExp(`${institution.shortName}: an import of staff is stuck`) });
    await expect(stuck).toBeVisible();
    await expect(page.getByRole('link', { name: new RegExp(`${institution.shortName}: an import of programmes failed`) })).toContainText('The workbook is password-protected');
    await expect(page.getByText(`${institution.shortName}: an import of courses`)).toHaveCount(0);
    await expectAccessible(page);

    // It leads to the page, already filtered; the address holds the filter.
    await stuck.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Imports' })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/imports\\?q=${institution.slug}&group=attention$`));
    const rows = page.getByRole('table').getByRole('row').filter({ hasText: institution.shortName });
    await expect(rows).toHaveCount(2);
    const staff = rows.filter({ hasText: 'Staff' });
    await expect(staff.getByText('Stuck', { exact: true })).toBeVisible();
    await expect(staff).toContainText('Adding the records: 3 of 12 batches written. Nothing has changed for 10 minutes');
    await expectAccessible(page);

    // The other groups, by the filter; a reload keeps it.
    await page.getByLabel('Where it stands').selectOption('Waiting for the institution');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('The institution has a preview to confirm, with 640 new');
    await page.reload();
    await expect(page.getByLabel('Where it stands')).toHaveValue('group:waiting');
    await expect(rows).toHaveCount(1);
    await page.getByLabel('What').selectOption('Curricula');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page.getByText('No import matches this.')).toBeVisible();

    // The same filters again read the list anew: the import has moved meanwhile.
    await page.goto(`/imports?q=${institution.slug}&group=attention`);
    await expect(rows).toHaveCount(2);
    await migrator.platformTenantImport.updateMany({ where: { tenantId: institution.id, state: 'COMMITTING' }, data: { changedAt: new Date(), batchesDone: 4 } });
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(rows).toHaveCount(1);

    // A next page that answers after the filters changed is dropped, not added to the new list.
    await page.goto(`/imports?q=${institution.slug}`);
    await expect(rows).toHaveCount(50);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/imports\?.*cursor=/, async (route) => {
      await held;
      await route.continue();
    });
    await page.getByRole('button', { name: 'Show more' }).click();
    await page.getByLabel('Where it stands').selectOption('Waiting for the institution');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(rows).toHaveCount(1);
    const late = page.waitForResponse(/\/imports\?.*cursor=/);
    release();
    await (await late).finished();
    await page.unroute(/\/imports\?.*cursor=/);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await expect(rows).toHaveCount(1);

    // The institution's page: its own, five at a time, and nothing that changes one.
    await page.goto(`/institutions/${institution.id}`);
    const section = page.getByRole('region', { name: 'Imports' });
    const its = section.getByRole('table').getByRole('row').filter({ hasText: 'Started' });
    await expect(its).toHaveCount(5);
    await expect(its.first()).toContainText('4 of 12 batches written');
    await expect(section.getByRole('button')).toHaveText(['Show more']);
    await section.getByRole('button', { name: 'Show more' }).click();
    await expect(its).toHaveCount(10);
    await expectAccessible(page);

    // No sideways scroll, on either width.
    for (const path of [`/imports?q=${institution.slug}`, `/institutions/${institution.id}`]) {
      await page.goto(path);
      await expect(page.getByText('4 of 12 batches written')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    }
  } finally {
    await migrator.platformTenantImport.deleteMany({ where: { tenantId: institution.id } });
    await migrator.$disconnect();
  }
});
