import { devices, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { join } from 'node:path';

const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const alice = '00000000-0000-4000-8000-000000000001';
const outsider = '00000000-0000-4000-8000-000000000003';
const output = process.env.HUB_SCREENSHOTS;

function session(userId: string, id = userId) {
  const expire = Math.floor(Date.now() / 1000) + 3600 * 24 * 365;
  const claims = Buffer.from(JSON.stringify({ exp: expire, sub: userId, session_id: id, role: 'authenticated' })).toString('base64url');
  return JSON.stringify({
    access_token: `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${claims}.stub`,
    token_type: 'bearer', refresh_token: 'stub', expires_at: expire, expires_in: 3600,
    user: { id: userId, email: 'alice@example.com', app_metadata: {}, user_metadata: {}, aud: 'authenticated' },
  });
}

/** Seeds localStorage once per test, before Home Hub starts. */
async function seed(context: BrowserContext, entries: Record<string, string>) {
  await context.addInitScript(values => {
    if (sessionStorage.getItem('seeded')) return;
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
    sessionStorage.setItem('seeded', 'true');
  }, entries);
}

async function backend(context: BrowserContext, member = true, remaining: number | null = 28_800_000) {
  const calls: string[] = [];
  const state = { member, remaining, logoutFails: false, logoutScopes: [] as string[] };
  await context.routeWebSocket('wss://hub-test.invalid/**', socket => {
    socket.onMessage(message => {
      const [joinRef, ref, topic, event, payload] = JSON.parse(String(message));
      const response = event === 'phx_join'
        ? { postgres_changes: payload.config.postgres_changes.map((binding: object, index: number) => ({ ...binding, id: index + 1 })) }
        : {};
      socket.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response }]));
    });
  });
  await context.route('https://hub-test.invalid/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const reply = (json: unknown) => route.fulfill({ json, headers });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname === '/auth/v1/logout') {
      state.logoutScopes.push(url.searchParams.get('scope')!);
      if (state.logoutFails) return route.fulfill({ status: 500, json: { message: 'Unavailable' }, headers });
      return route.fulfill({ status: 204, headers });
    }
    const rpc = url.pathname.split('/').pop()!;
    calls.push(rpc);
    if (rpc === 'household_is_member') return reply(member);
    if (rpc === 'household_session') return reply({ member: state.member, remaining_ms: state.remaining });
    if (rpc === 'todo_snapshot') {
      return reply({ member, me: alice, tasks: [], history: [], people: [{ id: alice, name: 'Alice Example' }] });
    }
    if (rpc === 'shopping_snapshot') return reply({
      member, householdId: member ? '20000000-0000-4000-8000-000000000001' : null,
      tripId: '10000000-0000-4000-8000-000000000001', items: [], history: [],
    });
    if (url.pathname === '/auth/v1/user') return reply({ id: alice, email: 'alice@example.com', aud: 'authenticated' });
    return route.fulfill({ status: 500, json: { message: `Unexpected test request ${url.pathname}` }, headers });
  });
  return { calls, state };
}

const openMenu = (page: Page) => page.getByRole('button', { name: 'Open menu' }).click();
const heading = (page: Page) => page.locator('#hub-title');

