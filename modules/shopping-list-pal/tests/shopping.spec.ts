import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Category, Item, Trip } from '../src/model';
import type { SpendLine, TripSpend } from '../src/spending';

type Spend = Omit<TripSpend, 'lines_pence' | 'line_count' | 'counted_pence'> & { lines: SpendLine[] };
const londonDay = (when: Date | string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(when));
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

type Channel = (table: string) => void;
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const shoppers = {
  alice: '00000000-0000-4000-8000-000000000001',
  bob: '00000000-0000-4000-8000-000000000002',
  outsider: '00000000-0000-4000-8000-000000000003',
} as const;

const route = '#/shopping-list-pal';

/** Opens Home Hub's menu and its settings, optionally picks a theme, and returns the chosen one. */
async function chooseTheme(page: Page, theme?: string) {
  await page.getByRole('button', { name: 'Open menu' }).click();
  const settings = page.locator('#hub-menu details');
  if (!await settings.evaluate(details => (details as HTMLDetailsElement).open)) await settings.locator('summary').click();
  const menu = page.getByRole('combobox', { name: 'Theme', exact: true });
  if (theme) await menu.selectOption(theme);
  const value = await menu.inputValue();
  await page.getByRole('button', { name: 'Close menu' }).click();
  return value;
}

function fakeHousehold({ spending = true } = {}) {
  let trip = randomUUID();
  const spends = new Map<string, Spend>();
  const stores = ["Sainsbury's", 'M&S'];
  let failNextSave = false;
  function spendingSummary() {
    const today = londonDay(new Date());
    const weekStart = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
    const rows = history.map(entry => {
      const spend = spends.get(entry.id);
      const lines_pence = spend?.lines.reduce((sum, line) => sum + line.amount_pence, 0) ?? 0;
      const counted_pence = spend ? spend.paid_pence ?? (spend.complete ? lines_pence + spend.adjust_pence : null) : null;
      return { entry, spend, lines_pence, counted_pence, day: spend?.purchased_on ?? londonDay(entry.completed_at) };
    });
    const total = (from: string, to: string) => {
      const inside = rows.filter(row => row.day >= from && row.day <= to);
      const partial = inside.filter(row => row.counted_pence === null && row.spend?.lines.length);
      return {
        from, to, spent_pence: inside.reduce((sum, row) => sum + (row.counted_pence ?? 0), 0),
        counted: inside.filter(row => row.counted_pence !== null).length,
        partial: partial.length, partial_pence: partial.reduce((sum, row) => sum + row.lines_pence, 0),
        unrecorded: inside.filter(row => !row.spend).length,
      };
    };
    const last = [...spends.values()].at(-1);
    return {
      today, week: total(weekStart, addDays(weekStart, 6)), month: total(`${today.slice(0, 8)}01`, `${today.slice(0, 8)}31`),
      trips: rows.filter(row => row.spend).map(({ spend, lines_pence, counted_pence }) => {
        const { lines, ...rest } = spend!;
        return { ...rest, lines_pence, line_count: lines.length, counted_pence };
      }),
      stores, last_store: last?.store ?? null,
    };
  }
  const items: Item[] = [];
  const history: Trip[] = [];
  const channels = new Set<Channel>();
  const current = () => items.filter(item => item.trip_id === trip);
  const notify = (table: string) => channels.forEach(channel => channel(table));
  const add = (name: string, category: Category, quantity = '', variant = '', checked = false) => {
    items.push({ id: randomUUID(), trip_id: trip, name, category, quantity, variant, checked });
    notify('shopping_items');
  };
  const finish = () => {
    history.unshift({ id: trip, completed_at: new Date().toISOString(), total: current().length, bought: current().filter(item => item.checked).length });
    trip = randomUUID();
    notify('shopping_trips');
  };
  return {
    add, finish, current, spends, failSave: () => { failNextSave = true; },
    async connect(context: BrowserContext, who: keyof typeof shoppers = 'alice') {
      const id = shoppers[who];
      await context.addInitScript(userId => {
        if (sessionStorage.getItem('mock-session-seeded')) return;
        const expire = Math.floor(Date.now() / 1000) + 3600;
        const claims = btoa(JSON.stringify({ exp: expire, sub: userId, role: 'authenticated' }));
        localStorage.setItem('home-hub-auth', JSON.stringify({
          access_token: `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${claims}.stub`,
          token_type: 'bearer', refresh_token: 'stub', expires_at: expire, expires_in: 3600,
          user: { id: userId, app_metadata: {}, user_metadata: {}, aud: 'authenticated' },
        }));
        sessionStorage.setItem('mock-session-seeded', 'true');
      }, id);

      await context.routeWebSocket('wss://hub-test.invalid/**', socket => {
        let channel: Channel | undefined;
        socket.onClose(() => { if (channel) channels.delete(channel); });
        socket.onMessage(message => {
          const [joinRef, ref, topic, event, payload] = JSON.parse(String(message));
          const send = (event: string, payload: object, replyRef: string | null = ref) => {
            socket.send(JSON.stringify([joinRef, replyRef, topic, event, payload]));
          };
          if (event === 'phx_join') {
            const bindings = payload.config.postgres_changes.map((binding: object, index: number) => ({ ...binding, id: index + 1 }));
            channel = table => {
              const ids = bindings.filter((binding: { table: string }) => binding.table === table).map((binding: { id: number }) => binding.id);
              send('postgres_changes', { ids, data: { schema: 'public', table, type: 'UPDATE', columns: [], record: {} } }, null);
            };
            if (who !== 'outsider') channels.add(channel);
            send('phx_reply', { status: 'ok', response: { postgres_changes: bindings } });
          } else if (event === 'heartbeat' || event === 'phx_leave') {
            send('phx_reply', { status: 'ok', response: {} });
          }
        });
      });

      await context.route('https://hub-test.invalid/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const reply = (json: unknown, status = 200) => route.fulfill({ json, status, headers });
        if (request.method() === 'OPTIONS' || url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers });
        if (url.pathname.endsWith('/household_is_member')) return reply(who !== 'outsider');
        if (url.pathname.endsWith('/shopping_snapshot')) {
          return reply(who === 'outsider'
            ? { member: false, tripId: null, items: [], history: [] }
            : { member: true, tripId: trip, items: current(), history });
        }
        if (who === 'outsider') return reply({ code: '42501', message: 'Not approved' }, 403);
        if (/\/shopping_(spending|trip_spend|save_spend|delete_spend)$/.test(url.pathname)) {
          if (!spending) return reply({ code: 'PGRST202', message: 'Could not find the function' }, 404);
          const payload = request.postDataJSON() ?? {};
          if (url.pathname.endsWith('/shopping_spending')) return reply(spendingSummary());
          if (url.pathname.endsWith('/shopping_trip_spend')) return reply({ lines: spends.get(payload.p_trip)?.lines ?? [] });
          const existing = spends.get(payload.p_trip);
          if ((existing?.revision ?? 0) !== payload.p_revision) return reply({ code: 'SL005', message: 'Changed elsewhere' }, 409);
          if (url.pathname.endsWith('/shopping_delete_spend')) {
            spends.delete(payload.p_trip);
            const index = history.findIndex(entry => entry.id === payload.p_trip && existing?.logged);
            if (index !== -1) history.splice(index, 1);
            notify('shopping_trips');
            return reply(null);
          }
          if (failNextSave) {
            failNextSave = false;
            return reply({ code: '', message: 'Server unavailable' }, 503);
          }
          if (payload.p_log && !history.some(entry => entry.id === payload.p_trip)) {
            history.unshift({ id: payload.p_trip, completed_at: new Date().toISOString(), total: 0, bought: 0 });
          }
          if (!history.some(entry => entry.id === payload.p_trip)) return reply({ code: 'SL006', message: 'Not finished' }, 400);
          if (!stores.some(store => store.toLowerCase() === payload.p_store.toLowerCase())) stores.push(payload.p_store);
          spends.delete(payload.p_trip);
          spends.set(payload.p_trip, {
            trip_id: payload.p_trip, logged: existing?.logged ?? payload.p_log, store: payload.p_store,
            purchased_on: payload.p_purchased_on, paid_pence: payload.p_paid_pence, adjust_pence: payload.p_adjust_pence,
            complete: payload.p_complete, revision: (existing?.revision ?? 0) + 1,
            lines: payload.p_lines.map((line: SpendLine) => ({ ...line, label: line.item_id ? items.find(item => item.id === line.item_id)!.name : line.label })),
          });
          notify('shopping_trips');
          return reply((existing?.revision ?? 0) + 1);
        }
        if (url.pathname.endsWith('/shopping_items')) {
          const requested = url.searchParams.get('trip_id')?.slice(3);
          return reply(items.filter(item => item.trip_id === requested));
        }
        const payload = request.postDataJSON();
        if (payload.p_trip !== trip) return reply({ code: 'SL001', message: 'Trip closed' }, 400);
        if (url.pathname.endsWith('/shopping_save_item')) {
          const existing = items.find(item => item.id === payload.p_item);
          if (existing) {
            Object.assign(existing, { name: payload.p_name, quantity: payload.p_quantity, variant: payload.p_variant, category: payload.p_category });
            notify('shopping_items');
          } else add(payload.p_name, payload.p_category, payload.p_quantity, payload.p_variant);
        } else if (url.pathname.endsWith('/shopping_set_checked')) {
          const item = current().find(item => item.id === payload.p_item);
          if (!item) return reply({ code: 'SL003', message: 'Item unavailable' }, 400);
          item.checked = payload.p_checked;
          notify('shopping_items');
        } else if (url.pathname.endsWith('/shopping_remove_item')) {
          const index = items.findIndex(item => item.trip_id === trip && item.id === payload.p_item);
          if (index === -1) return reply({ code: 'SL003', message: 'Item unavailable' }, 400);
          items.splice(index, 1);
          notify('shopping_trips');
        } else if (url.pathname.endsWith('/shopping_finish')) {
          if (!payload.p_confirm_unchecked && current().some(item => !item.checked)) {
            return reply({ code: 'SL002', message: 'Unchecked items' }, 400);
          }
          finish();
        } else {
          return reply({ message: 'Unexpected test request' }, 500);
        }
        return reply(null);
      });
    },
  };
}

