import { devices, expect, test, type BrowserContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Category, Item, Trip } from '../src/model';

type Channel = (table: string) => void;
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const shoppers = {
  alice: '00000000-0000-4000-8000-000000000001',
  bob: '00000000-0000-4000-8000-000000000002',
  outsider: '00000000-0000-4000-8000-000000000003',
} as const;

function fakeHousehold() {
  let trip = randomUUID();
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
    add, finish, current,
    async connect(context: BrowserContext, who: keyof typeof shoppers = 'alice') {
      const id = shoppers[who];
      await context.addInitScript(userId => {
        if (sessionStorage.getItem('mock-session-seeded')) return;
        const expire = Math.floor(Date.now() / 1000) + 3600;
        const claims = btoa(JSON.stringify({ exp: expire, sub: userId, role: 'authenticated' }));
        localStorage.setItem('shopping-list-pal-auth', JSON.stringify({
          access_token: `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${claims}.stub`,
          token_type: 'bearer', refresh_token: 'stub', expires_at: expire, expires_in: 3600,
          user: { id: userId, app_metadata: {}, user_metadata: {}, aud: 'authenticated' },
        }));
        sessionStorage.setItem('mock-session-seeded', 'true');
      }, id);

      await context.routeWebSocket('wss://shopping-test.invalid/**', socket => {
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

      await context.route('https://shopping-test.invalid/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const reply = (json: unknown, status = 200) => route.fulfill({ json, status, headers });
        if (request.method() === 'OPTIONS' || url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers });
        if (url.pathname.endsWith('/shopping_snapshot')) {
          return reply(who === 'outsider'
            ? { member: false, tripId: null, items: [], history: [] }
            : { member: true, tripId: trip, items: current(), history });
        }
        if (who === 'outsider') return reply({ code: '42501', message: 'Not approved' }, 403);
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
    await Promise.all([page.goto('./'), phone.goto(baseURL!)]);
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
    await expect(page.getByText('Skipped')).toBeVisible();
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
    await Promise.all([page.goto('./'), phone.goto(baseURL!)]);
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

test('installs at the Pages subpath, survives an offline reload, and discards stale changes', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Salmon', 'chilled');
  household.add('Crackers', 'other');
  await household.connect(context);
  await page.goto('./');
  await expect(page.getByRole('button', { name: 'Salmon', exact: true })).toBeVisible();
  const installation = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const manifest = await fetch(document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href).then(response => response.json());
    return { scope: registration.scope, display: manifest.display, icons: manifest.icons.length };
  });
  expect(installation).toEqual({ scope: 'http://localhost:4173/home-improvement/shopping-list-pal/', display: 'standalone', icons: 2 });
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
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shopping-list-pal:last-account'))).toBeNull();
});

test('does not open the list for an unapproved Google account', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Private grocery item', 'other');
  await household.connect(context, 'outsider');
  await page.goto('./');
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
  await page.goto('./');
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
  await page.goto('./');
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
  await page.goto('./');
  await expect(page.getByText('Shared household list')).toBeVisible();
  await page.getByText('Display settings', { exact: true }).click();
  const menu = page.getByRole('combobox', { name: 'Theme', exact: true });
  const root = page.locator('html');
  const themeColor = page.locator('meta[name=theme-color]');
  await expect(menu).toHaveValue('system');
  await expect(root).toHaveAttribute('data-theme', 'dark');

  const output = process.env.SHOPPING_SCREENSHOTS;
  for (const theme of ['light', 'dark']) {
    await menu.selectOption(theme);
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
  await page.getByText('Display settings', { exact: true }).click();
  await expect(menu).toHaveValue('dark');
  await menu.selectOption('system');
  await expect(root).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveAttribute('data-theme', 'dark');
});

test('enters and exits browser fullscreen on supported phones', async ({ page }) => {
  await page.goto('./');
  await page.getByText('Display settings', { exact: true }).click();
  await expect(page.getByText(/Add to Home Screen/)).toBeHidden();
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.getByRole('button', { name: 'Exit full screen' }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  await expect(page.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible();
});

test('shows only the iPhone install hint in a browser and neither control when installed', async ({ browser, baseURL }) => {
  const context = await browser.newContext(devices['iPhone 13']);
  try {
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { get: () => sessionStorage.getItem('test-installed') === 'true' });
    });
    const page = await context.newPage();
    await page.goto(baseURL!);
    await page.getByText('Display settings', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Full screen', exact: true })).toBeHidden();
    await expect(page.getByText('Share → Add to Home Screen')).toBeVisible();
    await page.evaluate(() => sessionStorage.setItem('test-installed', 'true'));
    await page.reload();
    await page.getByText('Display settings', { exact: true }).click();
    await expect(page.getByText(/Add to Home Screen/)).toBeHidden();
    await expect(page.getByRole('button', { name: 'Full screen', exact: true })).toBeHidden();
    await expect(page.getByRole('combobox', { name: 'Theme' })).toBeVisible();
  } finally {
    await context.close();
  }
});