test('opens on a main menu and switches modules from the slide-out menu', async ({ context, page }) => {
  await backend(context);
  await seed(context, { 'home-hub-auth': session(alice) });
  await page.goto('./');
  await expect(heading(page)).toHaveText('Home Hub');
  const tiles = page.locator('.tile:visible');
  await expect(tiles).toHaveText([/Shopping List Pal/, /To Do/, /Home Bills/, /Contacts & Trades/, /Important Dates/, /Meal Planner/]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  if (output) await page.screenshot({ path: join(output, 'hub-main-menu-phone.png'), animations: 'disabled' });

  await page.getByRole('link', { name: /To Do/ }).click();
  await expect(page).toHaveURL(/#\/todo$/);
  await expect(heading(page)).toHaveText('To Do');
  await expect(page.getByText('Up to date')).toBeVisible();
  await expect(page).toHaveTitle('To Do · Home Hub');
  if (output) await page.screenshot({ path: join(output, 'hub-todo-phone.png'), animations: 'disabled' });

  await openMenu(page);
  const menu = page.getByRole('dialog', { name: 'Home Hub' });
  await expect(menu.getByRole('link')).toHaveText(['Main menu', 'Shopping List Pal', 'To Do', 'Home Bills', 'Contacts & Trades', 'Important Dates', 'Meal Planner']);
  await expect(menu.getByRole('link', { name: 'To Do' })).toHaveAttribute('aria-current', 'page');
  await expect(menu.getByText('Signed in as alice@example.com')).toBeVisible();
  await menu.locator('summary').click();
  await expect(menu.getByRole('combobox', { name: 'Theme' })).toBeVisible();
  await expect(menu.getByRole('button', { name: 'Sign out' })).toBeVisible();
  if (output) await page.screenshot({ path: join(output, 'hub-menu-open-phone.png'), animations: 'disabled' });

  await menu.getByRole('link', { name: 'Shopping List Pal' }).click();
  await expect(menu).toBeHidden();
  await expect(heading(page)).toHaveText('Shopping List Pal');
  await expect(page.getByText('Shared household list')).toBeVisible();
  await expect(page.locator('#todo')).toHaveCount(0);
  if (output) await page.screenshot({ path: join(output, 'hub-shopping-phone.png'), animations: 'disabled' });

  await openMenu(page);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await openMenu(page);
  await menu.getByRole('link', { name: 'Main menu' }).click();
  await expect(heading(page)).toHaveText('Home Hub');
  await expect(tiles).toHaveCount(6);
  await page.goBack();
  await expect(heading(page)).toHaveText('Shopping List Pal');
});

test('signs in once with Google for every module and returns to the chosen module', async ({ context, page }) => {
  await backend(context);
  let authorize: URL | undefined;
  await context.route('https://hub-test.invalid/auth/v1/authorize**', route => {
    authorize = new URL(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<p>Google</p>' });
  });
  await page.goto('./#/todo');
  await expect(heading(page)).toHaveText('To Do');
  await expect(page.locator('.tile:visible')).toHaveCount(0);
  await openMenu(page);
  await expect(page.getByRole('dialog').getByRole('link')).toHaveText(['Main menu']);
  await page.getByRole('button', { name: 'Close menu' }).click();
  if (output) await page.screenshot({ path: join(output, 'hub-sign-in-phone.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect.poll(() => authorize?.searchParams.get('provider')).toBe('google');
  expect(authorize!.searchParams.get('redirect_to')).toBe('http://localhost:4173/home-improvement/');

  await page.goto('./?error=access_denied');
  await expect(page).toHaveURL(/#\/todo$/);
  await expect(page.getByText('Google sign-in wasn’t completed')).toBeVisible();
});

test('keeps an unapproved account out of every module', async ({ context, page }) => {
  const { calls } = await backend(context, false);
  await seed(context, { 'home-hub-auth': session(outsider) });
  await page.goto('./#/shopping-list-pal');
  await expect(page.getByText(/hasn’t been approved for the household/)).toBeVisible();
  await expect(page.locator('.tile:visible')).toHaveCount(0);
  expect(calls).not.toContain('shopping_snapshot');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
});

test('moves old app links, sign-ins and themes into Home Hub', async ({ context, page }) => {
  await backend(context);
  await seed(context, { 'todo-auth': session(alice), 'shopping-list-pal:theme': 'dark', 'todo:last-account': alice });
  await page.goto('/home-improvement/todo/');
  await expect(page).toHaveURL('http://localhost:4173/home-improvement/#/todo');
  await expect(heading(page)).toHaveText('To Do');
  await expect(page.getByRole('heading', { name: 'Household tasks' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => [localStorage.getItem('todo-auth'), !!localStorage.getItem('home-hub-auth')])).toEqual([null, true]);

  await page.goto('/home-improvement/shopping-list-pal/');
  await expect(page).toHaveURL('http://localhost:4173/home-improvement/#/shopping-list-pal');
  await expect(heading(page)).toHaveText('Shopping List Pal');

  // Signing out must not bring back the adopted session on the next visit.
  await openMenu(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await page.goto('/home-improvement/todo/');
  await expect(heading(page)).toHaveText('To Do');
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
});

test('retires the service workers the old app addresses installed', async ({ page }) => {
  await page.goto('./');
  const oldScope = 'http://localhost:4173/home-improvement/todo/';
  await page.evaluate(async scope => {
    await (await caches.open(`workbox-precache-v2-${scope}`)).put('old.html', new Response('old'));
    await (await caches.open('unrelated-cache')).put('keep.html', new Response('keep'));
    await navigator.serviceWorker.register('./todo/sw.js', { scope: './todo/' });
  }, oldScope);
  await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(registration => registration.scope)))
    .not.toContain(oldScope);
  expect(await page.evaluate(() => caches.keys())).toEqual(expect.not.arrayContaining([`workbox-precache-v2-${oldScope}`]));
  expect(await page.evaluate(() => caches.keys())).toContain('unrelated-cache');
});

test('installs as one app and opens modules offline', async ({ context, page }) => {
  await backend(context);
  await seed(context, { 'home-hub-auth': session(alice) });
  await page.goto('./');
  await expect(page.locator('.tile:visible')).toHaveCount(6);
  const installation = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const manifest = await fetch(document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href).then(response => response.json());
    return { scope: registration.scope, display: manifest.display, name: manifest.name, start: manifest.start_url, icons: manifest.icons.length };
  });
  expect(installation).toEqual({ scope: 'http://localhost:4173/home-improvement/', display: 'standalone', name: 'Home Hub', start: './', icons: 2 });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.tile:visible')).toHaveCount(6);
  await page.getByRole('link', { name: /Shopping List Pal/ }).click();
  await expect(page.locator('#gate-message')).toHaveText(/Offline/);
  await page.goto('/home-improvement/todo/');
  await expect(heading(page)).toHaveText('To Do');
});

test('checks membership again on startup and foreground even with a saved approval', async ({ context, page }) => {
  const { state } = await backend(context);
  await seed(context, { 'home-hub-auth': session(alice) });
  await page.goto('./');
  await expect(page.locator('.tile:visible')).toHaveCount(6);
  state.member = false;
  await page.reload();
  await expect(page.getByText(/hasn’t been approved for the household/)).toBeVisible();
  state.member = true;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.tile:visible')).toHaveCount(6);
  state.member = false;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText(/hasn’t been approved for the household/)).toBeVisible();
  await expect(page.locator('.tile:visible')).toHaveCount(0);
});

test('locks at eight hours offline and revokes the same session on reconnect without clearing queued changes', async ({ context, page }) => {
  const { state } = await backend(context);
  const auth = session(alice);
  const queueKey = `todo:lists:${alice}`;
  const queue = JSON.stringify({ snapshot: { member: true, me: alice, tasks: [], history: [], people: [] }, toggles: [{ task: 'gone', done: true }] });
  await seed(context, { 'home-hub-auth': auth, [queueKey]: queue });
  await page.clock.install();
  await page.goto('./');
  await expect(page.locator('.tile:visible')).toHaveCount(6);
  await context.setOffline(true);
  await page.clock.fastForward(28_799_000);
  await expect(page.locator('.tile:visible')).toHaveCount(6);
  await page.clock.fastForward(1_000);
  await expect(page.getByText(/Reconnect or retry to finish signing out/)).toBeVisible();
  expect(state.logoutScopes).toEqual([]);
  state.remaining = 0;
  state.logoutFails = true;
  await context.setOffline(false);
  await expect.poll(() => state.logoutScopes).toEqual(['local']);
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeHidden();
  state.logoutFails = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  expect(state.logoutScopes.every(scope => scope === 'local')).toBe(true);
  expect(await page.evaluate(key => [localStorage.getItem('home-hub-auth'), localStorage.getItem(key)], queueKey)).toEqual([null, queue]);
});

test('an expired session cannot open a module even with a newly refreshed access token', async ({ context, page }) => {
  const { calls, state } = await backend(context, true, 0);
  await seed(context, { 'home-hub-auth': session(alice) });
  await page.goto('./#/todo');
  await expect(page.getByText(/Your eight-hour session ended. Sign in with Google/)).toBeVisible();
  expect(calls).not.toContain('todo_snapshot');
  expect(state.logoutScopes).toContain('local');
});

test('installs a new worker without interrupting a module and applies it without signing out', async ({ context, page, baseURL }) => {
  let deployed = false;
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url!, baseURL);
      const upstream = await fetch(url);
      let body = Buffer.from(await upstream.arrayBuffer());
      if (deployed && url.pathname.endsWith('/sw.js')) {
        body = Buffer.from(body.toString().replace(/(url:"index\.html",revision:")[^"]+/, '$1second-deploy'));
      } else if (deployed && url.pathname.endsWith('/index.html')) {
        body = Buffer.from(body.toString().replace('<title>Home Hub</title>', '<title>Home Hub</title><meta name="test-deploy" content="2">'));
      }
      response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream' });
      response.end(body);
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
  await new Promise<void>(resolve => server.listen(0, resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test update server has no TCP port');
    const { state } = await backend(context);
    const queueKey = `todo:lists:${alice}`;
    const queue = JSON.stringify({ snapshot: { member: true, me: alice, tasks: [], history: [], people: [] }, toggles: [{ task: 'gone', done: true }] });
    const auth = session(alice);
    await seed(context, { 'home-hub-auth': auth, [queueKey]: queue });
    await page.goto(`http://localhost:${address.port}/home-improvement/#/shopping-list-pal`);
    await expect(page.getByText('Shared household list')).toBeVisible();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.locator('#hub-module').evaluate(root => {
      const input = document.createElement('input');
      input.id = 'unsaved-test';
      input.value = 'unsaved text';
      root.append(input);
    });
    deployed = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByText(/Finish your work/)).toBeVisible();
    await expect(page.locator('#unsaved-test')).toHaveValue('unsaved text');
    await expect(page.getByRole('button', { name: 'Update now' })).toBeHidden();
    await openMenu(page);
    await page.getByRole('button', { name: 'Check for updates' }).click();
    await expect(page.getByText('Update ready. Close the menu to see it.')).toBeVisible();
    await page.getByRole('link', { name: 'Main menu' }).click();

    const apply = page.getByRole('button', { name: 'Update now' });
    await expect(apply).toBeVisible();
    if (output) await page.screenshot({ path: join(output, 'hub-update-phone.png'), animations: 'disabled' });
    await apply.click();
    await expect(page.locator('meta[name="test-deploy"]')).toHaveAttribute('content', '2');
    await expect(page.locator('.tile:visible')).toHaveCount(6);
    expect(state.logoutScopes).toEqual([]);
    expect(await page.evaluate(key => [localStorage.getItem('home-hub-auth'), localStorage.getItem(key)], queueKey)).toEqual([auth, queue]);
  } finally {
    const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    server.closeAllConnections();
    await closed;
  }
});

test('warns before sign-out discards changes any module saved offline', async ({ context, page }) => {
  await backend(context);
  await seed(context, {
    'home-hub-auth': session(alice),
    [`todo:lists:${alice}`]: JSON.stringify({ snapshot: { member: true, me: alice, tasks: [], history: [], people: [] }, toggles: [{ task: 'gone', done: true, at: new Date().toISOString() }] }),
  });
  await page.goto('./');
  await expect(page.locator('.tile:visible')).toHaveCount(6);
  await openMenu(page);
  let message = '';
  page.once('dialog', dialog => { message = dialog.message(); void dialog.dismiss(); });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect.poll(() => message).toBe('Sign out and discard a change that hasn’t synced?');
  await expect(page.getByRole('dialog', { name: 'Home Hub' })).toBeVisible();
  page.once('dialog', dialog => void dialog.accept());
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expect.poll(() => page.evaluate(user => localStorage.getItem(`todo:lists:${user}`), alice)).toBeNull();
});

test('offers browser full screen on Android and only the install hint on iPhone', async ({ page, browser, baseURL }) => {
  await page.goto('./');
  await openMenu(page);
  await page.locator('#hub-menu summary').click();
  await expect(page.getByText(/Add to Home Screen/)).toBeHidden();
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.getByRole('button', { name: 'Exit full screen' }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);

  const iphone = await browser.newContext(devices['iPhone 13']);
  try {
    await iphone.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { get: () => sessionStorage.getItem('test-installed') === 'true' });
    });
    const phone = await iphone.newPage();
    await phone.goto(baseURL!);
    await openMenu(phone);
    await phone.locator('#hub-menu summary').click();
    await expect(phone.getByRole('button', { name: 'Full screen', exact: true })).toBeHidden();
    await expect(phone.getByText('Share → Add to Home Screen')).toBeVisible();
    await phone.evaluate(() => sessionStorage.setItem('test-installed', 'true'));
    await phone.reload();
    await openMenu(phone);
    await phone.locator('#hub-menu summary').click();
    await expect(phone.getByText(/Add to Home Screen/)).toBeHidden();
    await expect(phone.getByRole('button', { name: 'Full screen', exact: true })).toBeHidden();
  } finally {
    await iphone.close();
  }
});