test('shares the phone shopping flow and archives the final item states', async ({ context, page, browser, baseURL }) => {
  const household = fakeHousehold();
  await household.connect(context);
  const other = await browser.newContext();
  try {
    await household.connect(other, 'bob');
    const phone = await other.newPage();
    await Promise.all([page.goto(`./${route}`), phone.goto(`${baseURL}${route}`)]);
    await expect(phone.getByText('Shared household list')).toBeVisible();
    await page.getByLabel('Add something to the list').fill('Lemons');
    await page.getByRole('button', { name: 'Quantity, variant & category' }).click();
    await page.getByLabel('Quantity', { exact: true }).fill('2');
    await page.getByLabel('Variant', { exact: true }).fill('Unwaxed');
    await page.getByRole('button', { name: 'Add item', exact: true }).click();
    await expect(phone.getByRole('heading', { name: 'Produce & herbs' })).toBeVisible();
    await expect(phone.getByRole('button', { name: /Lemons Unwaxed 2/ })).toHaveAttribute('aria-pressed', 'false');
    await phone.getByRole('button', { name: /Lemons Unwaxed 2/ }).click();
    await expect(page.getByRole('button', { name: /Lemons Unwaxed 2/ })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: /Lemons Unwaxed 2/ }).click();
    await expect(phone.getByRole('button', { name: /Lemons Unwaxed 2/ })).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: 'Edit Lemons' }).click();
    await page.getByLabel('Quantity', { exact: true }).fill('3');
    await page.getByRole('button', { name: 'Save item' }).click();
    await expect(phone.getByRole('button', { name: /Lemons Unwaxed 3/ })).toBeVisible();
    await page.getByRole('button', { name: 'Finish shopping' }).click();
    await page.getByRole('button', { name: 'Keep shopping' }).click();
    await expect(page.getByRole('button', { name: /Lemons Unwaxed 3/ })).toBeVisible();
    await page.getByRole('button', { name: 'Finish shopping' }).click();
    await page.getByRole('button', { name: 'Finish trip' }).click();
    await expect(phone.getByText('Your list is empty')).toBeVisible();
    await page.getByRole('button', { name: 'Trip history' }).click();
    await page.getByRole('button', { name: /0 of 1 picked up/ }).click();
    await expect(page.getByText('Skipped', { exact: true })).toBeVisible();
    await expect(page.getByText('Unwaxed')).toBeVisible();
  } finally {
    await other.close();
  }
});

