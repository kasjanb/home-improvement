import { expect, test, type BrowserContext } from '@playwright/test';
import { join } from 'node:path';
import type { ImportantDate } from '../src/model';

const user = '00000000-0000-4000-8000-000000000001';
const screenshotDir = process.env.DATES_SCREENSHOTS;
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const samples: ImportantDate[] = [
  { id: 'morgan', label: 'Morgan', kind: 'Birthday', day: 31, month: 1, original_year: null },
  { id: 'jamie', label: 'Jamie', kind: 'Birthday', day: 1, month: 1, original_year: 1987 },
  { id: 'wedding', label: 'Wedding anniversary', kind: 'Anniversary', day: 30, month: 1, original_year: 2017 },
  { id: 'new-year', label: 'New Year’s Eve', kind: 'Other', day: 31, month: 12, original_year: null },
  { id: 'leap', label: 'Sam', kind: 'Birthday', day: 29, month: 2, original_year: 2000 },
];

async function backend(context: BrowserContext, initial: ImportantDate[] = [], options = { schemaReady: true }) {
  const entries = initial.map(entry => ({ ...entry }));
  let sequence = 0;
  const authUser = { id: user, email: 'dates@example.com', aud: 'authenticated', user_metadata: {}, app_metadata: {} };
  const expires = Math.floor(Date.now() / 1000) + 86400 * 365 * 5;
  const claims = Buffer.from(JSON.stringify({ exp: expires, sub: user, session_id: user, role: 'authenticated' })).toString('base64url');
  await context.addInitScript(session => {
    if (!localStorage.getItem('home-hub-auth')) localStorage.setItem('home-hub-auth', JSON.stringify(session));
  }, {
    access_token: `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${claims}.stub`, refresh_token: 'stub',
    expires_at: expires, expires_in: 3600, token_type: 'bearer', user: authUser,
  });
  await context.route('https://hub-test.invalid/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.split('/').at(-1);
    const verb = request.method();
    const reply = (json: unknown, status = 200) => route.fulfill({ json, headers, status });
    if (verb === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname === '/auth/v1/user') return reply(authUser);
    if (table === 'household_session') return reply({ member: true, remaining_ms: 28_800_000 });
    if (table === 'household_context') return reply(householdContext(user, true));
    if (table === 'household_is_member') return reply(true);
    if (table === 'important_dates') {
      if (!options.schemaReady) return reply({ code: 'PGRST205', message: 'Table not found' }, 404);
      if (verb === 'GET') return reply(entries);
      if (verb === 'POST') {
        const entry = { ...request.postDataJSON(), id: `date-${++sequence}` };
        entries.push(entry);
        return reply([{ id: entry.id }], 201);
      }
      if (verb === 'PATCH' || verb === 'DELETE') {
        const filter = url.searchParams.get('id');
        if (!filter?.startsWith('eq.')) return reply({ message: 'An exact row filter is required' }, 400);
        const id = filter.slice(3);
        const index = entries.findIndex(entry => entry.id === id);
        if (index === -1) return reply([]);
        if (verb === 'PATCH') Object.assign(entries[index], request.postDataJSON());
        else entries.splice(index, 1);
        return reply([{ id }]);
      }
    }
    return reply({ message: `Unexpected test request ${verb} ${url.pathname}` }, 500);
  });
  return entries;
}

