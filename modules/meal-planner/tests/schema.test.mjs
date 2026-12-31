import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('only approved household accounts share validated recipes and preserve step order', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key, raw_user_meta_data jsonb not null default '{}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to authenticated;
      create publication supabase_realtime;
    `);
    const migrations = new URL('../../../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    }

    const [alice, bob, outsider] = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`);
    await db.query('insert into auth.users (id) values ($1), ($2), ($3)', [alice, bob, outsider]);
    await db.query('insert into public.household_members values ($1), ($2)', [alice, bob]);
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
    for (const statement of [
      'update public.meal_planner_recipes set servings = 1 where id = $1 returning id',
      'delete from public.meal_planner_recipes where id = $1 returning id',
    ]) {
      assert.equal((await db.query(statement, [id])).rows.length, 0);
    }
    await db.exec('reset role; set role anon');
    await assert.rejects(load(), { code: '42501' });

    await as(alice);
    assert.deepEqual((await load()).rows, [{ title: 'Fresh pasta', servings: 2, ingredients, steps: reversed }]);
    await db.query('delete from public.meal_planner_recipes where id = $1', [id]);
    assert.deepEqual((await load()).rows, []);
  } finally {
    await db.close();
  }
});
