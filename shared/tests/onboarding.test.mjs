// Onboarding, Settings and Admin menu RPCs (households plan 2.6).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createHouseholds } from './households.mjs';

const call = async (h, user, fn, ...args) => {
  const params = args.map((_, index) => `$${index + 1}`).join(', ');
  return (await h.one(user, `select public.${fn}(${params}) as result`, args)).result;
};

// Adds a signed-in person with no household.
const addUser = async (h, key, fullName = `${key} Person`) => {
  h.users[key] = randomUUID();
  h.sessions[key] = randomUUID();
  await h.admin('insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)',
    [h.users[key], `${key}@example.test`, { full_name: fullName }]);
  await h.admin('insert into auth.sessions (id, user_id) values ($1, $2)', [h.sessions[key], h.users[key]]);
};

const setSwitch = (h, on) => h.admin('update public.platform_settings set multi_household_enabled = $1 where singleton', [on]);
const audit = async (h, action) => h.admin(
  'select actor, household_id, target_user, details from public.platform_audit_log where action = $1 order by id', [action]);

test('household_context describes only the caller’s own household', async () => {
  const h = await createHouseholds();
  try {
    const { A, B, users } = h;
    const a1 = await call(h, 'a1', 'household_context');
    assert.deepEqual({ ...a1, members: undefined }, {
      status: 'member', household: { id: A, name: 'Our home' }, role: 'owner',
      me: { id: users.a1, preferred_name: null, display_name: 'Alice A' },
      members: undefined, platformAdmin: true, invitesEnabled: true,
    });
    assert.deepEqual(a1.members.map(m => [m.display_name, m.role, m.me]), [['Adam A', 'owner', false], ['Alice A', 'owner', true]]);

    const b2 = await call(h, 'b2', 'household_context');
    assert.deepEqual([b2.status, b2.household, b2.role, b2.platformAdmin], ['member', { id: B, name: 'Other home' }, 'member', false]);
    assert.deepEqual(b2.members.map(m => [m.id, m.role]), [[users.b1, 'owner'], [users.b2, 'member']]);
    assert.deepEqual(h.leaks(b2, [A, users.a1, users.a2, 'Alice', 'Adam', 'Our home', '@example.test']), []);

    const outsider = await call(h, 'outsider', 'household_context');
    assert.deepEqual([outsider.status, outsider.household, outsider.role, outsider.members, outsider.me.display_name],
      ['none', null, null, [], 'Olive Outsider']);

    await h.admin('update public.households set disabled_at = now() where id = $1', [B]);
    const disabled = await call(h, 'b1', 'household_context');
    assert.deepEqual([disabled.status, disabled.household, disabled.role, disabled.members], ['disabled', null, null, []]);

    await h.expireSession('a2');
    await assert.rejects(call(h, 'a2', 'household_context'), { code: 'HH010' });
  } finally {
    await h.close();
  }
});

test('everyone can set or clear their preferred name', async () => {
  const h = await createHouseholds();
  try {
    assert.equal(await call(h, 'b2', 'profile_set_preferred_name', '  Benny  '), 'Benny');
    assert.equal(await call(h, 'outsider', 'profile_set_preferred_name', 'Liv'), 'Liv');
    assert.equal((await call(h, 'b1', 'household_context')).members.find(m => m.id === h.users.b2).display_name, 'Benny');
    await assert.rejects(call(h, 'b2', 'profile_set_preferred_name', 'x'.repeat(41)), { code: 'HH020' });
    await assert.rejects(call(h, 'b2', 'profile_set_preferred_name', 'Two\nlines'), { code: 'HH020' });
    assert.equal(await call(h, 'b2', 'profile_set_preferred_name', '   '), 'Ben B');
    assert.equal((await call(h, 'b2', 'household_context')).me.preferred_name, null);
    assert.deepEqual((await audit(h, 'profile_name_set')).map(e => [e.actor, e.household_id, e.details.cleared]),
      [[h.users.b2, h.B, false], [h.users.outsider, null, false], [h.users.b2, h.B, true]]);
  } finally {
    await h.close();
  }
});

