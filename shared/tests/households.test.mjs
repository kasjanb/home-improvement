import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { OUR_HOME, applyMigrations, createHouseholds, leaks, supabaseShell } from './households.mjs';

const FOUNDATION = 21;

test('the foundation moves every approved person into "Our home" as an owner, without touching module data', async () => {
  const db = new PGlite();
  try {
    await supabaseShell(db);
    await applyMigrations(db, { before: FOUNDATION });
    const [alice, bob, later] = ['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-00000000000c'];
    await db.query('insert into auth.users (id) values ($1), ($2), ($3)', [alice, bob, later]);
    await db.query('insert into public.household_members values ($1), ($2)', [alice, bob]);
    await db.query("insert into public.contacts_trades_contacts (name, category) values ('Dave', 'Trades')");
    const before = (await db.query('select count(*)::int as n from public.contacts_trades_contacts')).rows[0].n;

    await applyMigrations(db, { from: FOUNDATION, before: 31 });

    assert.deepEqual((await db.query('select id, name, disabled_at, scans_enabled from public.households')).rows,
      [{ id: OUR_HOME, name: 'Our home', disabled_at: null, scans_enabled: true }]);
    assert.deepEqual((await db.query('select user_id, household_id, role from public.household_members order by user_id')).rows, [
      { user_id: alice, household_id: OUR_HOME, role: 'owner' },
      { user_id: bob, household_id: OUR_HOME, role: 'owner' },
    ]);
    assert.equal((await db.query('select count(*)::int as n from public.contacts_trades_contacts')).rows[0].n, before);
    assert.deepEqual((await db.query('select multi_household_enabled, daily_receipt_scan_cap, daily_card_scan_cap from public.platform_settings')).rows,
      [{ multi_household_enabled: false, daily_receipt_scan_cap: 200, daily_card_scan_cap: 300 }]);
    assert.deepEqual((await db.query('select actor, action, household_id, details from public.platform_audit_log')).rows,
      [{ actor: null, action: 'household_founded', household_id: OUR_HOME, details: { name: 'Our home', owners: 2 } }]);

    // User-only approval worked during the single-household rollout.
    await db.query('insert into public.household_members values ($1)', [later]);
    assert.deepEqual((await db.query('select household_id, role from public.household_members where user_id = $1', [later])).rows,
      [{ household_id: OUR_HOME, role: 'member' }]);

    // The safety switch: while it's off, no other household can exist.
    await assert.rejects(db.query("insert into public.households (name) values ('Sneaky')"), { code: 'HH001' });
  } finally {
    await db.close();
  }
});

test('household access follows membership, the 8-hour session and disabled households', async () => {
  const h = await createHouseholds();
  try {
    const { A, B, users } = h;
    const access = user => h.one(user, `select public.current_household_id() as household, public.household_is_member() as member,
      public.shopping_is_member() as shopping, public.household_is_owner() as owner, public.platform_is_admin() as admin,
      public.household_session() as session`);

    const a1 = await access('a1');
    assert.deepEqual([a1.household, a1.member, a1.shopping, a1.owner, a1.admin, a1.session.member], [A, true, true, true, true, true]);
    assert.ok(a1.session.remaining_ms > 7.9 * 3600_000);
    assert.deepEqual(Object.values(await access('b1')).slice(0, 5), [B, true, true, true, false]);
    assert.deepEqual(Object.values(await access('b2')).slice(0, 5), [B, true, true, false, false]);
    const outsider = await access('outsider');
    assert.deepEqual([outsider.household, outsider.member, outsider.shopping, outsider.owner, outsider.admin, outsider.session.member],
      [null, false, false, false, false, false]);
    assert.ok(outsider.session.remaining_ms > 0, 'a live session without a household is "not approved", not "signed out"');

    // Expired sessions keep 020's contract: still approved, but no household access.
    await h.expireSession('a1');
    assert.deepEqual(await access('a1'),
      { household: null, member: false, shopping: false, owner: false, admin: false, session: { member: true, remaining_ms: 0 } });

    // A signed-out JWT (no session) gets nothing.
    await h.as(null);
    await h.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: users.a2 })]);
    await h.db.exec('set role authenticated');
    assert.deepEqual((await h.db.query('select public.household_is_member() as m, public.household_session() as s')).rows[0],
      { m: false, s: { member: false, remaining_ms: null } });

    await h.admin('update public.households set disabled_at = now() where id = $1', [B]);
    for (const user of ['b1', 'b2']) {
      const disabled = await access(user);
      assert.deepEqual([disabled.household, disabled.member, disabled.owner, disabled.session.member], [null, false, false, false]);
    }
    assert.equal((await access('a2')).household, A, 'disabling one household leaves the other alone');
  } finally {
    await h.close();
  }
});

