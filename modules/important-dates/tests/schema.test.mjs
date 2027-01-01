import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { OUR_HOME } from '../../../shared/tests/households.mjs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { authSessions } from '../../../shared/tests/auth-fixture.mjs';

test('only approved household members can share valid dates', async () => {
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

    await as(alice);
    const add = (day, month, year = null, kind = 'Birthday', label = 'Alex') => db.query(
      'insert into public.important_dates (label, kind, day, month, original_year) values ($1, $2, $3, $4, $5) returning id',
      [label, kind, day, month, year],
    );
    const [birthday] = (await add(29, 2, 2000)).rows;
    const [anniversary] = (await add(29, 2, null, 'Anniversary')).rows;
    for (const values of [[29, 2, 1900], [31, 4], [1, 13], [0, 1], [1, 1, 0], [1, 1, null, 'Holiday'], [1, 1, null, 'Other', '  ']]) {
      await assert.rejects(add(...values), { code: '23514' });
    }

    await as(bob);
    assert.equal((await db.query('select id from public.important_dates')).rows.length, 2);
    await assert.rejects(db.query('update public.important_dates set original_year = 1999 where id = $1', [birthday.id]), { code: '23514' });
    await db.query("update public.important_dates set label = 'Alex birthday' where id = $1", [birthday.id]);
    await db.query('delete from public.important_dates where id = $1', [anniversary.id]);

    await as(outsider);
    assert.deepEqual((await db.query('select id from public.important_dates')).rows, []);
    await assert.rejects(add(1, 1), { code: '42501' });
    assert.equal((await db.query('delete from public.important_dates where id = $1 returning id', [birthday.id])).rows.length, 0);
    assert.equal((await db.query("update public.important_dates set label = 'Changed' where id = $1 returning id", [birthday.id])).rows.length, 0);
    await db.exec('reset role; set role anon');
    await assert.rejects(db.query('select id from public.important_dates'), { code: '42501' });

    await as(alice);
    assert.deepEqual((await db.query('select id, label from public.important_dates')).rows, [{ id: birthday.id, label: 'Alex birthday' }]);
  } finally {
    await db.close();
  }
});

test('each household sees and changes only its own dates', async () => {
  const { createHouseholds, leaks } = await import('../../../shared/tests/households.mjs');
  const h = await createHouseholds();
  try {
    const { A, B } = h;
    const add = (user, label, household) => h.one(user,
      `insert into public.important_dates (label, kind, month, day${household ? ', household_id' : ''})
       values ($1, 'Birthday', 5, 4${household ? ', $2' : ''}) returning id, household_id`, household ? [label, household] : [label]);
    const list = user => h.sql(user, 'select id, label, household_id from public.important_dates order by label');

    const ours = await add('a2', 'Gran');
    assert.equal(ours.household_id, A);
    const theirs = await add('b1', 'Uncle Bob');
    assert.equal(theirs.household_id, B);

    for (const user of ['b1', 'b2']) {
      const rows = await list(user);
      assert.deepEqual(rows.map(row => row.id), [theirs.id]);
      assert.deepEqual(leaks(rows, [ours.id, 'Gran', A]), []);
      assert.deepEqual(await h.sql(user, "update public.important_dates set label = 'Changed' where id = $1 returning id", [ours.id]), []);
      assert.deepEqual(await h.sql(user, 'delete from public.important_dates where id = $1 returning id', [ours.id]), []);
    }
    await assert.rejects(add('b2', 'Forged', A), { code: '42501' });
    await assert.rejects(h.sql('b2', 'update public.important_dates set household_id = $2 where id = $1', [theirs.id, A]),
      { code: '42501' });
    for (const user of ['a1', 'a2']) assert.deepEqual((await list(user)).map(row => row.id), [ours.id]);
    assert.deepEqual(await list('outsider'), []);
    await assert.rejects(add('outsider', 'Nobody'));
    await h.expireSession('b2');
    assert.deepEqual(await list('b2'), []);

    assert.deepEqual(await h.admin('select id, label, household_id from public.important_dates order by label'), [
      { id: ours.id, label: 'Gran', household_id: A },
      { id: theirs.id, label: 'Uncle Bob', household_id: B },
    ]);
  } finally {
    await h.close();
  }
});

test('existing dates move to "Our home" unchanged', async () => {
  const { OUR_HOME, applyMigrations, supabaseShell } = await import('../../../shared/tests/households.mjs');
  const db = new PGlite();
  try {
    await supabaseShell(db);
    await applyMigrations(db, { before: 23 });
    await db.exec(`insert into public.important_dates (label, kind, month, day, original_year)
      values ('Alex', 'Birthday', 2, 29, 2000), ('Wedding', 'Anniversary', 6, 1, null)`);
    const before = (await db.query('select * from public.important_dates order by label')).rows;
    await applyMigrations(db, { from: 23 });
    const after = (await db.query('select * from public.important_dates order by label')).rows;
    assert.deepEqual(after, before.map(row => ({ ...row, household_id: OUR_HOME })));
  } finally {
    await db.close();
  }
});