test('the safety switch keeps invites closed; the admin can only prepare owner invites', async () => {
  const h = await createHouseholds({ invitesEnabled: false });
  try {
    await assert.rejects(call(h, 'a1', 'household_create_member_invite'), { code: 'HH001' });
    const invite = await call(h, 'a1', 'platform_create_owner_invite', 'For Carol');
    assert.match(invite.code, /^[A-Za-z0-9_-]{43}$/);
    await assert.rejects(call(h, 'outsider', 'invite_preview', invite.code), { code: 'HH001' });
    await assert.rejects(call(h, 'outsider', 'household_create_from_owner_invite', invite.code, 'Carol’s', null), { code: 'HH001' });
    await assert.rejects(call(h, 'outsider', 'household_redeem_member_invite', invite.code, null), { code: 'HH001' });
    assert.deepEqual(await h.admin('select count(*)::int as n from public.households'), [{ n: 2 }]);
    assert.deepEqual(await h.admin('select count(*)::int as n from public.household_invite_attempts'), [{ n: 0 }]);
  } finally {
    await h.close();
  }
});

test('an owner invite creates one household, once', async () => {
  const h = await createHouseholds();
  try {
    await setSwitch(h, true);
    await addUser(h, 'c1', 'Carol C');
    await h.as(null);
    await h.db.exec(`
      create table public.seed_calls (household uuid);
      create function public.household_seed_test(p uuid) returns void language sql set search_path = ''
        as $$ insert into public.seed_calls values (p) $$;`);

    for (const user of ['a2', 'b1', 'outsider']) {
      await assert.rejects(call(h, user, 'platform_create_owner_invite', null), { code: 'HH012' }, user);
    }
    const invite = await call(h, 'a1', 'platform_create_owner_invite', ' For Carol ');
    const stored = await h.admin('select kind, household_id, note, code_hash = sha256(convert_to($1, $2)) as hashed from public.household_invites where id = $3',
      [invite.code, 'UTF8', invite.id]);
    assert.deepEqual(stored, [{ kind: 'owner', household_id: null, note: 'For Carol', hashed: true }]);
    assert.ok(new Date(invite.expires_at) - Date.now() > 6.9 * 86400_000);

    assert.deepEqual(await call(h, 'c1', 'invite_preview', invite.code), { kind: 'owner', household_name: null });
    assert.equal(await call(h, 'c1', 'household_redeem_member_invite', invite.code, null), null, 'not a member invite');
    await assert.rejects(call(h, 'c1', 'household_create_from_owner_invite', invite.code, '  ', null), { code: 'HH020' });
    await assert.rejects(call(h, 'b2', 'household_create_from_owner_invite', invite.code, 'Second', null), { code: 'HH015' });

    const made = await call(h, 'c1', 'household_create_from_owner_invite', invite.code, ' Carol’s home ', ' Caz ');
    assert.equal(made.name, 'Carol’s home');
    const context = await call(h, 'c1', 'household_context');
    assert.deepEqual([context.household, context.role, context.me.preferred_name], [made, 'owner', 'Caz']);
    assert.deepEqual(await h.admin('select household from public.seed_calls'), [{ household: made.id }]);
    assert.deepEqual(await h.admin('select used_by = $1 as used from public.household_invites where id = $2', [h.users.c1, invite.id]), [{ used: true }]);
    assert.deepEqual((await audit(h, 'household_created')).map(e => [e.actor, e.household_id, e.details.invite]),
      [[h.users.c1, made.id, invite.id]]);

    await addUser(h, 'd1');
    assert.equal(await call(h, 'd1', 'invite_preview', invite.code), null, 'used');
    assert.equal(await call(h, 'd1', 'household_create_from_owner_invite', invite.code, 'Again', null), null);
    const expired = await call(h, 'a1', 'platform_create_owner_invite', null);
    await h.admin("update public.household_invites set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where id = $1", [expired.id]);
    assert.equal(await call(h, 'd1', 'household_create_from_owner_invite', expired.code, 'Late', null), null);
    const revoked = await call(h, 'a1', 'platform_create_owner_invite', null);
    await call(h, 'a1', 'platform_revoke_invite', revoked.id);
    await assert.rejects(call(h, 'a1', 'platform_revoke_invite', revoked.id), { code: 'HH019' });
    assert.equal(await call(h, 'd1', 'household_create_from_owner_invite', revoked.code, 'Revoked', null), null);
    assert.equal(await call(h, 'd1', 'household_context').then(c => c.status), 'none');

    const listed = await call(h, 'a1', 'platform_list_invites');
    // Newest first; the expired one was backdated.
    assert.deepEqual(listed.map(i => i.status), ['revoked', 'used', 'expired']);
    assert.deepEqual(listed[1].used_by, { id: h.users.c1, display_name: 'Caz', email: 'c1@example.test' });
    assert.deepEqual(listed[1].household, made);
    assert.deepEqual(h.leaks(listed, [invite.code, expired.code, revoked.code]), []);
  } finally {
    await h.close();
  }
});