test('makes edits discoverable and removes an item from both devices and history', async ({ context, page, browser, baseURL }) => {
  const household = fakeHousehold();
  household.add('Lemns', 'other');
  household.add('Salmon', 'chilled', '2', 'Skin-on', true);
  await household.connect(context);
  const other = await browser.newContext();
  try {
    await household.connect(other, 'bob');
    const phone = await other.newPage();
    await Promise.all([page.goto(`./${route}`), phone.goto(`${baseURL}${route}`)]);
    await expect(phone.getByText('Shared household list')).toBeVisible();
    const edit = page.getByRole('button', { name: 'Edit Lemns' });
    await expect(edit).toHaveText('Edit');
    await edit.click();
    await page.getByRole('textbox', { name: 'Edit item' }).fill('Lemons');
    await page.getByRole('textbox', { name: 'Quantity' }).fill('2');
    await page.getByRole('textbox', { name: 'Variant' }).fill('Unwaxed');
    await page.getByRole('combobox', { name: 'Category' }).selectOption('produce');
    await page.getByRole('button', { name: 'Save item' }).click();
    await expect(phone.getByRole('button', { name: /Lemons Unwaxed 2/ })).toBeVisible();
    await expect(phone.getByRole('heading', { name: 'Produce & herbs' })).toBeVisible();

    await page.getByRole('button', { name: 'Edit Lemons' }).click();
    const output = process.env.SHOPPING_SCREENSHOTS;
    if (output) await page.screenshot({ path: join(output, 'shopping-edit-remove-phone.png'), fullPage: true, animations: 'disabled' });
    await page.getByRole('button', { name: 'Remove from list' }).click();
    await expect(page.getByRole('dialog')).toContainText('Remove Lemons from the shared list?');
    if (output) await page.screenshot({ path: join(output, 'shopping-confirm-removal-phone.png'), animations: 'disabled' });
    await page.getByRole('button', { name: 'Keep item' }).click();
    await expect(phone.getByRole('button', { name: /Lemons Unwaxed 2/ })).toBeVisible();
    await page.getByRole('button', { name: 'Remove from list' }).click();
    await page.getByRole('button', { name: 'Remove item', exact: true }).click();
    await expect(page.getByText('Lemons was removed from the list.')).toBeVisible();
    await expect(phone.getByRole('button', { name: /Lemons Unwaxed 2/ })).toHaveCount(0, { timeout: 5000 });
    await page.getByRole('button', { name: 'Finish shopping' }).click();
    await page.getByRole('button', { name: 'Trip history' }).click();
    await page.getByRole('button', { name: /1 of 1 picked up/ }).click();
    await expect(page.getByText('Salmon', { exact: true })).toBeVisible();
    await expect(page.getByText('Lemons', { exact: true })).toHaveCount(0);
  } finally {
    await other.close();
  }
});

