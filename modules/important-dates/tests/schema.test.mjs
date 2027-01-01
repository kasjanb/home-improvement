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
    const add = (day, month, year = null, kind = 'birthday', label = 'Alex') => db.query(
      'insert into public.important_dates (label, kind, day, month, original_year) values ($1, $2, $3, $4, $5) returning id',
      [label, kind, day, month, year],
    );
    const [birthday] = (await add(29, 2, 2000)).rows;
    const [anniversary] = (await add(29, 2, null, 'anniversary')).rows;
    for (const kind of ['holiday', 'bank_holiday', 'other']) await add(1, 5, null, kind, 'Trip');
    for (const values of [[29, 2, 1900], [31, 4], [1, 13], [0, 1], [1, 1, 0], [1, 1, null, 'Birthday'], [1, 1, null, 'Holidays'], [1, 1, null, 'other', '  ']]) {
      await assert.rejects(add(...values), { code: '23514' });
    }

    await as(bob);
    assert.equal((await db.query('select id from public.important_dates')).rows.length, 5);
    await db.query("delete from public.important_dates where label = 'Trip'");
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
       values ($1, 'birthday', 5, 4${household ? ', $2' : ''}) returning id, household_id`, household ? [label, household] : [label]);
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
    const keys = { Birthday: 'birthday', Anniversary: 'anniversary' };
    assert.deepEqual(after, before.map(row => ({ ...row, kind: keys[row.kind], household_id: OUR_HOME })));
  } finally {
    await db.close();
  }
});

test('notes and gift ideas are private to their author until shared, and never leave the household', async () => {
  const { createHouseholds, leaks } = await import('../../../shared/tests/households.mjs');
  const h = await createHouseholds();
  try {
    const { A, B, users } = h;
    const date = await h.one('a1', "insert into public.important_dates (label, kind, month, day) values ('Gran', 'birthday', 5, 4) returning id");
    const theirs = await h.one('b1', "insert into public.important_dates (label, kind, month, day) values ('Uncle', 'birthday', 6, 1) returning id");
    const note = await h.one('a1', `insert into public.important_date_notes (date_id, notes, gift_ideas)
      values ($1, 'Secret party', 'Garden voucher') returning id, author_id, household_id, shared`, [date.id]);
    assert.deepEqual({ ...note, id: undefined }, { id: undefined, author_id: users.a1, household_id: A, shared: false });
    const read = user => h.sql(user, 'select id, notes, gift_ideas from public.important_date_notes');
    const secrets = [note.id, 'Secret party', 'Garden voucher'];

    assert.deepEqual((await read('a1')).map(row => row.id), [note.id]);
    for (const user of ['a2', 'b1', 'b2', 'outsider']) {
      assert.deepEqual(leaks(await read(user), secrets), [], `${user} must not see a private note`);
      assert.deepEqual(await h.sql(user, "update public.important_date_notes set notes = 'x' where id = $1 returning id", [note.id]), []);
      assert.deepEqual(await h.sql(user, 'delete from public.important_date_notes where id = $1 returning id', [note.id]), []);
    }
    // Nobody can write a note as someone else, onto another household's date or into another household.
    await assert.rejects(h.sql('a2', 'insert into public.important_date_notes (date_id, notes, author_id) values ($1, $2, $3)',
      [date.id, 'Forged', users.a1]), { code: '42501' });
    await assert.rejects(h.sql('b1', 'insert into public.important_date_notes (date_id, notes) values ($1, $2)', [date.id, 'Sneaky']),
      { code: '23503' });
    await assert.rejects(h.sql('b1', 'insert into public.important_date_notes (date_id, notes, household_id) values ($1, $2, $3)',
      [date.id, 'Sneaky', A]), { code: '42501' });
    await assert.rejects(h.sql('b1', 'insert into public.important_date_notes (date_id, notes) values ($1, $2)', [theirs.id, '  ']),
      { code: '23514' });
    await assert.rejects(h.sql('a1', 'update public.important_date_notes set author_id = $2 where id = $1', [note.id, users.a2]),
      { code: '42501' });

    await h.sql('a1', 'update public.important_date_notes set shared = true where id = $1', [note.id]);
    assert.deepEqual((await read('a2')).map(row => row.notes), ['Secret party']);
    assert.deepEqual(await h.sql('a2', "update public.important_date_notes set notes = 'x' where id = $1 returning id", [note.id]), []);
    for (const user of ['b1', 'b2', 'outsider']) assert.deepEqual(leaks(await read(user), secrets), []);
    const bNote = await h.one('b2', "insert into public.important_date_notes (date_id, gift_ideas, shared) values ($1, 'Socks', true) returning household_id",
      [theirs.id]);
    assert.equal(bNote.household_id, B);
    assert.deepEqual(leaks(await read('a1'), ['Socks']), []);

    await h.expireSession('a1');
    assert.deepEqual(await read('a1'), []);
    await h.sql('a2', 'delete from public.important_dates where id = $1', [date.id]);
    assert.deepEqual(await h.admin('select household_id from public.important_date_notes'), [{ household_id: B }]);
  } finally {
    await h.close();
  }
});

test('owners choose their household bank holiday region; others only read their own', async () => {
  const { createHouseholds } = await import('../../../shared/tests/households.mjs');
  const h = await createHouseholds();
  try {
    const { A, B } = h;
    const region = user => h.sql(user, 'select household_id, bank_holiday_region from public.important_dates_settings');
    const set = (user, value) => h.sql(user,
      'update public.important_dates_settings set bank_holiday_region = $1 where household_id = (select public.current_household_id()) returning bank_holiday_region',
      [value]);
    assert.deepEqual(await region('a2'), [{ household_id: A, bank_holiday_region: 'england-and-wales' }]);
    assert.deepEqual(await region('b2'), [{ household_id: B, bank_holiday_region: 'england-and-wales' }]);
    assert.deepEqual(await region('outsider'), []);

    assert.deepEqual(await set('b2', null), []);
    assert.deepEqual(await set('b1', 'scotland'), [{ bank_holiday_region: 'scotland' }]);
    assert.deepEqual(await set('b1', null), [{ bank_holiday_region: null }]);
    await assert.rejects(set('b1', 'wales'), { code: '23514' });
    assert.deepEqual(await h.sql('b1', "update public.important_dates_settings set bank_holiday_region = 'scotland' where household_id = $1 returning 1", [A]), []);
    await assert.rejects(h.sql('b1', 'insert into public.important_dates_settings (household_id) values ($1)', [B]), { code: '42501' });
    assert.deepEqual(await region('a1'), [{ household_id: A, bank_holiday_region: 'england-and-wales' }]);
    assert.deepEqual(await region('b2'), [{ household_id: B, bank_holiday_region: null }]);
  } finally {
    await h.close();
  }
});