test('member invites: owners only, single use, 7 days, 10 open, own household only', async () => {
  const h = await createHouseholds();
  try {
    const { A, B, users } = h;
    await setSwitch(h, true);
    await assert.rejects(call(h, 'b2', 'household_create_member_invite'), { code: 'HH011' });
    await assert.rejects(call(h, 'outsider', 'household_create_member_invite'), { code: 'HH011' });

    const invite = await call(h, 'b1', 'household_create_member_invite');
    assert.deepEqual(await call(h, 'outsider', 'invite_preview', ` ${invite.code} `), { kind: 'member', household_name: 'Other home' });
    assert.equal(await call(h, 'outsider', 'household_create_from_owner_invite', invite.code, 'Mine', null), null, 'not an owner invite');
    await assert.rejects(call(h, 'a2', 'household_redeem_member_invite', invite.code, null), { code: 'HH015' });
    assert.deepEqual(await call(h, 'outsider', 'household_redeem_member_invite', invite.code, 'Liv'), { id: B, name: 'Other home' });
    assert.deepEqual(await h.admin('select household_id, role, added_by from public.household_members where user_id = $1', [users.outsider]),
      [{ household_id: B, role: 'member', added_by: users.b1 }]);
    assert.equal((await call(h, 'outsider', 'household_context')).me.preferred_name, 'Liv');
    assert.deepEqual((await audit(h, 'member_joined')).map(e => [e.household_id, e.target_user]), [[B, users.outsider]]);

    await addUser(h, 'c1');
    assert.equal(await call(h, 'c1', 'household_redeem_member_invite', invite.code, null), null, 'used');
    const late = await call(h, 'b1', 'household_create_member_invite');
    await h.admin("update public.household_invites set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where id = $1", [late.id]);
    assert.equal(await call(h, 'c1', 'invite_preview', late.code), null, 'expired');
    const cancelled = await call(h, 'b1', 'household_create_member_invite');
    await assert.rejects(call(h, 'a1', 'household_revoke_invite', cancelled.id), { code: 'HH019' }, 'another household’s invite');
    await call(h, 'b1', 'household_revoke_invite', cancelled.id);
    assert.equal(await call(h, 'c1', 'household_redeem_member_invite', cancelled.code, null), null, 'revoked');
    const switchedOff = await call(h, 'b1', 'household_create_member_invite');
    await call(h, 'a1', 'platform_set_household_disabled', B, true);
    assert.equal(await call(h, 'c1', 'invite_preview', switchedOff.code), null, 'household disabled');
    await call(h, 'a1', 'platform_set_household_disabled', B, false);

    const list = await call(h, 'b1', 'household_list_invites');
    assert.deepEqual(list.map(i => i.status), ['open', 'revoked', 'used', 'expired']);
    assert.equal(list[2].used_by_name, 'Liv');
    assert.deepEqual(h.leaks(list, [invite.code, late.code, cancelled.code, switchedOff.code, 'code']), []);
    await assert.rejects(call(h, 'b2', 'household_list_invites'), { code: 'HH011' });
    const ours = await call(h, 'a1', 'household_list_invites');
    assert.deepEqual(ours, []);

    for (let open = 1; open < 10; open += 1) await call(h, 'b1', 'household_create_member_invite');
    await assert.rejects(call(h, 'b1', 'household_create_member_invite'), { code: 'HH018' });
    assert.ok(await call(h, 'a1', 'household_create_member_invite'), 'the limit is per household');
    assert.equal((await h.admin('select count(*)::int as n from public.household_invites where household_id = $1', [A]))[0].n, 1);
  } finally {
    await h.close();
  }
});