test('survives an offline reload and discards stale changes', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Salmon', 'chilled');
  household.add('Crackers', 'other');
  await household.connect(context);
  await page.goto(`./${route}`);
  await expect(page.getByRole('button', { name: 'Salmon', exact: true })).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await expect(page.getByText(/Offline/)).toBeVisible();
  await page.getByRole('button', { name: 'Salmon', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Salmon', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Add item', exact: true })).toBeDisabled();
  await context.setOffline(false);
  await expect.poll(() => household.current().find(item => item.name === 'Salmon')?.checked).toBe(true);

  await context.setOffline(true);
  await page.getByRole('button', { name: 'Crackers', exact: true }).click();
  household.finish();
  await context.setOffline(false);
  await expect(page.getByText(/pending checkmarks were not saved/)).toBeVisible();
  await expect(page.getByText('Your list is empty')).toBeVisible();
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => [localStorage.getItem('shopping-list-pal:last-account'), localStorage.getItem('home-hub:last-account')])).toEqual([null, null]);
});

test('does not open the list for an unapproved Google account', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Private grocery item', 'other');
  await household.connect(context, 'outsider');
  await page.goto(`./${route}`);
  await expect(page.getByText(/hasn’t been approved/)).toBeVisible();
  await expect(page.getByText('Private grocery item')).toHaveCount(0);
});

