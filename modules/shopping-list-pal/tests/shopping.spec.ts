import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Category, DictionaryEntry, Item, ItemDetails, Trip } from '../src/model';
import type { SpendLine, TripSpend } from '../src/spending';

type Spend = Omit<TripSpend, 'lines_pence' | 'line_count' | 'counted_pence'> & { lines: SpendLine[] };
const londonDay = (when: Date | string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(when));
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

type Channel = (table: string, deletedId?: string) => void;
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const shoppers = {
  alice: '00000000-0000-4000-8000-000000000001',
  bob: '00000000-0000-4000-8000-000000000002',
  outsider: '00000000-0000-4000-8000-000000000003',
} as const;

const route = '#/shopping-list-pal';

/** Opens Home Hub's menu and its Settings page, optionally picks a theme, and returns the chosen one. */
async function chooseTheme(page: Page, theme?: string) {
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('dialog', { name: 'Home Hub' }).getByRole('link', { name: 'Settings', exact: true }).click();
  const menu = page.getByRole('combobox', { name: 'Theme', exact: true });
  if (theme) await menu.selectOption(theme);
  const value = await menu.inputValue();
  await page.goBack();
  return value;
}

function fakeHousehold({ spending = true, reports = true, householdId = randomUUID() }: {
  spending?: boolean; reports?: boolean; householdId?: string | null;
} = {}) {
  let trip = randomUUID();
  const spends = new Map<string, Spend>();
  const stores = ["Sainsbury's", 'M&S'];
  let failNextSave = false;
  let loseNextReply = false;
  const imports = new Map<string, number>();
  const aliases = new Map<string, { receipt_key: string; product_id: string; name: string; variant: string; category: string; confirmed: number }>();
  const scanReplies: { status: number; body: unknown }[] = [];
  const scanRequests: { images: { mime_type: string; data: string }[] }[] = [];
  const productKey = (name: string, variant: string) => `${name.trim().toLowerCase()}|${variant.trim().toLowerCase()}`;
  // Mirrors 009: one observation per trip, product and unit; compared with the same store's previous one.
  function observations() {
    const result: { trip: string; product: string; store: string; unit: string; purchased_on: string; unit_pence: number; previous_unit_pence: number | null; previous_on: string | null }[] = [];
    for (const spend of spends.values()) {
      const groups = new Map<string, { amount: number; quantity: number; unit: string }>();
      for (const line of spend.lines) {
        const key = `${line.label.trim().toLowerCase()}|${line.variant.trim().toLowerCase()}|${line.unit}`;
        const group = groups.get(key) ?? { amount: 0, quantity: 0, unit: line.unit };
        group.amount += line.amount_pence;
        group.quantity += line.quantity;
        groups.set(key, group);
      }
      for (const [key, group] of groups) {
        const product = key.split('|').slice(0, 2).join('|');
        const earlier = result.filter(entry => entry.product === product && entry.store === spend.store && entry.unit === group.unit && entry.purchased_on <= spend.purchased_on).at(-1);
        result.push({ trip: spend.trip_id, product, store: spend.store, unit: group.unit, purchased_on: spend.purchased_on,
          unit_pence: Math.round(group.amount / group.quantity), previous_unit_pence: earlier?.unit_pence ?? null, previous_on: earlier?.purchased_on ?? null });
      }
    }
    return result;
  }
  function report(from: string, to: string) {
    const summary = spendingSummary();
    const inside = summary.trips.filter(entry => entry.purchased_on >= from && entry.purchased_on <= to);
    const counted = inside.filter(entry => entry.counted_pence !== null);
    const stores = new Map<string, { spent_pence: number; trips: number }>();
    for (const entry of counted) {
      const row = stores.get(entry.store) ?? { spent_pence: 0, trips: 0 };
      stores.set(entry.store, { spent_pence: row.spent_pence + entry.counted_pence!, trips: row.trips + 1 });
    }
    const categories = new Map<string, number>();
    for (const entry of counted) for (const line of spends.get(entry.trip_id)!.lines) categories.set(line.category, (categories.get(line.category) ?? 0) + line.amount_pence);
    const observed = observations();
    const products = [...new Set(observed.filter(entry => entry.purchased_on >= from && entry.purchased_on <= to).map(entry => entry.product))].map(product => {
      const [name, variant] = product.split('|');
      const latest = observed.filter(entry => entry.product === product).at(-1)!;
      return { product_id: product, name: name[0].toUpperCase() + name.slice(1), variant, category: 'produce', trips: observed.filter(entry => entry.product === product).length, latest };
    }).sort((a, b) => b.trips - a.trips);
    const month = summary.today.slice(0, 7);
    return {
      from, to,
      total: { spent_pence: counted.reduce((sum, entry) => sum + entry.counted_pence!, 0), counted: counted.length, partial: 0, partial_pence: 0, unrecorded: 0,
        itemised_pence: counted.reduce((sum, entry) => sum + entry.lines_pence, 0) },
      stores: [...stores].map(([store, row]) => ({ store, ...row })).sort((a, b) => b.spent_pence - a.spent_pence),
      categories: [...categories].map(([category, spent_pence]) => ({ category, spent_pence })).sort((a, b) => b.spent_pence - a.spent_pence),
      months: [5, 4, 3, 2, 1, 0].map(back => {
        const first = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 - back, 1)).toISOString().slice(0, 10);
        const rows = summary.trips.filter(entry => entry.counted_pence !== null && entry.purchased_on.slice(0, 7) === first.slice(0, 7));
        return { month: first, spent_pence: rows.reduce((sum, entry) => sum + entry.counted_pence!, 0), trips: rows.length };
      }),
      products,
    };
  }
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
  const finishCalls: string[][] = [];
  const history: Trip[] = [];
  const suggestions: ItemDetails[] = [];
  const dictionary: DictionaryEntry[] = [];
  const channels = new Set<Channel>();
  const bindingsSeen: { event: string; schema: string; table: string; filter?: string }[] = [];
  let snapshotReads = 0;
  const current = () => items.filter(item => item.trip_id === trip);
  const notify = (table: string) => channels.forEach(channel => channel(table));
  const add = (name: string, category: Category, quantity = '', variant = '', checked = false) => {
    items.push({ id: randomUUID(), trip_id: trip, name, category, quantity, variant, checked, carry_count: 0 });
    notify('shopping_items');
  };
  const finish = (carryOver = false) => {
    const unbought = current().filter(item => !item.checked);
    history.unshift({ id: trip, completed_at: new Date().toISOString(), total: current().length, bought: current().length - unbought.length });
    trip = randomUUID();
    if (carryOver) for (const item of unbought) items.push({ ...item, id: randomUUID(), trip_id: trip, carry_count: item.carry_count + 1 });
    notify('shopping_trips');
  };
  return {
    add, finish, current, suggestions, dictionary, finishCalls, spends, imports, aliases, scanRequests, householdId, bindingsSeen,
    get snapshotReads() { return snapshotReads; },
    notifyDelete(id: string) { channels.forEach(channel => channel('shopping_trips', id)); },
    failSave: () => { failNextSave = true; },
    loseReply: () => { loseNextReply = true; },
    scanReply: (status: number, body: unknown) => { scanReplies.push({ status, body }); },
    logged(store: string, purchased_on: string, paid_pence: number, lines: [string, number, Category?][]) {
      const id = randomUUID();
      history.unshift({ id, completed_at: new Date().toISOString(), total: 0, bought: 0 });
      spends.set(id, { trip_id: id, logged: true, store, purchased_on, paid_pence, adjust_pence: 0, complete: false, revision: 1,
        lines: lines.map(([label, amount_pence, category = 'produce']) => ({ item_id: null, label, variant: '', category, amount_pence, quantity: 1, unit: 'each', saving_pence: 0 })) });
    },
    async connect(context: BrowserContext, who: keyof typeof shoppers = 'alice') {
      const id = shoppers[who];
      await context.addInitScript(userId => {
        if (sessionStorage.getItem('mock-session-seeded')) return;
        const expire = Math.floor(Date.now() / 1000) + 3600;
        const claims = btoa(JSON.stringify({ exp: expire, sub: userId, session_id: userId, role: 'authenticated' }));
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
            const requested: typeof bindingsSeen = payload.config.postgres_changes;
            bindingsSeen.push(...requested);
            const bindings = requested.map((binding, index) => ({ ...binding, id: index + 1 }));
            channel = (table, deletedId) => {
              const ids = bindings.filter(binding => binding.table === table).map(binding => binding.id);
              const change = deletedId
                ? { type: 'DELETE', columns: [{ name: 'id', type: 'uuid' }], old_record: { id: deletedId } }
                : { type: 'UPDATE', columns: [], record: {} };
              send('postgres_changes', { ids, data: { schema: 'public', table, ...change } }, null);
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
        if (url.pathname.endsWith('/household_session')) return reply({ member: who !== 'outsider', remaining_ms: 28_800_000 });
        if (url.pathname.endsWith('/household_context')) return reply(householdContext(id, who !== 'outsider'));
        if (url.pathname.endsWith('/important_dates_settings')) return reply([{ bank_holiday_region: 'england-and-wales' }]);
        if (url.pathname.endsWith('/shopping_snapshot')) {
          snapshotReads++;
          return reply(who === 'outsider'
            ? { member: false, householdId: null, tripId: null, items: [], history: [] }
            : { member: true, ...(householdId && { householdId }), tripId: trip, items: current(), history, suggestions });
        }
        if (who === 'outsider') return reply({ code: '42501', message: 'Not approved' }, 403);
        if (url.pathname.endsWith('/shopping_dictionary_suggest')) {
          const prefix = request.postDataJSON().p_prefix;
          return reply(dictionary.filter(item => item.name.toLowerCase().startsWith(prefix)));
        }
        if (url.pathname.endsWith('/shopping_dictionary_category')) {
          const name = request.postDataJSON().p_name.toLowerCase();
          return reply(dictionary.find(item => item.name.toLowerCase() === name)?.category ?? null);
        }
        if (url.pathname === '/functions/v1/scan-receipt') {
          scanRequests.push(request.postDataJSON());
          const next = scanReplies.shift() ?? { status: 404, body: { code: 'NOT_FOUND', message: 'Requested function was not found' } };
          return reply(next.body, next.status);
        }
        if (url.pathname.endsWith('/shopping_receipt_context')) {
          const store = (request.postDataJSON()?.p_store ?? '').toLowerCase();
          const products = new Map<string, { id: string; name: string; variant: string; category: string }>();
          for (const spend of spends.values()) for (const line of spend.lines) {
            const id = productKey(line.label, line.variant);
            products.set(id, { id, name: line.label, variant: line.variant, category: line.category });
          }
          return reply({ aliases: [...aliases.entries()].filter(([key]) => key.startsWith(`${store}|`)).map(([, alias]) => alias), products: [...products.values()] });
        }
        if (/\/shopping_(spending|trip_spend|save_spend|save_receipt|delete_spend|report|product_prices)$/.test(url.pathname)) {
          const later = /(report|product_prices)$/.test(url.pathname);
          if (!spending || (later && !reports)) return reply({ code: 'PGRST202', message: 'Could not find the function' }, 404);
          const payload = request.postDataJSON() ?? {};
          if (url.pathname.endsWith('/shopping_report')) return reply(report(payload.p_from, payload.p_to));
          if (url.pathname.endsWith('/shopping_product_prices')) {
            const prices = observations().filter(entry => entry.product === payload.p_product).reverse();
            return reply({ product: { id: payload.p_product, name: payload.p_product, variant: '', category: 'produce' }, prices });
          }
          if (url.pathname.endsWith('/shopping_spending')) return reply(spendingSummary());
          if (url.pathname.endsWith('/shopping_trip_spend')) {
            const observed = reports ? observations().filter(entry => entry.trip === payload.p_trip) : [];
            return reply({ lines: (spends.get(payload.p_trip)?.lines ?? []).map(line => {
              const match = observed.find(entry => entry.product === `${line.label.trim().toLowerCase()}|${line.variant.trim().toLowerCase()}` && entry.unit === line.unit);
              return match ? { ...line, unit_pence: match.unit_pence, previous_unit_pence: match.previous_unit_pence, previous_on: match.previous_on } : line;
            }) });
          }
          if (payload.p_import && imports.has(payload.p_import)) return reply(imports.get(payload.p_import));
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
          const revision = (existing?.revision ?? 0) + 1;
          if (payload.p_import) {
            imports.set(payload.p_import, revision);
            for (const line of payload.p_lines as (SpendLine & { receipt_label?: string })[]) {
              if (!line.receipt_label) continue;
              const name = line.item_id ? items.find(item => item.id === line.item_id)!.name : line.label;
              const receipt_key = line.receipt_label.trim().replace(/\s+/g, ' ').toUpperCase();
              const product_id = productKey(name, line.variant);
              const previous = aliases.get(`${payload.p_store.toLowerCase()}|${receipt_key}`);
              aliases.set(`${payload.p_store.toLowerCase()}|${receipt_key}`, { receipt_key, product_id, name, variant: line.variant, category: line.category,
                confirmed: previous?.product_id === product_id ? previous.confirmed + 1 : 1 });
            }
          }
          notify('shopping_trips');
          if (loseNextReply) {
            loseNextReply = false;
            return reply({ code: '', message: 'Connection lost' }, 503);
          }
          return reply(revision);
        }
        if (url.pathname.endsWith('/shopping_items')) {
          const requested = url.searchParams.get('trip_id')?.slice(3);
          return reply(items.filter(item => item.trip_id === requested));
        }
        const payload = request.postDataJSON();
        if (url.pathname.endsWith('/shopping_edit_past_item') || url.pathname.endsWith('/shopping_remove_past_item')) {
          const past = history.find(entry => entry.id === payload.p_trip);
          const item = items.find(entry => entry.trip_id === payload.p_trip && entry.id === payload.p_item);
          if (!past) return reply({ code: 'SL009', message: 'Only items on finished trips can be changed here' }, 400);
          if (!item) return reply({ code: 'SL003', message: 'This item is no longer available' }, 400);
          const spend = spends.get(payload.p_trip);
          const line = spend?.lines.find(entry => entry.item_id === item.id);
          if (url.pathname.endsWith('/shopping_edit_past_item')) {
            if (!payload.p_checked && line) {
              return reply({ code: 'SL009', message: 'This item has a price from the receipt, so it was bought. Remove its price in Edit spending first, or remove the item.' }, 400);
            }
            Object.assign(item, { name: payload.p_name, quantity: payload.p_quantity, variant: payload.p_variant, category: payload.p_category, checked: payload.p_checked });
            if (line) Object.assign(line, { label: payload.p_name, variant: payload.p_variant, category: payload.p_category });
          } else {
            items.splice(items.indexOf(item), 1);
            if (line) line.item_id = null;
          }
          if (line) spend!.revision++;
          const left = items.filter(entry => entry.trip_id === past.id);
          Object.assign(past, { total: left.length, bought: left.filter(entry => entry.checked).length });
          notify('shopping_items');
          return reply(null);
        }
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
          if (!payload.p_confirm_unchecked && !payload.p_carry_over && current().some(item => !item.checked)) {
            return reply({ code: 'SL002', message: 'Unchecked items' }, 400);
          }
          finishCalls.push(Object.keys(payload).sort());
          finish(payload.p_carry_over === true);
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
    await page.getByRole('button', { name: 'Finish with a blank list' }).click();
    await expect(phone.getByText('Your list is empty')).toBeVisible();
    // A blank finish keeps calling the original two-argument function.
    expect(household.finishCalls).toEqual([['p_confirm_unchecked', 'p_trip']]);
    await page.getByRole('button', { name: 'Trip history' }).click();
    await page.getByRole('button', { name: /0 of 1 picked up/ }).click();
    await expect(page.getByText('Skipped', { exact: true })).toBeVisible();
    await expect(page.getByText('Unwaxed')).toBeVisible();
  } finally {
    await other.close();
  }
});

test('subscribes only to its household and refreshes safely on an ID-only delete event', async ({ context, page, browser, baseURL }) => {
  const a = fakeHousehold();
  const b = fakeHousehold();
  a.add('Private fennel', 'produce');
  b.add('Other home apples', 'produce');
  await a.connect(context);
  const other = await browser.newContext();
  try {
    await b.connect(other, 'bob');
    const phone = await other.newPage();
    await Promise.all([page.goto(`./${route}`), phone.goto(`${baseURL}${route}`)]);
    await expect(page.getByText('Shared household list')).toBeVisible();
    await expect(phone.getByText('Shared household list')).toBeVisible();
    for (const home of [a, b]) {
      expect(home.bindingsSeen).toEqual(['shopping_items', 'shopping_trips'].map(table => ({
        event: '*', schema: 'public', table, filter: `household_id=eq.${home.householdId}`,
      })));
    }
    await expect.poll(() => b.snapshotReads).toBeGreaterThanOrEqual(2);
    const previousReads = b.snapshotReads;
    b.notifyDelete(a.current()[0].trip_id);
    await expect.poll(() => b.snapshotReads).toBeGreaterThan(previousReads);
    await expect(phone.getByText('Other home apples')).toBeVisible();
    await expect(phone.getByText('Private fennel')).toHaveCount(0);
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

test('suggests repeat products, skips active matches and fills an editable draft', async ({ context, page }) => {
  const household = fakeHousehold();
  household.suggestions.push(
    { name: 'Crisps', variant: 'Sea salt', quantity: '2 packs', category: 'snacks' },
    { name: 'Crisps', variant: 'Ready salted', quantity: '1 pack', category: 'snacks' },
    { name: 'Cream crackers', variant: '', quantity: '1 box', category: 'snacks' },
  );
  await household.connect(context);
  await page.goto(`./${route}`);
  const name = page.getByLabel('Add something to the list');
  const add = page.getByRole('button', { name: 'Add item', exact: true });
  for (const [product, category] of [['Crisps', 'Snacks'], ['Toilet paper', 'Home Use'], ['Kitchen foil', 'Misc.']]) {
    await name.fill(product);
    if (product === 'Crisps') {
      await page.getByRole('button', { name: 'Quantity, variant & category' }).click();
      await page.getByLabel('Variant', { exact: true }).fill('SEA SALT');
    }
    await add.click();
    await expect(page.getByRole('heading', { name: category, exact: true })).toBeVisible();
  }
  await name.fill('cr');
  const suggestions = page.getByRole('group', { name: 'Product suggestions' });
  await expect(suggestions.getByRole('button')).toHaveText([/Crisps.*Ready salted/, /Cream crackers/]);
  const output = process.env.SHOPPING_SCREENSHOTS;
  if (output) await page.screenshot({ path: join(output, 'shopping-suggestions-categories-phone.png'), fullPage: true, animations: 'disabled' });
  await suggestions.getByRole('button', { name: /Ready salted/ }).click();
  await expect(name).toHaveValue('Crisps');
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveValue('1 pack');
  await expect(page.getByLabel('Variant', { exact: true })).toHaveValue('Ready salted');
  const category = page.getByRole('combobox', { name: 'Category', exact: true });
  await expect(category).toHaveValue('snacks');
  expect(household.current()).toHaveLength(3);
  await name.fill('Kitchen paper');
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveValue('');
  await expect(category).toHaveValue('');
  await expect(page.getByRole('option', { name: 'Automatic: Home Use' })).toBeAttached();
});

test('merges name-only dictionary matches after household history and uses learned automatic categories', async ({ context, page }) => {
  const household = fakeHousehold();
  household.suggestions.push({ name: 'Chocolate drops', variant: 'Dark', quantity: '2 bags', category: 'other' });
  household.dictionary.push(
    { name: 'Chocolate biscuits', category: 'snacks' },
    { name: 'Chocolate drops', category: 'snacks' },
    { name: 'Semolina', category: 'misc' },
  );
  await household.connect(context);
  await page.goto(`./${route}`);
  const name = page.getByLabel('Add something to the list');
  const add = page.getByRole('button', { name: 'Add item', exact: true });
  const suggestions = page.getByRole('group', { name: 'Product suggestions' });
  await name.fill('choc');
  await expect(suggestions.getByRole('button')).toHaveText([/Chocolate drops.*Dark.*2 bags/, /Chocolate biscuits/]);
  await suggestions.getByRole('button', { name: /Chocolate biscuits/ }).click();
  await expect(page.getByLabel('Quantity', { exact: true })).toBeEmpty();
  await expect(page.getByLabel('Variant', { exact: true })).toBeEmpty();
  await add.click();
  await expect(page.getByRole('heading', { name: 'Snacks', exact: true })).toBeVisible();

  await name.fill('Chocolate drops');
  await expect(page.locator('#category option').first()).toHaveText('Automatic: Other aisles');
  await add.click();
  await expect(page.getByRole('heading', { name: 'Other aisles', exact: true })).toBeVisible();

  await name.fill('Semolina');
  await add.click();
  await expect(page.getByRole('heading', { name: 'Misc.', exact: true })).toBeVisible();
});

test('marks unchecked items for review starting with the fourth carry-over', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Kitchen foil', 'misc');
  for (let i = 0; i < 3; i++) household.finish(true);
  await household.connect(context);
  await page.goto(`./${route}`);
  const item = page.getByRole('button', { name: /^Kitchen foil/, pressed: false });
  await expect(item).toBeVisible();
  await expect(item).not.toContainText('Needs review');
  household.finish(true);
  await expect(item).toContainText('Needs review');
  await item.click();
  await expect(page.getByRole('button', { name: 'Kitchen foil', exact: true, pressed: true })).toBeVisible();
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
    await page.getByRole('button', { name: 'Finish with a blank list' }).click();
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
  const household = fakeHousehold({ spending: false, householdId: null });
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
  expect(household.bindingsSeen).toEqual([]);
});

test('reports spending by store and category and shows whether prices went up or down', async ({ context, page }) => {
  const household = fakeHousehold();
  const today = londonDay(new Date());
  household.logged("Sainsbury's", today, 2000, [['Lemons', 130], ['Salmon', 650, 'chilled'], ['Bread', 120, 'other']]);
  household.logged('M&S', today, 900, [['Lemons', 200]]);
  household.logged("Sainsbury's", today, 1500, [['Lemons', 140], ['Bread', 110, 'other']]);
  await household.connect(context);
  await page.goto(`./${route}`);
  await page.getByRole('button', { name: 'Spending' }).click();
  await page.getByRole('button', { name: 'Last 3 months' }).click();
  await expect(page.locator('#report-total')).toHaveText('£44.00');
  await expect(page.getByText('3 shops · average £14.67')).toBeVisible();
  await expect(page.locator('.report-card').nth(1).locator('.bar-label')).toHaveText(["Sainsbury's2 shops", 'M&S1 shop']);
  await expect(page.getByText('Not itemised')).toBeVisible();
  const lemons = page.getByRole('button', { name: /^Lemons/ });
  await expect(lemons).toContainText('£1.40 each');
  await expect(lemons).toContainText('Up 10p on');
  await expect(page.getByRole('button', { name: /^Bread/ })).toContainText('Down 10p on');
  await expect(page.getByRole('button', { name: /^Salmon/ })).toContainText('No comparable purchase');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  const output = process.env.SHOPPING_SCREENSHOTS;
  await lemons.click();
  await expect(page.getByRole('list', { name: 'Price history for Lemons' }).getByRole('listitem')).toHaveCount(3);
  if (output) await page.screenshot({ path: join(output, 'shopping-spending-report-phone.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: 'Trip history' }).click();
  await page.getByRole('button', { name: /Sainsbury's · £15.00/ }).click();
  await expect(page.locator('.trip .price').first()).toContainText('£1.40 · Up 10p on');
  if (output) await page.screenshot({ path: join(output, 'shopping-price-change-history-phone.png'), fullPage: true, animations: 'disabled' });
});

test('explains that reports need their database update', async ({ context, page }) => {
  const household = fakeHousehold({ reports: false });
  household.logged("Sainsbury's", londonDay(new Date()), 2000, [['Lemons', 130]]);
  await household.connect(context);
  await page.goto(`./${route}`);
  await page.getByRole('button', { name: 'Spending' }).click();
  await expect(page.getByText(/migration 009/)).toBeVisible();
  await page.getByRole('button', { name: 'Trip history' }).click();
  await expect(page.locator('.period').first()).toContainText('£20.00');
});

/** A realistic synthetic Sainsbury's receipt photo, with a fake EXIF block carrying a location marker. */
async function syntheticReceipt(browser: import('@playwright/test').Browser) {
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  try {
    const lines = [
      ['JS SEMI SKMD MILK 2PT', '1.65'], ['JS BANANAS LOOSE', ''], ['0.810 kg @ £0.90/kg', '0.73'],
      ['JS CHKN BRST FILLETS 640G', '5.75'], ['NECTAR PRICE SAVING', '-1.25'], ['HEINZ BAKED BNZ 4X415G', '4.00'],
      ['TULIPS 10 STEM', '4.00'], ['JS SEMI SKMD MILK 2PT', '1.65'], ['CARRIER BAG', '0.10'],
    ];
    await page.setContent(`<div id="receipt" style="width:360px;padding:24px;background:#fbfaf5;font:15px/1.5 'Courier New',monospace;color:#222">
      <div style="text-align:center;font-weight:bold">Sainsbury's</div><div style="text-align:center">Sainsbury's Supermarkets Ltd<br>28/12/2026 17:42</div><br>
      ${lines.map(([label, price]) => `<div style="display:flex;justify-content:space-between"><span>${label}</span><span>${price}</span></div>`).join('')}
      <br><div>MEAL DEAL SAVING -0.50</div><div style="display:flex;justify-content:space-between;font-weight:bold"><span>BALANCE DUE</span><span>16.12</span></div>
      <div>NECTAR CARD ************1234</div><div>VISA DEBIT ************5678</div></div>`);
    const jpeg = await page.locator('#receipt').screenshot({ type: 'jpeg', quality: 90 });
    const marker = Buffer.from('Exif\0\0MM\0*\0\0\0\x08\0\0GPS-SECRET-51.5074N-0.1278W', 'binary');
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (marker.length + 2) >> 8, (marker.length + 2) & 0xff]), marker]);
    return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
  } finally {
    await page.close();
  }
}

const scanned = {
  store: "SAINSBURY'S SUPERMARKETS LTD", date: '2026-12-28', total_pence: 1612,
  items: [
    { label: 'JS SEMI SKMD MILK 2PT', quantity: 1, unit: 'each', amount_pence: 165, saving_pence: 0, uncertain: false },
    { label: 'JS BANANAS LOOSE', quantity: 0.81, unit: 'kg', amount_pence: 73, saving_pence: 0, uncertain: false },
    { label: 'JS CHKN BRST FILLETS 640G', quantity: 1, unit: 'each', amount_pence: 450, saving_pence: 125, uncertain: false },
    { label: 'HEINZ BAKED BNZ 4X415G', quantity: 1, unit: 'each', amount_pence: 400, saving_pence: 0, uncertain: false },
    { label: 'TULIPS 10 STEM', quantity: 1, unit: 'each', amount_pence: 400, saving_pence: 0, uncertain: true },
    { label: 'JS SEMI SKMD MILK 2PT', quantity: 1, unit: 'each', amount_pence: 165, saving_pence: 0, uncertain: false },
    { label: 'CARRIER BAG', quantity: 1, unit: 'each', amount_pence: 10, saving_pence: 0, uncertain: false },
  ],
  adjustments: [{ label: 'MEAL DEAL SAVING', kind: 'multibuy', amount_pence: 50, already_in_item_prices: false }],
};

test('scans a receipt, sends only a cleaned photo, and saves the reviewed prices once', async ({ context, page, browser }) => {
  const household = fakeHousehold();
  household.add('Milk', 'other', '2', 'Semi skimmed 2 pints', true);
  household.add('Bananas', 'produce', '6', '', true);
  household.add('Chicken breast', 'chilled', '', '', true);
  household.add('Baked beans', 'other', '', '4 pack', true);
  const photo = await syntheticReceipt(browser);
  const output = process.env.SHOPPING_SCREENSHOTS;
  await household.connect(context);
  await page.goto(`./${route}`);
  await page.getByRole('button', { name: 'Finish shopping' }).click();
  await page.getByRole('button', { name: 'Add what you paid' }).click();
  const sheet = page.getByRole('dialog', { name: 'Add spending' });
  await sheet.getByRole('textbox', { name: 'Total paid' }).fill('9.99');

  // Before the function is deployed, scanning explains itself and typing still works.
  let chooser = page.waitForEvent('filechooser');
  await sheet.getByRole('button', { name: 'Scan receipt' }).click();
  await (await chooser).setFiles({ name: 'receipt.jpg', mimeType: 'image/jpeg', buffer: photo });
  const scan = page.getByRole('dialog', { name: 'Scan receipt' });
  await scan.getByRole('button', { name: 'Read receipt' }).click();
  await expect(scan.getByRole('alert')).toContainText('isn’t set up yet');
  await scan.getByRole('button', { name: 'Type it instead' }).click();
  await expect(scan).toBeHidden();
  await expect(sheet.getByRole('textbox', { name: 'Total paid' })).toHaveValue('9.99');

  household.scanReply(200, { receipt: scanned, scans_left: 18 });
  chooser = page.waitForEvent('filechooser');
  await sheet.getByRole('button', { name: 'Scan receipt' }).click();
  await (await chooser).setFiles({ name: 'receipt.jpg', mimeType: 'image/jpeg', buffer: photo });
  await scan.getByRole('button', { name: 'Cover an area' }).click();
  const canvas = scan.getByRole('img', { name: 'Receipt photo 1' });
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.86);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.97, { steps: 4 });
  await page.mouse.up();
  await expect(scan.getByRole('button', { name: 'Undo cover' })).toBeVisible();
  await scan.getByText('What’s sent to Google').click();
  if (output) await page.screenshot({ path: join(output, 'shopping-scan-capture-phone.png'), animations: 'disabled' });
  await scan.getByRole('button', { name: 'Read receipt' }).click();

  const review = page.getByRole('dialog', { name: 'Check the receipt' });
  await expect(review.getByText('18 scans left today', { exact: false })).toBeVisible();
  const sent = household.scanRequests.at(-1)!;
  expect(Object.keys(sent)).toEqual(['images']);
  expect(sent.images.map(image => image.mime_type)).toEqual(['image/jpeg']);
  const bytes = Buffer.from(sent.images[0].data, 'base64');
  expect(bytes.subarray(0, 2).toString('hex')).toBe('ffd8');
  expect(bytes.includes('GPS-SECRET')).toBe(false);
  expect(bytes.includes('Exif')).toBe(false);

  await expect(review.getByRole('combobox', { name: 'Store' })).toHaveValue("Sainsbury's");
  await expect(review.getByLabel('Receipt date')).toHaveValue('2026-12-28');
  await expect(review.getByRole('textbox', { name: 'Total paid' })).toHaveValue('16.12');
  // Unmatched lines come first, then lines to check, then matched ones.
  await expect(review.locator('.scan-row .receipt-text')).toHaveText([
    'TULIPS 10 STEM', 'CARRIER BAG', 'JS CHKN BRST FILLETS 640G', 'HEINZ BAKED BNZ 4X415G',
    'JS SEMI SKMD MILK 2PT', 'JS BANANAS LOOSE', 'JS SEMI SKMD MILK 2PT']);
  await expect(review.locator('.scan-row').nth(0)).toContainText('Not matched');
  await expect(review.locator('.scan-row').nth(0)).toContainText('Hard to read');
  await expect(review.locator('.scan-row').nth(4)).toContainText('Matched');
  await expect(review.getByRole('combobox', { name: 'What is JS BANANAS LOOSE?' })).toHaveValue(/^item:/);
  await expect(review.locator('#scan-totals')).toHaveText('Lines £16.63 · discounts −£0.50 = £16.13. Paid £16.12: £0.01 more than paid.');
  if (output) await page.screenshot({ path: join(output, 'shopping-scan-review-phone.png'), fullPage: true, animations: 'disabled' });

  await review.getByRole('button', { name: 'Save receipt' }).click();
  await expect(review.getByRole('alert')).toContainText('Choose what 4 highlighted lines are');
  await review.locator('.scan-row').nth(2).getByRole('button', { name: 'Chicken breast' }).click();
  await review.locator('.scan-row').nth(3).getByRole('button', { name: 'Baked beans · 4 pack' }).click();
  await review.getByRole('button', { name: 'Add all unmatched lines as new items' }).click();
  await expect(review.getByLabel('Name')).toHaveCount(2);
  await review.getByLabel('Name').first().fill('Tulips');
  await review.getByRole('combobox', { name: 'What is CARRIER BAG?' }).selectOption('fee');
  await review.getByRole('textbox', { name: 'Amount for JS SEMI SKMD MILK 2PT' }).last().fill('1.64');
  await expect(review.locator('#scan-totals')).toHaveText('Lines £16.52 · discounts −£0.40 = £16.12. Matches the receipt total of £16.12.');
  await review.locator('#scan-totals').scrollIntoViewIfNeeded();
  if (output) await page.screenshot({ path: join(output, 'shopping-scan-reviewed-phone.png'), animations: 'disabled' });

  // The first save reaches the server but its reply is lost; the retry must not record it twice.
  household.loseReply();
  await review.getByRole('button', { name: 'Save receipt' }).click();
  await expect(review.getByRole('alert')).toContainText('Your entries are kept');
  await review.getByRole('button', { name: 'Save receipt' }).click();
  await expect(page.getByText('Receipt saved.')).toBeVisible();
  await expect(review).toBeHidden();
  await expect(sheet).toBeHidden();
  expect(household.imports.size).toBe(1);
  const [saved] = household.spends.values();
  expect([saved.store, saved.purchased_on, saved.paid_pence, saved.adjust_pence, saved.revision, saved.complete])
    .toEqual(["Sainsbury's", '2026-12-28', 1612, -40, 1, true]);
  expect(saved.lines.map(line => [line.label, line.amount_pence, Number(line.quantity), line.unit, line.saving_pence])).toEqual([
    ['Tulips', 400, 1, 'each', 0], ['Chicken breast', 450, 1, 'each', 125], ['Baked beans', 400, 1, 'each', 0],
    ['Milk', 329, 2, 'each', 0], ['Bananas', 73, 0.81, 'kg', 0]]);
  expect([...household.aliases.values()].map(alias => [alias.receipt_key, alias.name]).sort()).toEqual([
    ['HEINZ BAKED BNZ 4X415G', 'Baked beans'], ['JS BANANAS LOOSE', 'Bananas'], ['JS CHKN BRST FILLETS 640G', 'Chicken breast'],
    ['JS SEMI SKMD MILK 2PT', 'Milk'], ['TULIPS 10 STEM', 'Tulips']]);
  await page.getByRole('button', { name: 'Trip history' }).click();
  await expect(page.getByText("Sainsbury's · £16.12")).toBeVisible();

  // Scanning again learns from the confirmed review: the corrected lines are now preselected.
  await page.getByRole('button', { name: /Sainsbury's · £16.12/ }).click();
  await page.getByRole('button', { name: 'Edit spending' }).click();
  // A misread year would put the shop outside this week's and month's totals, so the review flags old dates.
  household.scanReply(200, { receipt: { ...scanned, date: '2025-12-30' }, scans_left: 17 });
  chooser = page.waitForEvent('filechooser');
  await page.getByRole('dialog', { name: 'Edit spending' }).getByRole('button', { name: 'Scan receipt' }).click();
  await (await chooser).setFiles({ name: 'receipt.jpg', mimeType: 'image/jpeg', buffer: photo });
  await scan.getByRole('button', { name: 'Read receipt' }).click();
  await expect(review.getByText('This trip already has 5 item prices. Saving the receipt replaces them.')).toBeVisible();
  const dateNote = review.locator('#scan-date-note');
  await expect(dateNote).toHaveText('Dated 30 Dec 2025, more than two weeks ago, so it won’t count in this week’s totals or this month’s. Check it matches the receipt.');
  await review.getByLabel('Receipt date').fill(londonDay(new Date()));
  await expect(dateNote).toBeHidden();
  await expect(review.getByRole('combobox', { name: 'What is JS CHKN BRST FILLETS 640G?' })).toHaveValue(/^item:/);
  await expect(review.getByRole('combobox', { name: 'What is TULIPS 10 STEM?' })).toHaveValue(/^product:/);
  await expect(review.locator('.scan-row[data-state=low], .scan-row[data-state=medium]')).toHaveCount(1);
  await review.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit spending' })).toBeVisible();
});

test('carries unbought items over to the next list on both phones while history keeps them', async ({ context, page, browser, baseURL }) => {
  const household = fakeHousehold();
  household.add('Lemons', 'produce', '2', 'Unwaxed', true);
  household.add('Salmon fillets', 'chilled', '2', 'Skin-on');
  household.add('Basmati rice', 'other', '1 kg');
  household.add('Coriander', 'produce', '', 'Bunch');
  await household.connect(context);
  const other = await browser.newContext();
  try {
    await household.connect(other, 'bob');
    const phone = await other.newPage();
    await Promise.all([page.goto(`./${route}`), phone.goto(`${baseURL}${route}`)]);
    await expect(phone.getByText('Shared household list')).toBeVisible();
    await phone.getByRole('button', { name: /Coriander Bunch/ }).click();
    await expect(page.getByRole('button', { name: /Coriander Bunch/ })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Finish shopping' }).click();
    const dialog = page.getByRole('dialog', { name: 'Finish this trip?' });
    await expect(dialog).toContainText('2 items are still unchecked.');
    const carry = dialog.getByRole('button', { name: 'Finish and carry over 2 items' });
    await expect(carry).toBeFocused();
    await expect(dialog.getByRole('button', { name: 'Finish with a blank list' })).toBeVisible();
    const output = process.env.SHOPPING_SCREENSHOTS;
    if (output) await page.screenshot({ path: join(output, 'shopping-finish-carry-over-phone.png'), animations: 'disabled' });
    await carry.click();
    await expect(page.getByText('Trip saved. 2 unbought items are on your next list.')).toBeVisible();
    expect(household.finishCalls).toEqual([['p_carry_over', 'p_confirm_unchecked', 'p_trip']]);
    for (const device of [page, phone]) {
      await expect(device.getByRole('button', { name: /Salmon fillets Skin-on 2/ })).toHaveAttribute('aria-pressed', 'false');
      await expect(device.getByRole('button', { name: /Basmati rice 1 kg/ })).toHaveAttribute('aria-pressed', 'false');
      await expect(device.getByRole('button', { name: /Lemons/ })).toHaveCount(0);
      await expect(device.getByRole('button', { name: /Coriander/ })).toHaveCount(0);
    }
    await expect(phone.getByRole('heading', { name: 'Meat & fish' })).toBeVisible();
    if (output) await page.screenshot({ path: join(output, 'shopping-after-carry-over-phone.png'), animations: 'disabled' });
    await phone.getByRole('button', { name: 'Trip history' }).click();
    await phone.getByRole('button', { name: /2 of 4 picked up/ }).click();
    await expect(phone.getByText('Skipped', { exact: true })).toHaveCount(2);
  } finally {
    await other.close();
  }
});

test('fixes a duplicate and an item that wasn’t bought on a finished trip, keeping its prices', async ({ context, page, browser, baseURL }) => {
  const household = fakeHousehold();
  household.add('Carrot', 'produce', '', '', true);
  household.add('Carrots', 'produce', '', '', true);
  household.add('Spinach', 'produce', '', 'Baby', true);
  const trip = household.current()[0].trip_id;
  const carrots = household.current()[1].id;
  household.finish();
  household.spends.set(trip, { trip_id: trip, logged: false, store: "Sainsbury's", purchased_on: londonDay(new Date()), paid_pence: 250,
    adjust_pence: 0, complete: false, revision: 1,
    lines: [{ item_id: carrots, label: 'Carrots', variant: '', category: 'produce', amount_pence: 60, quantity: 1, unit: 'each', saving_pence: 0 }] });
  await household.connect(context);
  const other = await browser.newContext();
  const output = process.env.SHOPPING_SCREENSHOTS;
  try {
    await household.connect(other, 'bob');
    const phone = await other.newPage();
    await Promise.all([page.goto(`./${route}`), phone.goto(`${baseURL}${route}`)]);
    for (const device of [page, phone]) await device.getByRole('button', { name: 'Trip history' }).click();
    await page.getByRole('button', { name: /3 of 3 picked up/ }).click();

    await page.getByRole('button', { name: 'Edit Carrot on this trip' }).click();
    const sheet = page.getByRole('dialog', { name: /item on this trip|from this trip/ });
    await sheet.getByRole('button', { name: 'Remove from this trip' }).click();
    await expect(sheet).toContainText('Remove Carrot from this trip?');
    await sheet.getByRole('button', { name: 'Remove item' }).click();
    await expect(page.getByText('Carrot removed from that trip.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit Carrot on this trip' })).toHaveCount(0);
    await expect(phone.getByRole('button', { name: /2 of 2 picked up/ })).toBeVisible();

    await page.getByRole('button', { name: 'Edit Spinach on this trip' }).click();
    await expect(sheet.getByLabel('Variant')).toHaveValue('Baby');
    await sheet.getByText('Not bought', { exact: true }).click();
    if (output) await page.screenshot({ path: join(output, 'shopping-edit-past-item-phone.png'), animations: 'disabled' });
    await sheet.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('button', { name: /1 of 2 picked up/ })).toBeVisible();
    await expect(page.getByText('Skipped', { exact: true })).toHaveCount(1);
    await expect(phone.getByRole('button', { name: /1 of 2 picked up/ })).toBeVisible();

    // A priced item can't be marked not bought; renaming keeps its price.
    await page.getByRole('button', { name: 'Edit Carrots on this trip' }).click();
    await expect(sheet).toContainText('This item has a price from the receipt');
    await sheet.getByText('Not bought', { exact: true }).click();
    await sheet.getByRole('button', { name: 'Save changes' }).click();
    await expect(sheet.getByRole('alert')).toContainText('so it was bought');
    await sheet.getByText('Bought', { exact: true }).click();
    await sheet.getByLabel('Variant').fill('Loose');
    await sheet.getByRole('button', { name: 'Save changes' }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByText('Loose')).toBeVisible();
    await expect(page.getByText('£0.60', { exact: true })).toBeVisible();
    expect(household.spends.get(trip)!.lines[0]).toMatchObject({ item_id: carrots, label: 'Carrots', variant: 'Loose', amount_pence: 60 });
    if (output) await page.screenshot({ path: join(output, 'shopping-past-trip-fixed-phone.png'), animations: 'disabled' });
  } finally {
    await other.close();
  }
});
import { householdContext } from '../../../hub/tests/mock-household';
