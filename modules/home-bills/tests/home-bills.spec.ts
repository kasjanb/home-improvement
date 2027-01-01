import { expect, test, type BrowserContext } from '@playwright/test';
import { join } from 'node:path';
import { renewalReminder, summarize } from '../src/model';
import type { Bill, Payer } from '../src/model';

const user = '00000000-0000-4000-8000-000000000001';
const screenshotDir = process.env.BILLS_SCREENSHOTS;
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const baseBill = {
  category_id: 'Household', payer_id: 'joint', payment_day: 1, payment_month: null, reminder_kind: null, reminder_date: null,
  renewal_month: null, skipped_months: [], plan_start: null, plan_end: null, archived_at: null,
} satisfies Omit<Bill, 'id' | 'name' | 'amount_pence'>;

async function backend(context: BrowserContext, startingBills: Bill[] = [], options = { schemaReady: true }) {
  const bills = [...startingBills];
  const payers: Payer[] = [{ id: 'joint', name: 'Joint' }];
  const categories = ['Household', 'Subscriptions', 'Mobiles', 'Media'].map(name => ({ id: name, name }));
  let sequence = 0;
  const authUser = { id: user, email: 'bills@example.com', aud: 'authenticated', user_metadata: {}, app_metadata: {} };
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
    if (table === 'home_bills_payers_view') {
      if (!options.schemaReady) return reply({ code: 'PGRST202', message: 'Function not found' }, 404);
      return reply(payers);
    }
    if (table === 'home_bills_payers' || table === 'home_bills_bills' || table === 'home_bills_categories') {
      if (!options.schemaReady) return reply({ code: 'PGRST205', message: 'Table not found' }, 404);
      if (table === 'home_bills_payers') {
        if (verb === 'POST') {
          const name = request.postDataJSON().name as string;
          if (payers.some(payer => payer.name.toLowerCase() === name.toLowerCase())) {
            return reply({ code: '23505', message: 'Duplicate payer' }, 409);
          }
          const payer = { id: `payer-${++sequence}`, name };
          payers.push(payer);
          return reply(payer, 201);
        }
      }
      if (table === 'home_bills_categories') {
        if (verb === 'GET') return reply(categories);
        const id = url.searchParams.get('id')?.replace(/^eq\./, '');
        const category = categories.find(item => item.id === id);
        if (verb === 'DELETE' && category) {
          categories.splice(categories.indexOf(category), 1);
          for (const bill of bills) if (bill.category_id === id) bill.category_id = null;
          return reply([{ id }]);
        }
        if (verb === 'POST' || (verb === 'PATCH' && category)) {
          const name: string = request.postDataJSON().name;
          if (categories.some(item => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) {
            return reply({ code: '23505', message: 'Duplicate category' }, 409);
          }
          const saved = category ?? { id: `category-${++sequence}`, name };
          saved.name = name;
          if (!category) categories.push(saved);
          return reply([{ id: saved.id }], verb === 'POST' ? 201 : 200);
        }
        return reply([]);
      }
      if (table === 'home_bills_bills') {
        if (verb === 'GET') return reply(bills);
        if (verb === 'POST') {
          const bill = { archived_at: null, ...request.postDataJSON(), id: `bill-${++sequence}` };
          bills.push(bill);
          return reply([{ id: bill.id }], 201);
        }
        if (verb === 'PATCH' || verb === 'DELETE') {
          const filter = url.searchParams.get('id');
          if (!filter?.startsWith('eq.')) return reply({ message: 'An exact row filter is required' }, 400);
          const id = filter.slice(3);
          const index = bills.findIndex(bill => bill.id === id);
          if (index === -1) return reply([]);
          if (verb === 'PATCH') Object.assign(bills[index], request.postDataJSON());
          else bills.splice(index, 1);
          return reply([{ id }]);
        }
      }
    }
    return reply({ message: `Unexpected test request ${verb} ${url.pathname}` }, 500);
  });
  return { bills, payers };
}

