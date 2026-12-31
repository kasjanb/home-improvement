import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('approved members share bills and payer labels; database enforces valid bills', async () => {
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

    await as(alice);
    const [joint] = (await db.query("select id from public.home_bills_payers where name = 'Joint'")).rows;
    const [payer] = (await db.query("insert into public.home_bills_payers (name) values ('Alice') returning id")).rows;
    await assert.rejects(db.query("insert into public.home_bills_payers (name) values ('alice')"), { code: '23505' });
    const add = (pence, day, month, kind = null, date = null, payerId = payer.id) => db.query(`
      insert into public.home_bills_bills
        (name, amount_pence, category, payer_id, payment_day, payment_month, reminder_kind, reminder_date)
      values ('Insurance', $1, 'Household', $2, $3, $4, $5, $6)
      returning id
    `, [pence, payerId, day, month, kind, date]);
    const [monthly] = (await add(1999, 31, null)).rows;
    const [annual] = (await add(25999, 29, 2, 'Renewal', '2028-02-29', joint.id)).rows;
    for (const values of [[0, 1, null], [100, 31, 4], [100, 1, 13], [100, 1, null, 'Review']]) {
      await assert.rejects(add(...values), { code: '23514' });
    }
    await assert.rejects(add(100, 1, 12, null, null, outsider), { code: '23503' });

    await as(bob);
    assert.equal((await db.query('select id from public.home_bills_bills')).rows.length, 2);
    await db.query('update public.home_bills_bills set amount_pence = 1200 where id = $1', [monthly.id]);
    await db.query('delete from public.home_bills_bills where id = $1', [annual.id]);

    await as(outsider);
    for (const table of ['home_bills_bills', 'home_bills_payers']) {
      assert.deepEqual((await db.query(`select id from public.${table}`)).rows, []);
    }
    await assert.rejects(add(100, 1, null), { code: '42501' });
    await assert.rejects(db.query("insert into public.home_bills_payers (name) values ('Outsider')"), { code: '42501' });
    assert.equal((await db.query('delete from public.home_bills_bills where id = $1 returning id', [monthly.id])).rows.length, 0);
    assert.equal((await db.query('update public.home_bills_bills set amount_pence = 1 where id = $1 returning id', [monthly.id])).rows.length, 0);
    await db.exec('reset role; set role anon');
    await assert.rejects(db.query('select id from public.home_bills_bills'), { code: '42501' });

    await as(alice);
    assert.deepEqual((await db.query('select id, amount_pence from public.home_bills_bills')).rows,
      [{ id: monthly.id, amount_pence: 1200 }]);
  } finally {
    await db.close();
  }
});