test('clients get nothing from the foundation tables and internal functions', async () => {
  const h = await createHouseholds();
  try {
    for (const user of ['a1', 'b1', 'outsider']) {
      for (const table of ['households', 'household_members', 'user_profiles', 'household_invites', 'household_invite_attempts',
        'platform_admins', 'platform_settings', 'platform_audit_log']) {
        await assert.rejects(h.sql(user, `select * from public.${table}`), { code: '42501' }, `${user} reads ${table}`);
      }
      for (const call of [`display_name('${h.users.a1}')`, `household_seed('${h.B}')`, "platform_audit('x')"]) {
        await assert.rejects(h.sql(user, `select public.${call}`), { code: '42501' }, `${user} calls ${call}`);
      }
    }
    await h.as(null);
    await h.db.exec('set role anon');
    for (const fn of ['current_household_id', 'household_is_member', 'household_is_owner', 'platform_is_admin', 'household_session']) {
      await assert.rejects(h.db.query(`select public.${fn}()`), { code: '42501' }, `anon calls ${fn}`);
    }
  } finally {
    await h.close();
  }
});

test('display names prefer the chosen name, then the Google name, then "Someone"', async () => {
  const h = await createHouseholds();
  try {
    const { a1, a2, b1 } = h.users;
    await h.admin(`update auth.users set raw_user_meta_data = '{"name": " Adam "}' where id = $1`, [a2]);
    await h.admin(`update auth.users set raw_user_meta_data = '{"full_name": " "}' where id = $1`, [b1]);
    await h.admin("insert into public.user_profiles (user_id, preferred_name) values ($1, 'Ally')", [a1]);
    const names = await h.admin('select public.display_name($1) as a1, public.display_name($2) as a2, public.display_name($3) as b1, public.display_name(gen_random_uuid()) as gone',
      [a1, a2, b1]);
    assert.deepEqual(names, [{ a1: 'Ally', a2: 'Adam', b1: 'Someone', gone: 'Someone' }]);
    await assert.rejects(h.admin("insert into public.user_profiles (user_id, preferred_name) values ($1, ' Bee ')", [b1]), { code: '23514' });
    await assert.rejects(h.admin('insert into public.user_profiles (user_id, preferred_name) values ($1, $2)', [b1, 'x'.repeat(41)]), { code: '23514' });
  } finally {
    await h.close();
  }
});

test('household_seed runs every module seed for the new household, and the audit log is append-only', async () => {
  const h = await createHouseholds();
  try {
    await h.as(null);
    await h.db.exec(`
      create table public.seed_calls (module text, household uuid);
      create function public.household_seed_beta(p uuid) returns void language sql set search_path = ''
        as $$ insert into public.seed_calls values ('beta', p) $$;
      create function public.household_seed_alpha(p uuid) returns void language sql set search_path = ''
        as $$ insert into public.seed_calls values ('alpha', p) $$;
      create function public.household_seed_ignored(p text) returns void language sql set search_path = ''
        as $$ insert into public.seed_calls values ('ignored', null) $$;
    `);
    await h.admin('select public.household_seed($1)', [h.B]);
    assert.deepEqual(await h.admin('select module, household from public.seed_calls'),
      [{ module: 'alpha', household: h.B }, { module: 'beta', household: h.B }]);
    await assert.rejects(h.admin('select public.household_seed(gen_random_uuid())'), { code: 'HH003' });

    await h.as('b1');
    await h.db.exec('reset role');
    await h.db.query("select public.platform_audit('member_invited', $1, $2, '{\"via\": \"test\"}')", [h.B, h.users.b2]);
    const [entry] = await h.admin("select actor, household_id, target_user, details from public.platform_audit_log where action = 'member_invited'");
    assert.deepEqual(entry, { actor: h.users.b1, household_id: h.B, target_user: h.users.b2, details: { via: 'test' } });
    await assert.rejects(h.admin("update public.platform_audit_log set action = 'changed' where action = 'member_invited'"), { code: 'HH002' });
    await assert.rejects(h.admin("delete from public.platform_audit_log where action = 'member_invited'"), { code: 'HH002' });
    await assert.rejects(h.admin('truncate public.platform_audit_log'), { code: 'HH002' });
  } finally {
    await h.close();
  }
});

test('leaks() finds IDs and names anywhere in a nested result', () => {
  assert.deepEqual(leaks({ list: [{ deep: ['x', { id: 'abc-1' }] }], name: 'Other home' }, ['abc-1', 'Our home', 'Other home', null]),
    ['abc-1', 'Other home']);
});
