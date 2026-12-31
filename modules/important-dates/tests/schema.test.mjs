import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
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
    await db.query('insert into public.household_members values ($1), ($2)', [alice, bob]);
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