test('invite attempts are limited to 20 a day, including failed ones', async () => {
  const h = await createHouseholds();
  try {
    await setSwitch(h, true);
    const invite = await call(h, 'b1', 'household_create_member_invite');
    for (let attempt = 0; attempt < 19; attempt += 1) {
      assert.equal(await call(h, 'outsider', 'invite_preview', `wrong-${attempt}`), null);
    }
    assert.equal(await call(h, 'outsider', 'household_redeem_member_invite', 'wrong', null), null);
    await assert.rejects(call(h, 'outsider', 'household_redeem_member_invite', invite.code, null), { code: 'HH014' });
    await assert.rejects(call(h, 'outsider', 'invite_preview', invite.code), { code: 'HH014' });
    assert.deepEqual(await h.admin('select attempts from public.household_invite_attempts where user_id = $1', [h.users.outsider]), [{ attempts: 20 }]);
    await h.admin("update public.household_invite_attempts set day = day - 1 where user_id = $1", [h.users.outsider]);
    assert.deepEqual(await call(h, 'outsider', 'household_redeem_member_invite', invite.code, null), { id: h.B, name: 'Other home' });
    assert.deepEqual(await h.admin('select attempts from public.household_invite_attempts where user_id = $1', [h.users.outsider]), [{ attempts: 1 }]);
  } finally {
    await h.close();
  }
});

test('owners rename, change roles and remove members; a household always keeps an owner', async () => {
  const h = await createHouseholds();
  try {
    const { A, B, users } = h;
    await assert.rejects(call(h, 'b2', 'household_rename', 'Taken over'), { code: 'HH011' });
    await assert.rejects(call(h, 'b1', 'household_rename', 'x'.repeat(61)), { code: 'HH020' });
    assert.deepEqual(await call(h, 'b1', 'household_rename', ' The Bs '), { id: B, name: 'The Bs' });
    assert.deepEqual((await audit(h, 'household_renamed')).map(e => e.details), [{ from: 'Other home', to: 'The Bs' }]);
    assert.equal((await h.admin('select name from public.households where id = $1', [A]))[0].name, 'Our home');

    await assert.rejects(call(h, 'b2', 'household_set_role', users.b2, 'owner'), { code: 'HH011' });
    await assert.rejects(call(h, 'b1', 'household_set_role', users.a2, 'member'), { code: 'HH019' }, 'another household’s member');
    await assert.rejects(call(h, 'b1', 'household_set_role', users.b1, 'member'), { code: 'HH016' });
    await assert.rejects(call(h, 'b1', 'household_set_role', users.b2, 'admin'), { code: 'HH020' });
    await call(h, 'b1', 'household_set_role', users.b2, 'owner');
    await call(h, 'b2', 'household_set_role', users.b1, 'member');
    await assert.rejects(call(h, 'b1', 'household_rename', 'Back'), { code: 'HH011' });
    await assert.rejects(call(h, 'b2', 'household_set_role', users.b2, 'member'), { code: 'HH016' });
    assert.deepEqual((await audit(h, 'member_role_set')).map(e => [e.actor, e.target_user, e.details.to]),
      [[users.b1, users.b2, 'owner'], [users.b2, users.b1, 'member']]);

    await assert.rejects(call(h, 'b2', 'household_remove_member', users.a1), { code: 'HH019' });
    await assert.rejects(call(h, 'b2', 'household_remove_member', users.b2), { code: 'HH021' });
    await call(h, 'b2', 'household_remove_member', users.b1);
    assert.equal((await call(h, 'b1', 'household_context')).status, 'none');
    assert.deepEqual((await audit(h, 'member_removed')).map(e => [e.household_id, e.target_user, e.details.household_emptied]),
      [[B, users.b1, false]]);
    assert.deepEqual((await h.admin('select user_id from public.household_members where household_id = $1', [A])).length, 2);
  } finally {
    await h.close();
  }
});

