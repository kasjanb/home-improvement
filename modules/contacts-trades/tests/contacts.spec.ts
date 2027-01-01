import { expect, test, type BrowserContext } from '@playwright/test';
import { join } from 'node:path';
import type { Contact } from '../src/model';

const user = '00000000-0000-4000-8000-000000000001';
const ourHome = '00000000-0000-4000-8000-000000000001';
const otherHome = '00000000-0000-4000-8000-0000000000b2';
const legacyKey = `contacts-trades:directory:${user}`;
const cacheKey = (household: string) => `${legacyKey}:${household}`;
const pointerKey = `contacts-trades:household:${user}`;
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const defaults = { role: '', phone: '', email: '', address: '', website: '', notes: '' };
const fixtures: Contact[] = [
  { ...defaults, id: 'gp', name: 'Cedar Lane Surgery', category: 'Health', role: 'GP reception', phone: '020 7946 0123',
    address: '12 Example Lane, London' },
  { ...defaults, id: 'hr', name: 'Northstar HR', category: 'Work', role: 'People team', email: 'people@example.com' },
  { ...defaults, id: 'plumber', name: 'Maple & Pipe', category: 'Trades', role: 'Plumber', phone: '+44 7700 900123',
    website: 'maple-pipe.example.com', notes: 'Fixed the sink for £90. Would use again.' },
];

async function backend(context: BrowserContext, starting: Contact[] = fixtures) {
  const state = { contacts: structuredClone(starting), schemaReady: true, approved: true, household: ourHome };
  const authUser = { id: user, email: 'directory@example.com', aud: 'authenticated', user_metadata: {}, app_metadata: {} };
  const expires = Math.floor(Date.now() / 1000) + 86400 * 365 * 5;
  const claims = Buffer.from(JSON.stringify({ exp: expires, sub: user, session_id: user, role: 'authenticated' })).toString('base64url');
  await context.addInitScript(session => {
    if (!localStorage.getItem('contacts-test-seeded')) {
      localStorage.setItem('contacts-test-seeded', '1');
      localStorage.setItem('home-hub-auth', JSON.stringify(session));
    }
  }, {
    access_token: `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${claims}.stub`, refresh_token: 'stub',
    expires_at: expires, expires_in: 3600, token_type: 'bearer', user: authUser,
  });
  await context.route('https://hub-test.invalid/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const reply = (json: unknown, status = 200) => route.fulfill({ json, headers, status });
    if (method === 'OPTIONS' || url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers });
    if (url.pathname === '/auth/v1/user') return reply(authUser);
    if (url.pathname.endsWith('/household_session')) return reply({ member: state.approved, remaining_ms: 28_800_000 });
    if (url.pathname.endsWith('/household_context')) return reply(householdContext(user, state.approved));
    if (url.pathname.endsWith('/household_is_member')) return reply(state.approved);
    if (url.pathname.endsWith('/current_household_id')) return reply(state.approved ? state.household : null);
    if (url.pathname.endsWith('/contacts_trades_contacts')) {
      if (!state.schemaReady) return reply({ code: 'PGRST205', message: 'Table not found' }, 404);
      if (method === 'GET') return reply(state.contacts);
      if (method === 'POST') {
        const contact = { ...request.postDataJSON(), id: 'created' };
        state.contacts.push(contact);
        return reply([{ id: contact.id }], 201);
      }
      const filter = url.searchParams.get('id');
      if (!filter?.startsWith('eq.')) return reply({ message: 'An exact ID filter is required' }, 400);
      const id = filter.slice(3);
      const index = state.contacts.findIndex(contact => contact.id === id);
      if (index === -1) return reply([]);
      if (method === 'PATCH') Object.assign(state.contacts[index], request.postDataJSON());
      else if (method === 'DELETE') state.contacts.splice(index, 1);
      return reply([{ id }]);
    }
    return reply({ message: `Unexpected test request ${method} ${url.pathname}` }, 500);
  });
  return state;
}

