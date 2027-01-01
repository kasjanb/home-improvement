import { expect, test, type BrowserContext } from '@playwright/test';
import { join } from 'node:path';
import type { DateNote, ImportantDate } from '../src/model';

const user = '00000000-0000-4000-8000-000000000001';
const screenshotDir = process.env.DATES_SCREENSHOTS;
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const samples: ImportantDate[] = [
  { id: 'morgan', label: 'Morgan', kind: 'birthday', day: 31, month: 1, original_year: null },
  { id: 'jamie', label: 'Jamie', kind: 'birthday', day: 1, month: 1, original_year: 1987 },
  { id: 'wedding', label: 'Wedding anniversary', kind: 'anniversary', day: 30, month: 1, original_year: 2017 },
  { id: 'new-year', label: 'New Year’s Eve', kind: 'other', day: 31, month: 12, original_year: null },
  { id: 'leap', label: 'Sam', kind: 'birthday', day: 29, month: 2, original_year: 2000 },
];

const partner = '00000000-0000-4000-8000-000000000002';

interface Options {
  schemaReady?: boolean;
  region?: string | null;
  notes?: DateNote[];
}

async function backend(context: BrowserContext, initial: ImportantDate[] = [], options: Options = {}) {
  const entries = initial.map(entry => ({ ...entry }));
  const notes = (options.notes ?? []).map(note => ({ ...note }));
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
    if (table === 'household_context') return reply(householdContext(user, true, {
      members: [
        { id: user, display_name: 'Alice Example', role: 'owner', joined_at: '2026-01-01T00:00:00Z', me: true },
        { id: partner, display_name: 'Sam Partner', role: 'member', joined_at: '2026-01-01T00:00:00Z', me: false },
      ],
    }));
    if (table === 'important_dates_settings') return reply([{ bank_holiday_region: options.region ?? null }]);
    if (table === 'important_date_notes') {
      if (verb === 'GET') return reply(notes);
      if (verb === 'POST') {
        expect(url.searchParams.get('on_conflict')).toBe('date_id,author_id');
        const body = request.postDataJSON();
        expect(body.author_id).toBe(user);
        const existing = notes.find(note => note.date_id === body.date_id && note.author_id === body.author_id);
        if (existing) Object.assign(existing, body);
        else notes.push({ id: `note-${++sequence}`, ...body });
        return reply([], 201);
      }
      if (verb === 'DELETE') {
        const index = notes.findIndex(note => `eq.${note.date_id}` === url.searchParams.get('date_id')
          && `eq.${note.author_id}` === url.searchParams.get('author_id'));
        if (index !== -1) notes.splice(index, 1);
        return reply([]);
      }
    }
    if (table === 'household_is_member') return reply(true);
    if (table === 'important_dates') {
      if (options.schemaReady === false) return reply({ code: 'PGRST205', message: 'Table not found' }, 404);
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
  return Object.assign(entries, { notes });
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
  await menu.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await page.goBack();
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
  await editor.getByLabel('Type').selectOption('Holidays');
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
  expect([...entries]).toMatchObject([{ label: 'Moving day', month: 4, day: 30, original_year: 2020, kind: 'holiday' }]);
  await editing.getByRole('button', { name: 'Remove' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Remove date?' });
  await expect(confirmation).toContainText("Remove Moving day from everyone's Important Dates?");
  await confirmation.getByRole('button', { name: 'Remove date' }).click();
  await expect(page.getByText('No dates yet.', { exact: false })).toBeVisible();
  expect([...entries]).toEqual([]);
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

test('keeps notes private unless shared and shows other members’ shared notes', async ({ context, page }) => {
  const entries = await backend(context, samples.filter(entry => entry.id === 'jamie' || entry.id === 'wedding'), {
    notes: [
      { id: 'sam-shared', date_id: 'wedding', author_id: partner, notes: 'Book the restaurant early', gift_ideas: '', shared: true },
    ],
  });
  await page.clock.setFixedTime(new Date(2027, 0, 1, 12));
  await page.goto('./#/important-dates');
  const january = page.getByRole('region', { name: 'January' });
  await expect(january.getByRole('listitem').filter({ hasText: 'Wedding anniversary' })).toContainText('1 shared note');
  await page.getByRole('button', { name: 'Edit Jamie, 1 January' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit date' });
  await expect(editor.getByRole('region', { name: 'Shared by your household' })).toBeHidden();
  await expect(editor.getByText('Only you can see these.')).toBeVisible();
  await editor.getByRole('textbox', { name: 'Notes' }).fill('Loves walking; surprise lunch');
  await editor.getByRole('textbox', { name: 'Gift ideas' }).fill('Hiking socks, map of the Lakes');
  await editor.getByRole('button', { name: 'Save date' }).click();
  await expect(page.getByRole('status')).toHaveText('Date updated.');
  expect(entries.notes).toContainEqual(expect.objectContaining({
    date_id: 'jamie', author_id: user, notes: 'Loves walking; surprise lunch', gift_ideas: 'Hiking socks, map of the Lakes', shared: false,
  }));
  const jamie = january.getByRole('listitem').filter({ hasText: 'Jamie' });
  await expect(jamie).toContainText('Your private note');
  await page.getByRole('button', { name: 'Edit Jamie, 1 January' }).click();
  await expect(editor.getByRole('textbox', { name: 'Gift ideas' })).toHaveValue('Hiking socks, map of the Lakes');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'important-dates-private-note-phone.png'), animations: 'disabled' });
  await editor.getByRole('checkbox', { name: 'Share with my household' }).check();
  await expect(editor.getByText('Everyone in your household can read these.')).toBeVisible();
  await editor.getByRole('button', { name: 'Save date' }).click();
  await expect(jamie).toContainText('Your note (shared)');
  expect(entries.notes.find(note => note.date_id === 'jamie')?.shared).toBe(true);

  await page.getByRole('button', { name: 'Edit Wedding anniversary, 30 January' }).click();
  const shared = editor.getByRole('region', { name: 'Shared by your household' });
  await expect(shared).toContainText('Sam Partner');
  await expect(shared).toContainText('Notes: Book the restaurant early');
  await expect(editor.getByRole('textbox', { name: 'Notes' })).toHaveValue('');
  await editor.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Edit Jamie, 1 January' }).click();
  await editor.getByRole('textbox', { name: 'Notes' }).fill('');
  await editor.getByRole('textbox', { name: 'Gift ideas' }).fill(' ');
  await editor.getByRole('button', { name: 'Save date' }).click();
  await expect(jamie).not.toContainText('note');
  expect(entries.notes.map(note => note.id)).toEqual(['sam-shared']);
});

test('shows the household’s gov.uk bank holidays automatically and read-only', async ({ context, page }) => {
  const options: Options = { region: 'england-and-wales' };
  await backend(context, samples.filter(entry => entry.id === 'jamie'), options);
  await page.clock.setFixedTime(new Date(2026, 11, 20, 12));
  await page.goto('./#/important-dates');
  const upcoming = page.getByRole('region', { name: 'Coming up' });
  await expect(upcoming.getByRole('listitem')).toHaveText([
    /Christmas Day.*Fri 25 December 2026.*Bank holiday.*Automatic.*In 5 days/,
    /Boxing Day \(substitute day\).*Mon 28 December 2026.*Automatic.*In 8 days/,
    /Jamie.*Turns 40.*In 12 days/,
    /New Year’s Day.*Fri 1 January 2027.*Automatic.*In 12 days/,
  ]);
  const december = page.getByRole('region', { name: 'December' });
  await expect(december.getByRole('heading', { level: 3 })).toHaveText(['Christmas Day', 'Boxing Day (substitute day)']);
  await expect(december.getByRole('button', { name: /Edit/ })).toHaveCount(0);
  await expect(december.getByRole('listitem').first()).toContainText('Automatic');
  const may = page.getByRole('button', { name: /^May\b/ });
  await expect(may).toHaveAccessibleName('May 2 dates');
  await may.click();
  await expect(page.getByRole('region', { name: 'May' }).getByRole('heading', { level: 3 }))
    .toHaveText(['Early May bank holiday', 'Spring bank holiday']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'important-dates-bank-holidays-phone.png'), fullPage: true, animations: 'disabled' });

  options.region = 'scotland';
  await page.reload();
  await expect(upcoming.getByRole('listitem')).toContainText([/Christmas Day/, /Boxing Day/, /Jamie/, /New Year’s Day/, /2nd January/]);
  options.region = null;
  await page.reload();
  await expect(upcoming.getByRole('listitem')).toHaveText([/Jamie.*In 12 days/]);
  await expect(page.getByRole('region', { name: 'December' })).toHaveCount(0);
});