test('edits recurring bills and filters monthly, annual and category totals on a phone', async ({ context, page }) => {
  const { bills } = await backend(context, [
    { ...baseBill, id: 'water', name: 'Water', amount_pence: 3500, payment_day: 2, reminder_kind: 'Review', reminder_date: '2026-12-30' },
    { ...baseBill, id: 'phone', name: 'Phone plan', amount_pence: 1500, category_id: 'Mobiles', payment_day: 20, reminder_kind: 'Review', reminder_date: '2027-01-31' },
    { ...baseBill, id: 'cover', name: 'Home insurance', amount_pence: 22345, payment_day: 28, payment_month: 2, reminder_kind: 'Renewal', reminder_date: '2027-01-30' },
  ]);
  await page.clock.setFixedTime(new Date('2026-12-31T12:00:00Z'));
  await page.goto('./');
  await page.getByRole('link', { name: /Home Bills/ }).click();
  await expect(page).toHaveURL(/#\/home-bills$/);
  const monthly = page.locator('section.bills-total').filter({ hasText: 'Monthly total' });
  const annual = page.locator('section.bills-total').filter({ hasText: 'Annual total' });
  const category = (name: string) => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
  await expect(monthly).toContainText('£50.00');
  await expect(annual).toContainText('£223.45');
  await expect(category('Household')).toContainText('£35.00');
  await expect(category('Household')).toContainText('£223.45');
  await expect(page.getByText('28 February each year')).toBeVisible();
  await expect(page.getByText('Review: 30 Dec 2026')).toContainText('Overdue');
  await expect(page.getByText('Renewal: 30 Jan 2027')).toContainText('Due soon');
  await expect(page.getByText('Review: 31 Jan 2027')).not.toContainText('Due soon');
  const who = page.getByRole('combobox', { name: 'Who pays?' });
  await expect(who).toHaveValue('');

  await page.getByRole('button', { name: 'Add bill' }).click();
  const editor = page.getByRole('dialog', { name: 'Add bill' });
  await editor.getByLabel('Bill name').fill('Music');
  await editor.getByLabel('Amount (£)').fill('9.999');
  await editor.getByRole('combobox', { name: 'Category' }).selectOption('Media');
  await editor.getByRole('combobox', { name: 'Payer', exact: true }).selectOption({ label: 'Add a payer…' });
  await editor.getByLabel('New payer name').fill('Alex');
  await editor.getByLabel('Payment day').fill('31');
  await editor.getByRole('combobox', { name: 'Reminder', exact: true }).selectOption('Review');
  await editor.getByLabel('Reminder date').fill('2026-12-31');
  const save = editor.getByRole('button', { name: 'Save bill' });
  await save.click();
  await expect(editor.getByRole('alert')).toContainText('up to two decimal places');
  await editor.getByLabel('Amount (£)').fill('9.99');
  await save.click();
  await expect(editor).toBeHidden();
  await expect(monthly).toContainText('£59.99');
  await expect(page.getByText('Review: 31 Dec 2026')).toContainText('Due today');
  await expect(category('Media')).toContainText('£9.99');
  await who.selectOption({ label: 'Alex' });
  await expect(monthly).toContainText('£9.99');
  await expect(annual).toContainText('£0.00');
  await expect(category('Household').getByText('£0.00')).toHaveCount(3);
  await expect(page.getByText('Home insurance', { exact: true })).toBeHidden();

  await page.getByRole('button', { name: 'Edit Music' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit bill' });
  await edit.getByRole('combobox', { name: 'Frequency' }).selectOption('annual');
  await edit.getByRole('combobox', { name: 'Payment month' }).selectOption({ label: 'February' });
  await expect(edit.getByLabel('Payment day')).toHaveAttribute('max', '29');
  await edit.getByRole('button', { name: 'Save bill' }).click();
  await expect(edit).toBeVisible();
  await edit.getByLabel('Payment day').fill('28');
  await edit.getByRole('button', { name: 'Save bill' }).click();
  await expect(monthly).toContainText('£0.00');
  await expect(annual).toContainText('£9.99');
  await who.selectOption({ label: 'Everyone' });
  await expect(annual).toContainText('£233.44');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'home-bills-light-phone.png'), fullPage: true, animations: 'disabled' });

  await page.getByRole('button', { name: 'Open menu' }).click();
  const menu = page.getByRole('dialog', { name: 'Home Hub' });
  await expect(menu.getByRole('link', { name: 'Home Bills' })).toHaveAttribute('aria-current', 'page');
  await menu.locator('summary').click();
  await menu.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await menu.getByRole('button', { name: 'Close menu' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, 'home-bills-dark-phone.png'), fullPage: true, animations: 'disabled' });

  await page.getByRole('button', { name: 'Delete Music' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Delete bill?' });
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(annual).toContainText('£233.44');
  await page.getByRole('button', { name: 'Delete Music' }).click();
  await confirmation.getByRole('button', { name: 'Delete bill' }).click();
  await expect(annual).toContainText('£223.45');
  expect(bills.map(bill => bill.id)).toEqual(['water', 'phone', 'cover']);
});

test('manages shared categories, finite schedules, annual renewal months and archives on a phone', async ({ context, page }) => {
  const { bills } = await backend(context);
  await page.clock.setFixedTime(new Date(2027, 2, 10, 12));
  await page.goto('./#/home-bills');
  await page.getByRole('button', { name: 'Add bill' }).click();
  const editor = page.getByRole('dialog', { name: 'Add bill' });
  await editor.getByLabel('Bill name').fill('Car finance');
  await editor.getByLabel('Amount (£)').fill('100');
  await editor.getByRole('button', { name: 'Manage categories' }).click();
  const manager = page.getByRole('dialog', { name: 'Manage categories' });
  const choice = manager.getByLabel('Category to manage');
  await choice.selectOption({ label: 'Add a category' });
  await manager.getByLabel('Category name').fill('Vehicles');
  const saveCategory = manager.getByRole('button', { name: 'Save category' });
  await saveCategory.click();
  await expect(editor.getByLabel('Category').locator('option:checked')).toHaveText('Vehicles');
  await expect(editor.getByLabel('Bill name')).toHaveValue('Car finance');
  await editor.getByLabel('Payment day').fill('15');
  await editor.getByText('Skip months').click();
  await editor.getByRole('checkbox', { name: 'Skip March' }).check();
  await editor.getByRole('checkbox', { name: 'Skip May' }).check();
  await editor.getByLabel('Payment plan ends').selectOption('months');
  await editor.getByRole('spinbutton', { name: 'Number of months' }).fill('4');
  await expect(editor.getByText(/Ends 30 Jun 2027/)).toBeVisible();
  await editor.getByRole('combobox', { name: 'Reminder', exact: true }).selectOption('Renewal');
  await editor.getByLabel('Renewal timing').selectOption('month');
  await editor.getByLabel('Renewal month').selectOption({ label: 'April' });
  if (screenshotDir) {
    await editor.evaluate(node => { node.style.maxHeight = 'none'; });
    await editor.screenshot({ path: join(screenshotDir, 'home-bills-form-phone.png'), animations: 'disabled' });
    await editor.evaluate(node => { node.style.removeProperty('max-height'); });
  }
  await editor.getByRole('button', { name: 'Save bill' }).click();
  const monthly = page.locator('section.bills-total').filter({ hasText: 'Monthly total' });
  const year = page.locator('section.bills-total').filter({ hasText: '2027 total' });
  await expect(monthly).toContainText('£0.00');
  await expect(year).toContainText('£200.00');
  await expect(page.getByText('Renewal: April each year')).toContainText('Due soon');
  expect(bills[0]).toMatchObject({ plan_start: '2027-03-01', plan_end: '2027-06-30', skipped_months: [3, 5], renewal_month: 4, reminder_date: null });

  const manage = page.getByRole('button', { name: 'Manage categories' });
  await manage.click();
  await choice.selectOption({ label: 'Vehicles' });
  await manager.getByLabel('Category name').fill('Transport');
  await saveCategory.click();
  await expect(page.getByText('Transport · Joint')).toBeVisible();
  await manage.click();
  await choice.selectOption({ label: 'Transport' });
  await manager.getByRole('button', { name: 'Delete category' }).click();
  await expect(page.getByText('Uncategorized · Joint')).toBeVisible();
  await expect(year).toContainText('£200.00');

  await page.getByRole('button', { name: 'Archive Car finance' }).click();
  await page.getByRole('button', { name: 'Archive bill', exact: true }).click();
  await expect(year).toContainText('£0.00');
  await page.getByText('Archived bills (1)').click();
  await expect(page.getByRole('heading', { name: 'Car finance' })).toBeVisible();
  await page.getByRole('button', { name: 'Restore Car finance' }).click();
  await page.getByRole('button', { name: 'Restore bill', exact: true }).click();
  await expect(year).toContainText('£200.00');
  await page.getByRole('button', { name: 'Edit Car finance' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit bill' });
  await expect(edit.getByLabel('End date')).toHaveValue('2027-06-30');
  await expect(edit.getByLabel('Renewal month')).toHaveValue('4');
  await edit.getByLabel('End date').fill('2027-06-14');
  await edit.getByRole('button', { name: 'Save bill' }).click();
  await expect(year).toContainText('£100.00');
});

test('totals honor inclusive end dates, skipped months and short calendar months', () => {
  const bill = (id: string, fields: Partial<Bill>): Bill => ({ ...baseBill, id, name: id, amount_pence: 1000, ...fields });
  const bills = [
    bill('council', { skipped_months: [2, 3] }),
    bill('finance', { payment_day: 31, plan_start: '2027-01-31', plan_end: '2027-02-28' }),
    bill('annual', { payment_day: 15, payment_month: 2, plan_end: '2027-02-14' }),
    bill('archived', { archived_at: '2027-02-01T00:00:00Z' }),
  ];
  const categories = [{ id: 'Household', name: 'Household' }];
  expect(summarize(bills, categories, new Date(2027, 1, 2)).totals).toEqual({ monthly: 1000, annual: 0, year: 12000 });
  expect(summarize(bills, categories, new Date(2027, 2, 1)).totals).toEqual({ monthly: 0, annual: 0, year: 12000 });
  expect(summarize(bills, categories, new Date(2028, 1, 1)).totals).toEqual({ monthly: 0, annual: 0, year: 10000 });
  expect(renewalReminder(1, new Date(2026, 11, 1)).status).toBe('');
  expect(renewalReminder(1, new Date(2026, 11, 2)).status).toBe('Due soon');
  expect(renewalReminder(1, new Date(2027, 0, 31)).status).toBe('Due this month');
  expect(renewalReminder(1, new Date(2027, 1, 1)).status).toBe('Overdue');
  expect(renewalReminder(12, new Date(2027, 0, 1)).status).toBe('Overdue');
});

test('shows setup and offline states without displaying saved bill data', async ({ context, page }) => {
  const options = { schemaReady: false };
  await backend(context, [{ ...baseBill, id: 'rent', name: 'Rent', amount_pence: 38700 }], options);
  await page.goto('./#/home-bills');
  await expect(page.getByText(/isn’t set up yet/)).toBeVisible();
  options.schemaReady = true;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('Rent', { exact: true })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('Connect to the internet to view Home Bills.')).toBeVisible();
  await expect(page.getByText('Rent', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add bill' })).toBeHidden();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Rent');
  await context.setOffline(false);
  await expect(page.getByText('Rent', { exact: true })).toBeVisible();
});
import { householdContext } from '../../../hub/tests/mock-household';
