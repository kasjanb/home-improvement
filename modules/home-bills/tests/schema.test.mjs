import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { OUR_HOME } from '../../../shared/tests/households.mjs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { authSessions } from '../../../shared/tests/auth-fixture.mjs';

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
      ${authSessions}
    `);
    const migrations = new URL('../../../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
      if (file === '007_home_bills.sql') {
        await db.exec(`
          insert into public.home_bills_bills (name, amount_pence, category, payer_id, payment_day, reminder_kind, reminder_date)
          select 'Existing bill', 500, 'Media', id, 1, 'Renewal', date '2027-06-01'
          from public.home_bills_payers where name = 'Joint'
        `);
      }
    }
    const [legacy] = (await db.query(`
      select b.name, c.name as category, b.reminder_date::text, b.plan_end, b.skipped_months, b.archived_at
      from public.home_bills_bills b join public.home_bills_categories c on c.id = b.category_id
      where b.name = 'Existing bill'
    `)).rows;
    assert.deepEqual(legacy, { name: 'Existing bill', category: 'Media', reminder_date: '2027-06-01', plan_end: null, skipped_months: [], archived_at: null });
    await db.exec("delete from public.home_bills_bills where name = 'Existing bill'");
    const [alice, bob, outsider] = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`);
    await db.query('insert into auth.users (id) values ($1), ($2), ($3)', [alice, bob, outsider]);
    await db.query('insert into public.household_members (user_id, household_id) values ($1, $3), ($2, $3)', [alice, bob, OUR_HOME]);
    async function as(id) {
      await db.exec('reset role; set role authenticated;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    }

    await as(alice);
    const [joint] = (await db.query("select id from public.home_bills_payers where name = 'Joint'")).rows;
    const [payer] = (await db.query("insert into public.home_bills_payers (name) values ('Alice') returning id")).rows;
    const [category] = (await db.query("insert into public.home_bills_categories (name) values ('Finance') returning id")).rows;
    await assert.rejects(db.query("insert into public.home_bills_payers (name) values ('alice')"), { code: '23505' });
    await assert.rejects(db.query("insert into public.home_bills_categories (name) values ('finance')"), { code: '23505' });
    const add = (pence, day, month, kind = null, date = null, payerId = payer.id) => db.query(`
      insert into public.home_bills_bills
        (name, amount_pence, category_id, payer_id, payment_day, payment_month, reminder_kind, reminder_date)
      values ('Insurance', $1, $7, $2, $3, $4, $5, $6)
      returning id
    `, [pence, payerId, day, month, kind, date, category.id]);
    const [monthly] = (await add(1999, 31, null)).rows;
    const [annual] = (await add(25999, 29, 2, 'Renewal', '2028-02-29', joint.id)).rows;
    for (const values of [[0, 1, null], [100, 31, 4], [100, 1, 13], [100, 1, null, 'Review']]) {
      await assert.rejects(add(...values), { code: '23514' });
    }
    await assert.rejects(add(100, 1, 12, null, null, outsider), { code: '23503' });
    for (const patch of [
      'skipped_months = array[0, 12]', 'skipped_months = array[null]::smallint[]',
      "plan_start = date '2027-04-01'", "plan_start = date '2027-04-01', plan_end = date '2027-03-31'",
      'renewal_month = 4', "reminder_kind = 'Review', renewal_month = 4",
    ]) {
      await assert.rejects(db.query(`update public.home_bills_bills set ${patch} where id = $1`, [monthly.id]), { code: '23514' });
    }
    await assert.rejects(db.query('update public.home_bills_bills set skipped_months = array[1] where id = $1', [annual.id]), { code: '23514' });
    await db.query(`
      update public.home_bills_bills set
        skipped_months = array[2,3], plan_end = date '2027-06-30',
        reminder_kind = 'Renewal', renewal_month = 5, archived_at = now()
      where id = $1
    `, [monthly.id]);

    await as(bob);
    assert.equal((await db.query('select id from public.home_bills_bills')).rows.length, 2);
    await db.query('update public.home_bills_bills set amount_pence = 1200 where id = $1', [monthly.id]);
    await db.query('delete from public.home_bills_bills where id = $1', [annual.id]);
    await db.query("update public.home_bills_categories set name = 'Car finance' where id = $1", [category.id]);
    const [shared] = (await db.query(`
      select c.name, b.archived_at is not null as archived, b.skipped_months, b.renewal_month
      from public.home_bills_bills b join public.home_bills_categories c on c.id = b.category_id where b.id = $1
    `, [monthly.id])).rows;
    assert.deepEqual(shared, { name: 'Car finance', archived: true, skipped_months: [2, 3], renewal_month: 5 });
    await db.query('delete from public.home_bills_categories where id = $1', [category.id]);

    await as(outsider);
    for (const table of ['home_bills_bills', 'home_bills_payers', 'home_bills_categories']) {
      assert.deepEqual((await db.query(`select id from public.${table}`)).rows, []);
    }
    await assert.rejects(add(100, 1, null), { code: '42501' });
    await assert.rejects(db.query("insert into public.home_bills_payers (name) values ('Outsider')"), { code: '42501' });
    await assert.rejects(db.query("insert into public.home_bills_categories (name) values ('Outsider')"), { code: '42501' });
    assert.equal((await db.query("delete from public.home_bills_categories where name = 'Media' returning id")).rows.length, 0);
    assert.equal((await db.query('delete from public.home_bills_bills where id = $1 returning id', [monthly.id])).rows.length, 0);
    assert.equal((await db.query('update public.home_bills_bills set amount_pence = 1 where id = $1 returning id', [monthly.id])).rows.length, 0);
    await db.exec('reset role; set role anon');
    await assert.rejects(db.query('select id from public.home_bills_bills'), { code: '42501' });

    await as(alice);
    assert.deepEqual((await db.query('select id, amount_pence, category_id from public.home_bills_bills')).rows,
      [{ id: monthly.id, amount_pence: 1200, category_id: null }]);
  } finally {
    await db.close();
  }
});