test('groups dates by month and shows the exact upcoming window across New Year', async ({ context, page }) => {
  await backend(context, samples);
  await page.clock.setFixedTime(new Date(2026, 11, 31, 12));
  await page.goto('./');
  await page.getByRole('link', { name: /Important Dates/ }).click();
  await expect(page).toHaveURL(/#\/important-dates$/);
  const upcoming = page.getByRole('region', { name: 'Coming up' });
  await expect(upcoming.getByRole('listitem')).toHaveText([
    /New Year’s Eve.*Today/, /Jamie.*Turns 40.*Tomorrow/, /Wedding anniversary.*10th anniversary.*In 30 days/,
  ]);
  await expect(page.locator('.dates-month-toggle > :first-child')).toHaveText(['January', 'February', 'December']);
  const january = page.getByRole('region', { name: 'January' });
  const february = page.getByRole('region', { name: 'February' });
  const december = page.getByRole('region', { name: 'December' });
  const januaryToggle = january.getByRole('button', { name: /^January\b/ });
  const decemberToggle = december.getByRole('button', { name: /^December\b/ });
  await expect(januaryToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(januaryToggle).toHaveAccessibleName('January 3 dates');
  await expect(january.getByRole('list', { includeHidden: true })).toBeHidden();
  await expect(february.getByRole('button')).toHaveAccessibleName('February 1 date');
  await expect(decemberToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(december.getByRole('list')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'important-dates-light-phone.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: 'Open menu' }).click();
  const menu = page.getByRole('dialog', { name: 'Home Hub' });
  await expect(menu.getByRole('link', { name: 'Important Dates' })).toHaveAttribute('aria-current', 'page');
  await menu.locator('summary').click();
  await menu.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await menu.getByRole('button', { name: 'Close menu' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(december.getByRole('list')).toBeVisible();
  await expect(januaryToggle).toHaveAccessibleName('January 3 dates');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'important-dates-dark-phone.png'), fullPage: true, animations: 'disabled' });

  await decemberToggle.click();
  await expect(page.locator('.dates-month-toggle[aria-expanded="true"]')).toHaveCount(0);
  await expect(upcoming.getByRole('listitem')).toHaveCount(3);
  await januaryToggle.press('Enter');
  await expect(january.getByRole('heading', { level: 3 })).toHaveText(['Jamie', 'Wedding anniversary', 'Morgan']);
  await page.reload();
  await expect(januaryToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(decemberToggle).toHaveAttribute('aria-expanded', 'false');
});

test('updates the default month after rollover without resetting explicit choices', async ({ context, page }) => {
  await backend(context, samples);
  await page.clock.setFixedTime(new Date(2026, 11, 31, 12));
  await page.goto('./#/important-dates');
  const february = page.getByRole('button', { name: /^February\b/ });
  await february.click();
  await page.clock.setFixedTime(new Date(2027, 0, 1, 12));
  await page.reload();
  await expect(page.getByRole('button', { name: 'January', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: 'December 1 date' })).toHaveAttribute('aria-expanded', 'false');
  await expect(february).toHaveAttribute('aria-expanded', 'true');
});

test('observes February 29 on February 28 only in non-leap years', async ({ context, page }) => {
  await backend(context, samples.filter(entry => entry.id === 'leap'));
  await page.clock.setFixedTime(new Date(2027, 1, 28, 12));
  await page.goto('./#/important-dates');
  const upcoming = page.getByRole('region', { name: 'Coming up' });
  const month = page.getByRole('region', { name: 'February' });
  await expect(upcoming.getByRole('listitem')).toHaveText([/28 February.*Turns 27.*Today/]);
  await expect(month).toContainText('29 February');
  await page.clock.setFixedTime(new Date(2028, 1, 28, 12));
  await page.reload();
  await expect(upcoming.getByRole('listitem')).toHaveText([/29 February.*Turns 28.*Tomorrow/]);
});

test('adds, validates, edits and removes shared dates on a phone', async ({ context, page }) => {
  const entries = await backend(context);
  await page.clock.setFixedTime(new Date(2027, 0, 1, 12));
  await page.goto('./#/important-dates');
  await expect(page.getByText('No dates yet.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Add date' }).click();
  const editor = page.getByRole('dialog', { name: 'Add date' });
  await expect(editor.getByRole('button', { name: 'Remove' })).toHaveCount(0);
  await editor.getByLabel('Person or label').fill('House move');
  await editor.getByLabel('Type').selectOption('Other');
  await editor.getByLabel('Month').selectOption({ label: 'April' });
  await editor.getByRole('spinbutton', { name: 'Day', exact: true }).fill('31');
  await editor.getByRole('button', { name: 'Save date' }).click();
  await expect(editor.getByRole('alert')).toHaveText('Enter a valid day for that month and year.');
  expect(entries).toHaveLength(0);
  await editor.getByRole('spinbutton', { name: 'Day', exact: true }).fill('30');
  await editor.getByRole('button', { name: 'Save date' }).click();
  await page.getByRole('button', { name: 'April 1 date' }).click();
  const edit = page.getByRole('button', { name: 'Edit House move, 30 April' });
  await edit.click();
  const editing = page.getByRole('dialog', { name: 'Edit date' });
  await editing.getByLabel('Person or label').fill('Moving day');
  await editing.getByLabel('Original year').fill('2020');
  await editing.getByRole('button', { name: 'Save date' }).click();
  await page.getByRole('button', { name: 'Edit Moving day, 30 April' }).click();
  expect(entries).toMatchObject([{ label: 'Moving day', month: 4, day: 30, original_year: 2020, kind: 'Other' }]);
  await editing.getByRole('button', { name: 'Remove' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Remove date?' });
  await expect(confirmation).toContainText("Remove Moving day from everyone's Important Dates?");
  await confirmation.getByRole('button', { name: 'Remove date' }).click();
  await expect(page.getByText('No dates yet.', { exact: false })).toBeVisible();
  expect(entries).toEqual([]);
});

test('shows setup and offline states without keeping household dates visible', async ({ context, page }) => {
  const options = { schemaReady: false };
  await backend(context, samples, options);
  await page.clock.setFixedTime(new Date(2027, 0, 1, 12));
  await page.goto('./#/important-dates');
  await expect(page.getByText(/apply the Important Dates migration/)).toBeVisible();
  options.schemaReady = true;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('button', { name: /Edit Jamie/ })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('Connect to the internet to view Important Dates.')).toBeVisible();
  await expect(page.getByText('Jamie', { exact: true })).toHaveCount(0);
  await context.setOffline(false);
  await expect(page.getByRole('button', { name: /Edit Jamie/ })).toBeVisible();
});
import { householdContext } from '../../../hub/tests/mock-household';