test('leaving: members go freely, the last owner only when alone, and an emptied household is switched off', async () => {
  const h = await createHouseholds();
  try {
    const { B, users } = h;
    await setSwitch(h, true);
    await assert.rejects(call(h, 'outsider', 'household_leave'), { code: 'HH017' });
    await assert.rejects(call(h, 'b1', 'household_leave'), { code: 'HH016' });
    const open = await call(h, 'b1', 'household_create_member_invite');
    await call(h, 'b2', 'household_leave');
    assert.equal((await call(h, 'b2', 'household_context')).status, 'none');
    await call(h, 'b1', 'household_leave');
    assert.deepEqual(await h.admin('select disabled_at is not null as off from public.households where id = $1', [B]), [{ off: true }]);
    assert.deepEqual(await h.admin('select revoked_at is not null as revoked from public.household_invites where id = $1', [open.id]), [{ revoked: true }]);
    assert.deepEqual((await audit(h, 'member_left')).map(e => [e.actor, e.target_user, e.details]),
      [[users.b2, users.b2, { role: 'member', household_emptied: false }], [users.b1, users.b1, { role: 'owner', household_emptied: true }]]);
  } finally {
    await h.close();
  }
});

test('platform RPCs are for the platform admin only and show membership, never module data', async () => {
  const h = await createHouseholds({ invitesEnabled: false });
  try {
    const { A, B, users } = h;
    const calls = [
      ['platform_list_invites'], ['platform_households'], ['platform_get_settings'], ['platform_audit_log', null, null],
      ['platform_create_owner_invite', null], ['platform_revoke_invite', randomUUID()],
      ['platform_set_household_disabled', B, true], ['platform_set_household_scans', B, false],
      ['platform_remove_member', users.b2], ['platform_update_settings', true, null, null, null],
    ];
    for (const user of ['a2', 'b1', 'b2', 'outsider']) {
      for (const [fn, ...args] of calls) await assert.rejects(call(h, user, fn, ...args), { code: 'HH012' }, `${user} ${fn}`);
    }

    await h.admin("insert into public.contacts_trades_contacts (name, category, household_id) values ('Secret plumber', 'Trades', $1)", [B]);
    const households = await call(h, 'a1', 'platform_households');
    assert.deepEqual(households.map(x => [x.id, x.name, x.scans_enabled, x.disabled_at, x.open_invites]),
      [[A, 'Our home', true, null, 0], [B, 'Other home', true, null, 0]]);
    assert.deepEqual(households[1].members.map(m => [m.display_name, m.email, m.role]),
      [['Beth B', 'b1@example.test', 'owner'], ['Ben B', 'b2@example.test', 'member']]);
    assert.deepEqual(Object.keys(households[1]).sort(), ['created_at', 'disabled_at', 'id', 'members', 'name', 'open_invites', 'scans_enabled']);
    assert.deepEqual(h.leaks(households, ['Secret plumber']), []);

    await call(h, 'a1', 'platform_set_household_scans', B, false);
    await call(h, 'a1', 'platform_set_household_disabled', B, true);
    assert.equal(await h.one('b1', 'select public.household_is_member() as m').then(r => r.m), false);
    await call(h, 'a1', 'platform_set_household_disabled', B, false);
    assert.equal(await h.one('b1', 'select public.household_is_member() as m').then(r => r.m), true);
    assert.deepEqual(await h.admin('select scans_enabled from public.households where id = $1', [B]), [{ scans_enabled: false }]);
    await assert.rejects(call(h, 'a1', 'platform_set_household_scans', randomUUID(), true), { code: 'HH019' });

    await assert.rejects(call(h, 'a1', 'platform_remove_member', users.b1), { code: 'HH016' });
    await call(h, 'a1', 'platform_remove_member', users.b2);
    await assert.rejects(call(h, 'a1', 'platform_remove_member', users.b2), { code: 'HH019' });
    assert.equal((await call(h, 'b2', 'household_context')).status, 'none');

    assert.deepEqual(await call(h, 'a1', 'platform_get_settings').then(({ updated_at, ...s }) => s), {
      multi_household_enabled: false, daily_receipt_scan_cap: 200, daily_card_scan_cap: 300, dictionary_min_households: 3,
    });
    await assert.rejects(call(h, 'a1', 'platform_update_settings', null, -1, null, null), { code: 'HH020' });
    await assert.rejects(call(h, 'a1', 'platform_update_settings', null, null, null, 2), { code: 'HH020' });
    const updated = await call(h, 'a1', 'platform_update_settings', null, 150, null, 4);
    assert.deepEqual([updated.multi_household_enabled, updated.daily_receipt_scan_cap, updated.daily_card_scan_cap, updated.dictionary_min_households],
      [false, 150, 300, 4]);
    assert.equal((await call(h, 'a1', 'household_context')).invitesEnabled, false);
    await call(h, 'a1', 'platform_update_settings', true, null, null, null);
    assert.equal((await call(h, 'b1', 'household_context')).invitesEnabled, true);

    const log = await call(h, 'a1', 'platform_audit_log', null, 3);
    assert.deepEqual(log.map(e => e.action), ['platform_settings_updated', 'platform_settings_updated', 'platform_member_removed']);
    assert.deepEqual(log[0].details, {
      before: { multi_household_enabled: false, daily_receipt_scan_cap: 150, daily_card_scan_cap: 300, dictionary_min_households: 4 },
      after: { multi_household_enabled: true, daily_receipt_scan_cap: 150, daily_card_scan_cap: 300, dictionary_min_households: 4 },
    });
    assert.deepEqual(log[2].actor, { id: users.a1, display_name: 'Alice A', email: 'a1@example.test' });
    assert.deepEqual(log[2].household, { id: B, name: 'Other home' });
    assert.deepEqual(log[2].target, { id: users.b2, display_name: 'Ben B', email: 'b2@example.test' });
    const older = await call(h, 'a1', 'platform_audit_log', log[2].id, 500);
    assert.ok(older.every(e => e.id < log[2].id));
    assert.equal(older.at(-1).action, 'household_founded');

    await h.expireSession('a1');
    await assert.rejects(call(h, 'a1', 'platform_households'), { code: 'HH012' });
  } finally {
    await h.close();
  }
});

