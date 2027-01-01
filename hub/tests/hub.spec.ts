import { devices, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { householdContext, ourHome } from './mock-household';

const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const alice = '00000000-0000-4000-8000-000000000001';
const outsider = '00000000-0000-4000-8000-000000000003';
const output = process.env.HUB_SCREENSHOTS;
const householdsOutput = process.env.HOUSEHOLDS_SCREENSHOTS;
const code = 'eXample_Invite-Link123456789012345678901234';
const orchard = { id: '00000000-0000-4000-8000-000000000012', name: 'The Orchard' };
const createdAt = '2026-01-01T09:00:00Z';
const expiresAt = '2026-01-08T09:00:00Z';

async function householdPhoto(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  if (householdsOutput) await page.screenshot({ path: join(householdsOutput, name), animations: 'disabled', fullPage: true });
}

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
  const state = { member, remaining, logoutFails: false, logoutScopes: [] as string[], bankHolidays: 'england-and-wales' as string | null };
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
    if (rpc === 'important_dates_settings') {
      if (request.method() === 'PATCH') {
        expect(url.searchParams.get('household_id')).toBe(`eq.${ourHome}`);
        state.bankHolidays = request.postDataJSON().bank_holiday_region;
      }
      return reply([{ bank_holiday_region: state.bankHolidays }]);
    }
    if (rpc === 'household_session') return reply({ member: state.member, remaining_ms: state.remaining });
    if (rpc === 'household_context') {
      const jwt = request.headers().authorization.split('.')[1];
      return reply(householdContext(JSON.parse(Buffer.from(jwt, 'base64url').toString()).sub, state.member));
    }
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

test('keeps the owner invite through Google sign-in and creates a household with a preferred name', async ({ context, page }) => {
  const { state } = await backend(context, false);
  let household: typeof orchard | null = null;
  let args: unknown;
  await context.route('https://hub-test.invalid/auth/v1/authorize**', route => route.fulfill({ contentType: 'text/html', body: '<p>Google</p>' }));
  await context.route('https://hub-test.invalid/rest/v1/rpc/*', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const name = route.request().url().split('/').at(-1);
    const reply = (json: unknown) => route.fulfill({ json, headers });
    if (name === 'household_context') return reply(householdContext(outsider, state.member, { household, invitesEnabled: true }));
    if (name === 'invite_preview') {
      expect(route.request().postDataJSON()).toEqual({ p_code: code });
      return reply({ kind: 'owner', household_name: null });
    }
    if (name === 'household_create_from_owner_invite') {
      args = route.request().postDataJSON();
      household = orchard;
      state.member = true;
      return reply(orchard);
    }
    return route.fallback();
  });
  await page.goto(`./#/join/${code}`);
  await expect(page.getByText('Sign in with Google to check this invite link.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await page.waitForURL('https://hub-test.invalid/auth/v1/authorize**');
  await seed(context, { 'home-hub-auth': session(outsider) });
  // Stand in for the OAuth completion without contacting a real Google account.
  await page.goto('./?error=access_denied');
  await expect(page).toHaveURL(new RegExp(`#/join/${code}$`));
  await expect(page.getByRole('heading', { name: 'Name your household' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Household name' }).fill('The Orchard');
  await page.getByRole('textbox', { name: 'Your preferred name' }).fill('Morgan');
  await householdPhoto(page, 'join-phone.png');
  await page.getByRole('button', { name: 'Create household' }).click();
  await expect(page.locator('.tile:visible')).toHaveCount(6);
  await expect(page).toHaveURL(/#\/$/);
  expect(args).toEqual({ p_code: code, p_household_name: 'The Orchard', p_preferred_name: 'Morgan' });
});

test('pastes a member invite from the approval gate and handles a link that can no longer be redeemed', async ({ context, page }) => {
  const { state } = await backend(context, false);
  await seed(context, { 'home-hub-auth': session(outsider) });
  let redeemable = false;
  await context.route('https://hub-test.invalid/rest/v1/rpc/*', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const name = route.request().url().split('/').at(-1);
    const reply = (json: unknown) => route.fulfill({ json, headers });
    if (name === 'household_context') return reply(householdContext(outsider, state.member, {
      household: state.member ? orchard : null, role: state.member ? 'member' : null, invitesEnabled: true,
    }));
    if (name === 'invite_preview') return reply({ kind: 'member', household_name: orchard.name });
    if (name === 'household_redeem_member_invite') {
      expect(route.request().postDataJSON()).toEqual({ p_code: code, p_preferred_name: 'Morgan' });
      state.member = redeemable;
      return reply(redeemable ? orchard : null);
    }
    return route.fallback();
  });
  await page.goto('./');
  await expect(page.getByText(/Ask your household owner for an invite link/)).toBeVisible();
  const link = page.getByRole('textbox', { name: 'Invite link' });
  await link.fill(`https://example.com/#/join/${code}`);
  await page.getByRole('button', { name: 'Open invite' }).click();
  await expect(page.getByRole('alert')).toHaveText(/Paste a valid Home Hub invite link/);
  await link.fill(new URL(`./#/join/${code}`, page.url()).href);
  await page.getByRole('button', { name: 'Open invite' }).click();
  await expect(page.getByRole('heading', { name: 'Join The Orchard' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Your preferred name' }).fill('Morgan');
  await page.getByRole('button', { name: 'Join household' }).click();
  await expect(page.getByRole('alert')).toHaveText(/This invite link doesn’t work/);
  redeemable = true;
  await page.reload();
  await page.getByRole('textbox', { name: 'Your preferred name' }).fill('Morgan');
  await page.getByRole('button', { name: 'Join household' }).click();
  await expect(page.locator('.tile:visible')).toHaveCount(6);
  await page.goto('./#/settings');
  await expect(page.getByText('The Orchard', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Leave household' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Rename household' })).toHaveCount(0);
  await expect(page.getByText('England and Wales bank holidays are shown. Only owners can change this.')).toBeVisible();
});

test('owner Settings updates names and manages one-time invites while protecting the last owner', async ({ context, page }) => {
  const { state } = await backend(context);
  await seed(context, { 'home-hub-auth': session(alice) });
  let name = 'Our home';
  let preferred: string | null = null;
  let inviteStatus: 'open' | 'revoked' | null = null;
  let memberRole: 'member' | 'owner' = 'member';
  await context.route('https://hub-test.invalid/rest/v1/rpc/*', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const rpc = route.request().url().split('/').at(-1);
    const reply = (json: unknown) => route.fulfill({ json, headers });
    const args = route.request().postDataJSON();
    const display = preferred ?? 'Alice Example';
    if (rpc === 'household_context') return reply(householdContext(alice, true, {
      household: { id: ourHome, name },
      me: { id: alice, preferred_name: preferred, display_name: display },
      members: [
        { id: alice, display_name: display, role: 'owner', joined_at: createdAt, me: true },
        { id: outsider, display_name: 'Morgan Garden', role: memberRole, joined_at: createdAt, me: false },
      ],
      invitesEnabled: true,
    }));
    if (rpc === 'profile_set_preferred_name') {
      preferred = args.p_name || null;
      return reply(preferred ?? 'Alice Example');
    }
    if (rpc === 'household_rename') {
      name = args.p_name;
      return reply({ id: ourHome, name });
    }
    if (rpc === 'household_list_invites') {
      return reply(inviteStatus ? [{ id: 'invite', status: inviteStatus, created_at: createdAt, expires_at: expiresAt, created_by_name: display }] : []);
    }
    if (rpc === 'household_create_member_invite') {
      inviteStatus = 'open';
      return reply({ id: 'invite', code, expires_at: expiresAt });
    }
    if (rpc === 'household_revoke_invite') {
      expect(args).toEqual({ p_invite: 'invite' });
      inviteStatus = 'revoked';
      return reply(null);
    }
    if (rpc === 'household_set_role') {
      expect(args).toEqual({ p_user: outsider, p_role: 'owner' });
      memberRole = 'owner';
      return reply(null);
    }
    return route.fallback();
  });
  page.on('dialog', dialog => dialog.accept());
  await page.goto('./');
  await expect(page.locator('.tile:visible')).toHaveCount(6);
  await openMenu(page);
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  const settings = page.locator('#hub-households');
  await expect(settings.getByRole('combobox', { name: 'Theme' })).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Leave household' })).toBeDisabled();
  await expect(settings.getByRole('button', { name: 'Make member' })).toBeDisabled();
  await settings.getByRole('textbox', { name: 'Preferred name' }).fill('Allie');
  await settings.getByRole('button', { name: 'Save your name' }).click();
  await expect(settings.getByText('Allie (you)')).toBeVisible();
  await settings.getByRole('textbox', { name: 'Household name' }).fill('Willow Cottage');
  await settings.getByRole('button', { name: 'Rename household' }).click();
  await expect(settings.getByRole('status')).toHaveText('Household renamed.');
  await householdPhoto(page, 'settings-phone.png');
  const region = settings.getByRole('combobox', { name: 'Region' });
  await expect(region).toHaveValue('england-and-wales');
  await region.selectOption({ label: 'Scotland' });
  await settings.getByRole('button', { name: 'Save bank holidays' }).click();
  await expect(settings.getByRole('status')).toHaveText('Bank holidays saved.');
  expect(state.bankHolidays).toBe('scotland');
  await region.selectOption({ label: 'Off' });
  await settings.getByRole('button', { name: 'Save bank holidays' }).click();
  await expect(settings.getByRole('status')).toHaveText('Bank holidays saved.');
  expect(state.bankHolidays).toBeNull();
  await settings.getByRole('button', { name: 'Make owner' }).click();
  await expect(settings.getByRole('button', { name: 'Leave household' })).toBeEnabled();
  await settings.getByRole('button', { name: 'Create member invite' }).click();
  await expect(settings.getByRole('textbox', { name: 'Invite link' })).toHaveValue(new URL(`./#/join/${code}`, page.url()).href);
  await page.reload();
  await expect(settings.getByRole('button', { name: 'Revoke invite' })).toBeVisible();
  await expect(settings.getByRole('textbox', { name: 'Invite link' })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Revoke invite' }).click();
  await expect(settings.getByText('revoked', { exact: true })).toBeVisible();
});

test('clears previous household caches and queued work before opening a module in the new household', async ({ context, page }) => {
  await backend(context);
  const oldCache = `todo:lists:${alice}`;
  const marker = `home-hub:household:${alice}`;
  await seed(context, { 'home-hub-auth': session(alice), [marker]: ourHome, [oldCache]: JSON.stringify({
    snapshot: { member: true, me: alice, tasks: [], history: [], people: [] }, toggles: [{ task: 'old-task', done: true }],
  }) });
  const calls: string[] = [];
  await context.route('https://hub-test.invalid/rest/v1/rpc/*', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const rpc = route.request().url().split('/').at(-1)!;
    calls.push(rpc);
    if (rpc === 'household_context') return route.fulfill({ json: householdContext(alice, true, { household: orchard }), headers });
    if (rpc === 'todo_snapshot') {
      expect(await page.evaluate(key => localStorage.getItem(key), oldCache)).toBeNull();
      return route.fulfill({ json: { member: true, household_id: orchard.id, me: alice, tasks: [], history: [], people: [] }, headers });
    }
    return route.fallback();
  });
  await page.goto('./#/todo');
  await expect(page.getByText('Up to date')).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), marker)).toBe(orchard.id);
  expect(calls).not.toContain('todo_set_done');
});

test('platform admin opens the menu, restores a recipe and purges only eligible deletions', async ({ context, page }) => {
  await backend(context, false);
  await seed(context, { 'home-hub-auth': session(alice), 'home-hub:theme': 'dark' });
  let restored = false;
  let purged = false;
  await context.route('https://hub-test.invalid/rest/v1/rpc/*', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const rpc = route.request().url().split('/').at(-1);
    const reply = (json: unknown) => route.fulfill({ json, headers });
    if (rpc === 'household_context') return reply(householdContext(alice, false, { platformAdmin: true }));
    if (rpc === 'platform_recipes') {
      expect(route.request().postDataJSON()).toEqual({ p_include_deleted: true });
      return reply([
        { id: 'recent', title: 'Potato soup', household_name: 'Our home', deleted_at: restored ? null : createdAt, purgeable: false },
        ...(purged ? [] : [{ id: 'old', title: 'Old pie', household_name: orchard.name, deleted_at: createdAt, purgeable: true }]),
      ]);
    }
    if (rpc === 'platform_restore_recipe') {
      expect(route.request().postDataJSON()).toEqual({ p_recipe: 'recent' });
      restored = true;
      return reply(null);
    }
    if (rpc === 'platform_purge_recipes') {
      purged = true;
      return reply(1);
    }
    return route.fallback();
  });
  page.on('dialog', dialog => dialog.accept());
  await page.goto('./');
  await expect(page.getByText(/Ask your household owner for an invite link/)).toBeVisible();
  await openMenu(page);
  await page.getByRole('link', { name: 'Admin', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Admin menu' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#hub-households').getByRole('link')).toHaveText([
    /Households/, /Owner invites/, /Deleted recipes/, /Recipe tags/, /Platform settings/, /Audit log/,
  ]);
  await householdPhoto(page, 'admin-menu-phone.png');
  await page.getByRole('link', { name: /Deleted recipes/ }).click();
  const recipes = page.locator('#hub-households');
  await recipes.getByRole('listitem').filter({ hasText: 'Potato soup' }).getByRole('button', { name: 'Restore recipe' }).click();
  await expect(recipes.getByRole('status')).toHaveText('Recipe restored.');
  await expect(recipes.getByText('Potato soup')).toHaveCount(0);
  await recipes.getByRole('button', { name: 'Purge eligible recipes' }).click();
  await expect(recipes.getByRole('status')).toHaveText('1 recipe permanently purged.');
  await expect(recipes.getByRole('button', { name: 'Purge eligible recipes' })).toBeDisabled();
});

test('platform admin adds, renames and retires recipe tags by group', async ({ context, page }) => {
  await backend(context, false);
  await seed(context, { 'home-hub-auth': session(alice) });
  const tags = [
    { slug: 'meat', name: 'Meat', tag_group: 'dish', diet: 'meat', retired_at: null, recipes: 4 },
    { slug: 'vegetarian', name: 'Vegetarian', tag_group: 'dish', diet: 'vegetarian', retired_at: null, recipes: 2 },
    { slug: 'chicken', name: 'Chicken', tag_group: 'protein', diet: 'meat', retired_at: null, recipes: 3 },
    { slug: 'prawns', name: 'Prawns', tag_group: 'seafood', diet: 'fish', retired_at: null, recipes: 1 },
    { slug: 'oven', name: 'Oven', tag_group: 'method', diet: null, retired_at: null, recipes: 5 },
  ];
  const sent: unknown[] = [];
  await context.route('https://hub-test.invalid/rest/v1/rpc/*', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const rpc = route.request().url().split('/').at(-1)!;
    const reply = (json: unknown) => route.fulfill({ json, headers });
    if (rpc === 'household_context') return reply(householdContext(alice, false, { platformAdmin: true }));
    if (rpc === 'platform_recipe_tags') return reply(tags);
    const body = route.request().postDataJSON();
    if (rpc === 'platform_add_recipe_tag') {
      sent.push([rpc, body]);
      tags.splice(3, 0, { slug: 'lamb', name: body.p_name, tag_group: body.p_group, diet: body.p_diet, retired_at: null, recipes: 0 });
      return reply('lamb');
    }
    if (rpc === 'platform_rename_recipe_tag') {
      sent.push([rpc, body]);
      tags.find(tag => tag.slug === body.p_slug)!.name = body.p_name;
      return reply(null);
    }
    if (rpc === 'platform_set_recipe_tag_retired') {
      sent.push([rpc, body]);
      tags.find(tag => tag.slug === body.p_slug)!.retired_at = body.p_retired ? createdAt : null;
      return reply(null);
    }
    return route.fallback();
  });
  page.on('dialog', dialog => dialog.accept('Roast'));
  await page.goto('./#/admin/recipe-tags');
  const screen = page.locator('#hub-households');
  await expect(screen.getByRole('list', { name: 'Main protein' }).getByRole('listitem')).toHaveText([/Chicken\s*Meat · 3 recipes/]);
  await screen.getByRole('textbox', { name: 'Tag name' }).fill('Lamb');
  await screen.getByRole('combobox', { name: 'Group' }).selectOption('protein');
  await screen.getByRole('combobox', { name: 'Diet' }).selectOption('meat');
  await screen.getByRole('button', { name: 'Add tag' }).click();
  await expect(screen.getByRole('status')).toHaveText('Tag added.');
  await screen.getByRole('button', { name: 'Rename Oven' }).click();
  await expect(screen.getByRole('status')).toHaveText('Tag renamed.');
  await screen.getByRole('button', { name: 'Retire Prawns' }).click();
  await expect(screen.getByRole('list', { name: 'Seafood' })).toContainText('Retired');
  await expect(screen.getByRole('list', { name: 'Cooking method' })).toContainText('Roast');
  expect(sent).toEqual([
    ['platform_add_recipe_tag', { p_name: 'Lamb', p_group: 'protein', p_diet: 'meat' }],
    ['platform_rename_recipe_tag', { p_slug: 'oven', p_name: 'Roast' }],
    ['platform_set_recipe_tag_retired', { p_slug: 'prawns', p_retired: true }],
  ]);
  await householdPhoto(page, 'admin-recipe-tags-phone.png');
});

test('household owners cannot see or deep-link into Admin without platform privileges', async ({ context, page }) => {
  const { calls } = await backend(context);
  await seed(context, { 'home-hub-auth': session(alice) });
  await page.goto('./#/admin/households');
  await expect(page.getByText('This page is only available to the platform admin.')).toBeVisible();
  await openMenu(page);
  await expect(page.getByRole('dialog').getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0);
  expect(calls.filter(rpc => rpc.startsWith('platform_'))).toEqual([]);
});

test('admin can prepare an owner invite with rollout off and save caps without changing the switch', async ({ context, page }) => {
  await backend(context);
  await seed(context, { 'home-hub-auth': session(alice) });
  const platform = { multi_household_enabled: false, daily_receipt_scan_cap: 5, daily_card_scan_cap: 3, dictionary_min_households: 3 };
  let inviteNote: string | null = null;
  await context.route('https://hub-test.invalid/rest/v1/rpc/*', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const rpc = route.request().url().split('/').at(-1)!;
    const reply = (json: unknown) => route.fulfill({ json, headers });
    const args = route.request().postDataJSON();
    if (rpc === 'household_context') return reply(householdContext(alice, true, { platformAdmin: true }));
    if (rpc === 'platform_list_invites') return reply(inviteNote === null ? [] : [
      { id: 'owner-invite', note: inviteNote, status: 'open', created_at: createdAt, expires_at: expiresAt },
    ]);
    if (rpc === 'platform_create_owner_invite') {
      expect(args).toEqual({ p_note: 'For Morgan' });
      inviteNote = args.p_note;
      return reply({ id: 'owner-invite', code, expires_at: expiresAt });
    }
    if (rpc === 'platform_get_settings') return reply(platform);
    if (rpc === 'platform_update_settings') {
      expect(args).toEqual({ p_daily_receipt_scan_cap: 6 });
      platform.daily_receipt_scan_cap = args.p_daily_receipt_scan_cap;
      return reply(platform);
    }
    return route.fallback();
  });
  await page.goto('./#/admin/owner-invites');
  await page.getByRole('textbox', { name: 'Note (optional, admin only)' }).fill('For Morgan');
  await page.getByRole('button', { name: 'Create owner invite' }).click();
  await expect(page.getByRole('textbox', { name: 'Invite link' })).toHaveValue(new URL(`./#/join/${code}`, page.url()).href);
  await expect(page.getByText('For Morgan', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: /Admin menu/ }).click();
  await page.getByRole('link', { name: /Platform settings/ }).click();
  await expect(page.getByRole('checkbox', { name: 'Enable multiple households' })).not.toBeChecked();
  await page.getByRole('spinbutton', { name: 'Daily receipt scan cap' }).fill('6');
  await page.getByRole('button', { name: 'Save platform settings' }).click();
  await expect(page.locator('#hub-households').getByRole('status')).toHaveText('Platform settings saved.');
  await expect(page.getByRole('checkbox', { name: 'Enable multiple households' })).not.toBeChecked();
});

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
  await expect(menu.getByRole('link')).toHaveText(['Main menu', 'Shopping List Pal', 'To Do', 'Home Bills', 'Contacts & Trades', 'Important Dates', 'Meal Planner', 'Settings']);
  await expect(menu.getByRole('link', { name: 'To Do' })).toHaveAttribute('aria-current', 'page');
  await expect(menu.getByText('Signed in as alice@example.com')).toBeVisible();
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
  await page.goto('./#/settings');
  await expect(heading(page)).toHaveText('Settings');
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
    await phone.goto(`${baseURL!}#/settings`);
    await expect(phone.getByRole('button', { name: 'Full screen', exact: true })).toBeHidden();
    await expect(phone.getByText('Share → Add to Home Screen')).toBeVisible();
    await phone.evaluate(() => sessionStorage.setItem('test-installed', 'true'));
    await phone.reload();
    await expect(phone.getByText(/Add to Home Screen/)).toBeHidden();
    await expect(phone.getByRole('button', { name: 'Full screen', exact: true })).toBeHidden();
  } finally {
    await iphone.close();
  }
});
