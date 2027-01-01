import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { OUR_HOME } from '../../../shared/tests/households.mjs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { authSessions } from '../../../shared/tests/auth-fixture.mjs';

test('only approved household accounts share validated recipes and preserve step order', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.users (id uuid primary key, raw_user_meta_data jsonb not null default '{}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to authenticated;
      create publication supabase_realtime;
      ${authSessions}
    `);
    const migrations = new URL('../../../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    }

    const [alice, bob, outsider] = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`);
    await db.query('insert into auth.users (id) values ($1), ($2), ($3)', [alice, bob, outsider]);
    await db.query('insert into public.household_members (user_id, household_id) values ($1, $3), ($2, $3)', [alice, bob, OUR_HOME]);
    async function as(id) {
      await db.exec('reset role; set role authenticated;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    }

    const ingredients = [{ name: 'Pasta', quantity: '300 g', variant: 'fresh' }, { name: 'Basil', quantity: '', variant: '' }];
    const steps = ['Boil the water.', 'Cook the pasta.'];
    const add = (title = 'Basil pasta', servings = 2, rows = ingredients, instructions = steps) => db.query(`
      insert into public.meal_planner_recipes (title, servings, ingredients, steps)
      values ($1, $2, $3::jsonb, $4::text[]) returning id
    `, [title, servings, JSON.stringify(rows), instructions]);
    await as(alice);
    const [{ id }] = (await add()).rows;
    for (const args of [
      ['\n '], ['Pasta', 0], ['Pasta', 2, []], ['Pasta', 2, [{ ...ingredients[0], name: 7 }]],
      ['Pasta', 2, [{ ...ingredients[0], quantity: 'x'.repeat(25) }]],
      ['Pasta', 2, ingredients, []], ['Pasta', 2, ingredients, ['\t ']],
    ]) await assert.rejects(add(...args), { code: '23514' });

    const load = () => db.query('select title, servings, ingredients, steps from public.meal_planner_recipes');
    await as(bob);
    assert.deepEqual((await load()).rows, [{ title: 'Basil pasta', servings: 2, ingredients, steps }]);
    const reversed = [...steps].reverse();
    await db.query('update public.meal_planner_recipes set title = $1, steps = $2::text[] where id = $3', ['Fresh pasta', reversed, id]);

    await as(outsider);
    assert.deepEqual((await load()).rows, []);
    await assert.rejects(add(), { code: '42501' });
    assert.equal((await db.query('update public.meal_planner_recipes set servings = 1 where id = $1 returning id', [id])).rows.length, 0);
    await assert.rejects(db.query('delete from public.meal_planner_recipes where id = $1', [id]), { code: '42501' });
    await assert.rejects(db.query('select public.meal_planner_delete_recipe($1)', [id]), { code: '42501' });
    await db.exec('reset role; set role anon');
    await assert.rejects(load(), { code: '42501' });

    await as(alice);
    assert.deepEqual((await load()).rows, [{ title: 'Fresh pasta', servings: 2, ingredients, steps: reversed }]);
    await db.query('select public.meal_planner_delete_recipe($1)', [id]);
    assert.deepEqual((await load()).rows, []);
  } finally {
    await db.close();
  }
});

test('card and receipt scans have separate daily allowances, and only the server can refund one', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.users (id uuid primary key, raw_user_meta_data jsonb not null default '{}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to authenticated;
      create publication supabase_realtime;
      ${authSessions}
    `);
    const migrations = new URL('../../../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    }
    // Supabase's pg-safeupdate rejects UPDATE/DELETE without WHERE; PGlite doesn't, so check the scan functions.
    const unsafe = (await db.query(`select proname, prosrc from pg_proc
      where pronamespace = 'public'::regnamespace and proname like 'shopping_scan_%'`)).rows
      .flatMap(({ proname, prosrc }) => (prosrc.match(/\b(update\s+public\.\w+\s+set|delete\s+from)\b[^;]*/gi) ?? [])
        .filter(statement => !/\bwhere\b/i.test(statement)).map(statement => `${proname}: ${statement.trim()}`));
    assert.deepEqual(unsafe, []);

    const [alice, bob] = [1, 2].map(n => `00000000-0000-4000-8000-00000000000${n}`);
    await db.query('insert into auth.users (id) values ($1), ($2)', [alice, bob]);
    await db.query('insert into public.household_members (user_id, household_id) values ($1, $3), ($2, $3)', [alice, bob, OUR_HOME]);
    const as = async (role, id = '') => {
      await db.exec(`reset role; set role ${role};`);
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    };
    const left = async (kind) => (await db.query('select public.shopping_scan_allowance($1) as left', [kind])).rows[0].left;

    await as('authenticated', alice);
    for (let used = 1; used <= 50; used++) assert.equal(await left('recipe_card'), 50 - used);
    await assert.rejects(left('recipe_card'), { code: 'SL008', message: /50 card scans/ });
    assert.equal(await left('receipt'), 19, 'cards never use the receipt allowance');
    assert.equal((await db.query('select public.shopping_scan_allowance() as left')).rows[0].left, 18, 'no argument means a receipt');
    for (let used = 3; used <= 20; used++) await left('receipt');
    await assert.rejects(left('receipt'), { code: 'SL008', message: /20 receipt scans/ });
    await assert.rejects(left('menu'), { code: '22023' });
    const reservation = (await db.query("select public.shopping_scan_reserve('recipe_card') as r").catch(() => null));
    assert.equal(reservation, null, 'reserving past the limit fails too');
    const day = (await db.query("select (now() at time zone 'Europe/London')::date::text as day")).rows[0].day;

    const refund = (user, kind) => db.query('select public.shopping_scan_refund($1, $2, $3) as ok', [user, day, kind]);
    await assert.rejects(refund(alice, 'recipe_card'), { code: '42501' }, 'members cannot refund their own scans');
    await as('anon');
    await assert.rejects(refund(alice, 'recipe_card'), { code: '42501' });

    await as('service_role');
    assert.equal((await refund(alice, 'recipe_card')).rows[0].ok, true);
    await as('authenticated', alice);
    assert.equal(await left('recipe_card'), 0, 'the refunded scan can be used again');
    await assert.rejects(left('recipe_card'), { code: 'SL008' });

    await as('authenticated', bob);
    const [{ r }] = (await db.query("select public.shopping_scan_reserve('receipt') as r")).rows;
    assert.deepEqual(r, { left: 19, user: bob, day });
    await as('service_role');
    assert.equal((await refund(bob, 'receipt')).rows[0].ok, true);
    assert.equal((await refund(bob, 'receipt')).rows[0].ok, false, 'never below zero');
    assert.equal((await refund(bob, 'recipe_card')).rows[0].ok, false);
    await db.exec('reset role');
    assert.deepEqual((await db.query('select kind, scans from public.shopping_scan_usage where user_id = $1', [bob])).rows,
      [{ kind: 'receipt', scans: 0 }]);
  } finally {
    await db.close();
  }
});