test('signed-out requests can’t run any onboarding RPC, and helpers aren’t granted to clients', async () => {
  const h = await createHouseholds();
  try {
    const rpcs = ['household_context()', 'profile_set_preferred_name(null)', "invite_preview('x')", "household_redeem_member_invite('x', null)",
      "household_create_from_owner_invite('x', 'y', null)", "household_rename('x')", 'household_create_member_invite()',
      'household_list_invites()', 'household_revoke_invite(gen_random_uuid())', "household_set_role(gen_random_uuid(), 'owner')",
      'household_remove_member(gen_random_uuid())', 'household_leave()', 'platform_create_owner_invite(null)', 'platform_list_invites()',
      'platform_revoke_invite(gen_random_uuid())', 'platform_households()', 'platform_set_household_disabled(gen_random_uuid(), true)',
      'platform_set_household_scans(gen_random_uuid(), true)', 'platform_remove_member(gen_random_uuid())', 'platform_get_settings()',
      'platform_update_settings()', 'platform_audit_log()'];
    await h.as(null);
    await h.db.exec('set role anon');
    for (const rpc of rpcs) await assert.rejects(h.db.query(`select public.${rpc}`), { code: '42501' }, `anon ${rpc}`);
    for (const helper of ['live_user_id()', 'household_require_user()', 'household_require_owner()', 'platform_require_admin()',
      'households_enabled()', 'household_new_code()', "household_code_hash('x')", `household_count_attempt('${h.users.b1}')`,
      `household_drop_member('${h.users.b2}', '${h.B}', 'x')`]) {
      await assert.rejects(h.sql('b1', `select public.${helper}`), { code: '42501' }, `b1 ${helper}`);
    }
  } finally {
    await h.close();
  }
});
