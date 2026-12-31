import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('only members can use the shared list; completed trips are immutable', async () => {
  const db = new PGlite();
  try {
    const [alice, bob, outsider] = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`);
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to authenticated;
      create publication supabase_realtime;
    `);
    const migrate = async filename => db.exec(await readFile(new URL(`../../../supabase/migrations/${filename}`, import.meta.url), 'utf8'));
    await migrate('001_shopping_list_pal.sql');
    await migrate('002_remove_shopping_items.sql');
    for (const id of [alice, bob, outsider]) await db.query('insert into auth.users values ($1)', [id]);
    for (const id of [alice, bob]) await db.query('insert into public.shopping_members values ($1)', [id]);
    const as = async id => {
      await db.exec('reset role; set role authenticated;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    };
    const snapshot = async () => (await db.query('select public.shopping_snapshot() as data')).rows[0].data;

    await as(alice);
    const trip = (await snapshot()).tripId;
    await assert.rejects(db.query('select public.shopping_finish($1, true)', [trip]), { code: 'SL004' });
    await db.query("select public.shopping_save_item($1, null, 'Lemons', '2', 'unwaxed', 'produce')", [trip]);
    const item = (await snapshot()).items[0].id;
    await db.query("select public.shopping_save_item($1, null, 'Pears', '', '', 'produce')", [trip]);
    const removed = (await snapshot()).items.find(entry => entry.name === 'Pears').id;
    const beforeMigration = await snapshot();
    await db.exec('reset role');
    await migrate('003_shared_household_members.sql');
    await as(alice);
    assert.deepEqual(await snapshot(), beforeMigration);
    await assert.rejects(db.query('select * from public.household_members'), { code: '42501' });
    await db.exec('reset role');
    await db.query('delete from public.household_members where user_id = $1', [bob]);
    await as(bob);
    assert.equal((await snapshot()).member, false);
    await db.exec('reset role');
    await db.query('insert into public.household_members values ($1)', [bob]);
    await as(outsider);
    assert.deepEqual(await snapshot(), { member: false, tripId: null, items: [], history: [] });
    assert.deepEqual((await db.query('select * from public.shopping_items')).rows, []);
    await assert.rejects(db.query('select public.shopping_set_checked($1, $2, true)', [trip, item]), { code: '42501' });
    await assert.rejects(db.query('select public.shopping_remove_item($1, $2)', [trip, removed]), { code: '42501' });
    await db.exec('reset role; set role anon;');
    await assert.rejects(snapshot(), { code: '42501' });
    await assert.rejects(db.query('select public.household_is_member()'), { code: '42501' });

    await as(bob);
    assert.equal((await snapshot()).items[0].name, 'Lemons');
    await assert.rejects(db.query('update public.shopping_items set checked = true'), { code: '42501' });
    await assert.rejects(db.query('select public.shopping_finish($1, false)', [trip]), { code: 'SL002' });
    await db.query('select public.shopping_set_checked($1, $2, true)', [trip, item]);
    await db.query('select public.shopping_set_checked($1, $2, true)', [trip, item]);
    await db.query('select public.shopping_remove_item($1, $2)', [trip, removed]);
    await db.query('select public.shopping_remove_item($1, $2)', [trip, removed]);
    assert.equal((await db.query('select items_revision from public.shopping_trips where id = $1', [trip])).rows[0].items_revision, 1);
    await assert.rejects(db.query('select public.shopping_set_checked($1, $2, true)', [trip, removed]), { code: 'SL003' });
    await assert.rejects(db.query("select public.shopping_save_item($1, $2, 'Pear', '', '', 'produce')", [trip, removed]), { code: 'SL003' });
    await as(alice);
    assert.deepEqual((await snapshot()).items.map(entry => entry.id), [item]);
    assert.equal((await snapshot()).items[0].checked, true);
    await db.query('select public.shopping_finish($1, false)', [trip]);
    await assert.rejects(db.query('select public.shopping_finish($1, true)', [trip]), { code: 'SL001' });
    await assert.rejects(db.query('select public.shopping_set_checked($1, $2, false)', [trip, item]), { code: 'SL001' });
    const finished = await snapshot();
    assert.notEqual(finished.tripId, trip);
    assert.deepEqual(finished.items, []);
    assert.equal(finished.history[0].bought, 1);
    assert.equal(finished.history[0].total, 1);
    assert.deepEqual((await db.query('select id from public.shopping_items where trip_id = $1', [trip])).rows, [{ id: item }]);
    assert.ok(Date.parse(finished.history[0].completed_at));
    assert.equal((await db.query('select checked from public.shopping_items where id = $1', [item])).rows[0].checked, true);
    await as(outsider);
    assert.deepEqual((await snapshot()).history, []);
  } finally {
    await db.close();
  }
});