test('finds and changes shared contacts from both Home Hub menus on a phone', async ({ context, page }) => {
  const state = await backend(context);
  const menu = page.getByRole('dialog', { name: 'Home Hub' });
  const openMenu = () => page.getByRole('button', { name: 'Open menu' }).click();
  await page.goto('./');
  await page.getByRole('link', { name: /Contacts & Trades/ }).click();
  await expect(page).toHaveURL(/#\/contacts-trades$/);
  await expect(page.getByRole('heading', { name: 'Cedar Lane Surgery' })).toBeVisible();
  await openMenu();
  await expect(menu.getByRole('link', { name: 'Contacts & Trades' })).toHaveAttribute('aria-current', 'page');
  await menu.getByRole('link', { name: 'Main menu' }).click();
  await openMenu();
  await menu.getByRole('link', { name: 'Contacts & Trades' }).click();
  await expect(page.getByRole('link', { name: '020 7946 0123' })).toHaveAttribute('href', 'tel:02079460123');
  await expect(page.getByRole('link', { name: 'people@example.com' })).toHaveAttribute('href', 'mailto:people@example.com');
  await expect(page.getByRole('link', { name: '12 Example Lane, London' })).toHaveAttribute('href', /query=12%20Example%20Lane%2C%20London$/);
  await expect(page.getByRole('link', { name: 'Website' })).toHaveAttribute('href', 'https://maple-pipe.example.com/');

  const search = page.getByRole('searchbox', { name: 'Search contacts' });
  const category = page.getByRole('combobox', { name: 'Category' });
  await search.fill('sink PIPE');
  await expect(page.getByRole('heading', { name: 'Maple & Pipe' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Northstar HR' })).toHaveCount(0);
  await category.selectOption('Health');
  await expect(page.getByText('No contacts match your search or category.')).toBeVisible();
  await search.fill('02079460123');
  await expect(page.getByRole('heading', { name: 'Cedar Lane Surgery' })).toBeVisible();
  await search.clear();
  await category.selectOption('');
  await page.getByRole('heading', { name: 'Cedar Lane Surgery' }).click();

  const output = process.env.CONTACTS_SCREENSHOTS;
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  if (output) await page.screenshot({ path: join(output, 'contacts-trades-light-phone.png'), fullPage: true, animations: 'disabled' });
  await openMenu();
  await menu.locator('summary').click();
  await menu.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await menu.getByRole('button', { name: 'Close menu' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#hub-brand svg')).toBeVisible();
  if (output) await page.screenshot({ path: join(output, 'contacts-trades-dark-phone.png'), fullPage: true, animations: 'disabled' });

  await page.getByRole('button', { name: 'Add contact' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add contact' });
  await dialog.getByLabel('Name or company').fill('Example Dentist');
  await dialog.getByLabel('Category').selectOption('Health');
  await dialog.getByLabel('Website').fill('javascript:invalid');
  await dialog.getByRole('button', { name: 'Save contact' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(/Enter a website/);
  await dialog.getByLabel('Website').clear();
  await dialog.getByRole('button', { name: 'Save contact' }).click();
  await expect(page.getByRole('heading', { name: 'Example Dentist' })).toBeVisible();
  await page.getByRole('button', { name: 'Edit Example Dentist' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit contact' });
  await edit.getByLabel('Notes').fill('Call before 3 p.m.');
  await edit.getByRole('button', { name: 'Save contact' }).click();
  await expect(page.getByText('Call before 3 p.m.')).toBeVisible();
  await page.getByRole('button', { name: 'Remove Example Dentist' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Remove contact?' });
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Example Dentist' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove Example Dentist' }).click();
  await confirmation.getByRole('button', { name: 'Remove contact' }).click();
  await expect(page.getByText('Contact removed.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Example Dentist' })).toHaveCount(0);
  expect(state.contacts).toEqual(fixtures);
});

test('reopens offline with read-only contacts and clears them on sign-out', async ({ context, page }) => {
  const state = await backend(context);
  await page.goto('./#/contacts-trades');
  await expect(page.getByRole('heading', { name: 'Cedar Lane Surgery' })).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText(/Offline · Showing saved contacts/)).toBeVisible();
  await page.getByRole('searchbox').fill('GP');
  await expect(page.getByRole('link', { name: '020 7946 0123' })).toHaveAttribute('href', 'tel:02079460123');
  await expect(page.getByRole('button', { name: 'Add contact' })).toBeHidden();
  await expect(page.getByRole('button', { name: /Edit|Remove/ })).toHaveCount(0);

  state.contacts[0].phone = '020 7946 0124';
  await context.setOffline(false);
  await expect(page.getByRole('link', { name: '020 7946 0124' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add contact' })).toBeVisible();
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('contacts-trades:')))).toEqual([]);
});

test('distinguishes a missing migration from access that was revoked', async ({ context, page }) => {
  const state = await backend(context);
  state.schemaReady = false;
  await page.goto('./#/contacts-trades');
  await expect(page.getByText(/isn’t set up yet/)).toBeVisible();
  state.schemaReady = true;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('heading', { name: 'Cedar Lane Surgery' })).toBeVisible();
  state.approved = false;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText(/hasn’t been approved for the household/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cedar Lane Surgery' })).toHaveCount(0);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText(/Couldn’t verify your sign-in/)).toBeVisible();
});

test('keeps each household’s saved directory apart and moves the pre-household copy', async ({ context, page }) => {
  const state = await backend(context);
  await context.addInitScript(([legacy, saved]) => {
    if (!localStorage.getItem('contacts-legacy-seeded')) {
      localStorage.setItem('contacts-legacy-seeded', '1');
      localStorage.setItem(legacy, saved);
    }
  }, [legacyKey, JSON.stringify([fixtures[2]])]);
  const stored = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage)
    .filter(key => key.startsWith('contacts-trades:')).map(key => [key, localStorage.getItem(key)])));

  await page.goto('./#/contacts-trades');
  await expect(page.getByRole('heading', { name: 'Cedar Lane Surgery' })).toBeVisible();
  await expect.poll(stored).toEqual({ [cacheKey(ourHome)]: JSON.stringify(fixtures), [pointerKey]: ourHome });

  state.household = otherHome;
  state.contacts = [fixtures[1]];
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('heading', { name: 'Cedar Lane Surgery' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Northstar HR' })).toBeVisible();
  await expect.poll(stored).toEqual({ [cacheKey(otherHome)]: JSON.stringify([fixtures[1]]), [pointerKey]: otherHome });

  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText(/Offline · Showing saved contacts/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Northstar HR' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cedar Lane Surgery' })).toHaveCount(0);
});
import { householdContext } from '../../../hub/tests/mock-household';