test('puts dictated text and quantity into a reviewable draft', async ({ context, page }) => {
  await fakeHousehold().connect(context);
  await context.addInitScript(() => {
    Object.defineProperty(window, 'SpeechRecognition', {
      value: class extends EventTarget {
        start() {
          const result = new Event('result');
          Object.defineProperty(result, 'results', { value: [[{ transcript: 'two lemons' }]] });
          this.dispatchEvent(result);
          this.dispatchEvent(new Event('end'));
        }
      },
    });
  });
  await page.goto(`./${route}`);
  await page.getByRole('button', { name: 'Dictate item' }).click();
  await expect(page.getByLabel('Add something to the list')).toHaveValue('lemons');
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveValue('2');
  await expect(page.getByText('Your list is empty')).toBeVisible();
  await page.getByRole('combobox', { name: 'Category', exact: true }).selectOption('other');
  await page.getByRole('button', { name: 'Add item', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Other aisles' })).toBeVisible();
});

test('renders the list and history on a narrow phone screen', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Pears', 'produce', '4', 'Conference', true);
  household.add('Oat milk', 'other', '1 L', '', true);
  household.finish();
  household.add('Lemons', 'produce', '2', 'Unwaxed', true);
  household.add('Fresh basil', 'produce', '1 bunch');
  household.add('Salmon fillets', 'chilled', '2', 'Skin-on');
  household.add('Oat milk', 'other', '1 L');
  await household.connect(context);
  await page.goto(`./${route}`);
  await expect(page.getByText('1 of 4 picked up')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  const output = process.env.SHOPPING_SCREENSHOTS;
  if (output) await page.screenshot({ path: join(output, 'shopping-list-phone.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: 'Trip history' }).click();
  await page.getByRole('button', { name: /2 of 2 picked up/ }).click();
  await expect(page.getByText('Conference')).toBeVisible();
  if (output) await page.screenshot({ path: join(output, 'shopping-history-phone.png'), fullPage: true, animations: 'disabled' });
});

test('follows System, remembers theme overrides, and keeps list and dialog colors readable', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Lemons', 'produce', '2', 'Unwaxed', true);
  household.add('Salmon fillets', 'chilled', '2', 'Skin-on');
  household.add('Oat milk', 'other', '1 L');
  await household.connect(context);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`./${route}`);
  await expect(page.getByText('Shared household list')).toBeVisible();
  const root = page.locator('html');
  const themeColor = page.locator('meta[name=theme-color]');
  expect(await chooseTheme(page)).toBe('system');
  await expect(root).toHaveAttribute('data-theme', 'dark');

  const output = process.env.SHOPPING_SCREENSHOTS;
  for (const theme of ['light', 'dark']) {
    await chooseTheme(page, theme);
    await expect(root).toHaveAttribute('data-theme', theme);
    const mastColor = await root.evaluate(el => getComputedStyle(el).getPropertyValue('--mast').trim());
    await expect(themeColor).toHaveAttribute('content', mastColor);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    if (output) await page.screenshot({ path: join(output, `shopping-display-${theme}-phone.png`), fullPage: true, animations: 'disabled' });
    await page.getByRole('button', { name: 'Finish shopping' }).click();
    const contrast = await page.evaluate(() => {
      function luminance(rgb: string) {
        const channels = rgb.match(/\d+/g)!.slice(0, 3).map(Number);
        const linear = channels.map(value => {
          const s = value / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
      }
      function ratio(foreground: string, background: string) {
        const [low, high] = [luminance(foreground), luminance(background)].sort((a, b) => a - b);
        return (high + 0.05) / (low + 0.05);
      }
      const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
      const checked = style('.item-toggle[aria-pressed=true] .item-name');
      const surface = style('.category').backgroundColor;
      const dialog = style('#finish-dialog');
      return {
        labels: [...document.querySelectorAll('.category header')].flatMap(header => {
          const background = getComputedStyle(header).backgroundColor;
          return [ratio(getComputedStyle(header.querySelector('h3')!).color, background),
            ratio(getComputedStyle(header.querySelector('.category-count')!).color, background)];
        }),
        checked: ratio(checked.color, surface),
        strike: ratio(checked.textDecorationColor, surface),
        dialog: ratio(dialog.color, dialog.backgroundColor),
      };
    });
    for (const ratio of [...contrast.labels, contrast.checked, contrast.dialog]) expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(contrast.strike).toBeGreaterThanOrEqual(3);
    await page.getByRole('button', { name: 'Keep shopping' }).click();
  }

  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  expect(await chooseTheme(page)).toBe('dark');
  await chooseTheme(page, 'system');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveAttribute('data-theme', 'dark');
});

test('records what a finished trip cost and shows week and month totals on both phones', async ({ context, page, browser, baseURL }) => {
  const household = fakeHousehold();
  household.add('Lemons', 'produce', '2', 'Unwaxed', true);
  household.add('Salmon fillets', 'chilled', '2', 'Skin-on', true);
  household.add('Oat milk', 'other', '1 L');
  await household.connect(context);
  const other = await browser.newContext();
  const output = process.env.SHOPPING_SCREENSHOTS;
  try {
    await household.connect(other, 'bob');
    const phone = await other.newPage();
    await Promise.all([page.goto(`./${route}`), phone.goto(`${baseURL}${route}`)]);
    await phone.getByRole('button', { name: 'Trip history' }).click();
    await expect(phone.getByText('£0.00').first()).toBeVisible();
    await page.getByRole('button', { name: 'Finish shopping' }).click();
    await page.getByRole('button', { name: 'Finish trip' }).click();
    await page.getByRole('button', { name: 'Add what you paid' }).click();
    const sheet = page.getByRole('dialog', { name: 'Add spending' });
    await expect(sheet.getByRole('radio', { name: "Sainsbury's" })).toBeChecked();
    await expect(sheet.getByLabel('Receipt date')).toHaveValue(londonDay(new Date()));
    await sheet.getByText('M&S', { exact: true }).click();
    await sheet.getByRole('textbox', { name: 'Total paid' }).fill('52.345');
    await sheet.getByRole('button', { name: 'Save spending' }).click();
    await expect(sheet.getByRole('alert')).toContainText('pounds and pence');
    await sheet.getByRole('textbox', { name: 'Total paid' }).fill('£52.40');
    await sheet.getByText('Item prices (optional)').click();
    await expect(sheet.locator('.price-row .item-name')).toHaveText(['Lemons', 'Salmon fillets', 'Oat milk']);
    await sheet.getByRole('textbox', { name: 'Price for Lemons' }).fill('1.30');
    await sheet.getByRole('textbox', { name: 'Price for Lemons' }).press('Enter');
    await expect(sheet.getByRole('textbox', { name: 'Price for Salmon fillets' })).toBeFocused();
    await sheet.getByRole('textbox', { name: 'Price for Salmon fillets' }).fill('6.50');
    await sheet.locator('summary[aria-label="More details for Salmon fillets"]').click();
    await sheet.getByRole('textbox', { name: 'Loyalty saving for Salmon fillets' }).fill('1.00');
    await sheet.getByRole('button', { name: 'Add an extra' }).click();
    await sheet.getByRole('textbox', { name: 'Extra item name' }).fill('Tulips');
    await sheet.getByRole('textbox', { name: 'Extra item price' }).fill('4');
    await expect(sheet.getByRole('status')).toHaveText('Items £11.80 · paid £52.40. £40.60 not yet itemised.');
    if (output) await page.screenshot({ path: join(output, 'shopping-spend-editor-phone.png'), animations: 'disabled' });
    household.failSave();
    await sheet.getByRole('button', { name: 'Save spending' }).click();
    await expect(sheet.getByRole('alert')).toContainText('Your entries are kept');
    await expect(sheet.getByRole('textbox', { name: 'Extra item name' })).toHaveValue('Tulips');
    await sheet.getByRole('button', { name: 'Save spending' }).click();
    await expect(page.getByText('Spending saved.')).toBeVisible();
    expect(household.spends.size).toBe(1);
    const [saved] = household.spends.values();
    expect([saved.store, saved.paid_pence, saved.lines.map(line => [line.label, line.amount_pence, line.saving_pence])])
      .toEqual(['M&S', 5240, [['Lemons', 130, 0], ['Salmon fillets', 650, 100], ['Tulips', 400, 0]]]);

    await expect(phone.locator('.period').first()).toContainText('£52.40');
    await expect(phone.locator('.period').first()).toContainText('1 shop');
    await expect(phone.getByText('M&S · £52.40')).toBeVisible();
    await page.getByRole('button', { name: 'Trip history' }).click();
    await page.getByRole('button', { name: /M&S · £52.40/ }).click();
    await expect(page.locator('.trip .price')).toHaveText(['£1.30', '£6.50 · saved £1.00', '£4.00']);
    await expect(page.getByText('£40.60 not yet itemised')).toBeVisible();
    if (output) await page.screenshot({ path: join(output, 'shopping-spend-history-phone.png'), fullPage: true, animations: 'disabled' });

    await page.getByRole('button', { name: 'Edit spending' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit spending' });
    await expect(edit.getByRole('textbox', { name: 'Price for Salmon fillets' })).toHaveValue('6.50');
    await expect(edit.getByRole('textbox', { name: 'Extra item name' })).toHaveValue('Tulips');
    await phone.getByRole('button', { name: /M&S · £52.40/ }).click();
    await phone.getByRole('button', { name: 'Edit spending' }).click();
    await phone.getByRole('textbox', { name: 'Total paid' }).fill('50.00');
    await phone.getByRole('button', { name: 'Save spending' }).click();
    await expect(phone.getByText('M&S · £50.00')).toBeVisible();
    await edit.getByRole('textbox', { name: 'Total paid' }).fill('60.00');
    await edit.getByRole('button', { name: 'Save spending' }).click();
    await expect(edit.getByRole('alert')).toContainText('changed on the other phone');
  } finally {
    await other.close();
  }
});

test('logs an extra shop at another store and deletes it again', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Pears', 'produce', '4', '', true);
  household.finish();
  await household.connect(context);
  await page.goto(`./${route}`);
  await page.getByRole('button', { name: 'Trip history' }).click();
  await expect(page.getByText('This week: 1 trip without spending')).toBeVisible();
  await page.getByRole('button', { name: 'Log a shop' }).click();
  const sheet = page.getByRole('dialog', { name: 'Log a shop' });
  await sheet.getByText('Other', { exact: true }).click();
  await sheet.getByRole('textbox', { name: 'Other store name' }).fill('Co-op');
  await sheet.getByRole('button', { name: 'Add an item' }).click();
  await sheet.getByRole('textbox', { name: 'Extra item name' }).fill('Milk');
  await sheet.getByRole('textbox', { name: 'Extra item price' }).fill('1.45');
  await sheet.getByRole('checkbox', { name: 'Every item on the receipt has a price' }).check();
  await expect(sheet.getByRole('status')).toHaveText('Items £1.45. Counts as £1.45 spent.');
  await sheet.getByRole('button', { name: 'Save spending' }).click();
  await expect(page.getByText('Shop logged.')).toBeVisible();
  await expect(page.locator('.period').first()).toContainText('£1.45');
  await page.getByRole('button', { name: /Logged shop/ }).click();
  await expect(page.getByText('Milk', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Edit spending' }).click();
  await expect(page.getByRole('radio', { name: 'Co-op' })).toBeChecked();
  await page.getByRole('button', { name: 'Delete this shop' }).click();
  await page.getByRole('button', { name: 'Tap again to delete this shop' }).click();
  await expect(page.getByText('Spending deleted.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Logged shop/ })).toHaveCount(0);
  await expect(page.locator('.period').first()).toContainText('£0.00');
});

test('keeps the shopping list working before the spending database update', async ({ context, page }) => {
  const household = fakeHousehold({ spending: false });
  household.add('Lemons', 'produce', '', '', true);
  await household.connect(context);
  await page.goto(`./${route}`);
  await page.getByRole('button', { name: 'Finish shopping' }).click();
  await expect(page.getByText('Trip saved. Your next list is ready.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add what you paid' })).toBeHidden();
  await page.getByRole('button', { name: 'Trip history' }).click();
  await expect(page.getByText(/Spending isn’t switched on yet/)).toBeVisible();
  await page.getByRole('button', { name: /1 of 1 picked up/ }).click();
  await expect(page.getByText('Bought', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add spending' })).toHaveCount(0);
});
