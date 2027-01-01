import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createHouseholds } from './households.mjs';

test('with invites enabled, every module respects household boundaries, including for the platform admin', async () => {
  const h = await createHouseholds();
  try {
    const { A, B, users, one, sql, admin, leaks } = h;
    await assert.rejects(admin('insert into public.household_members (user_id) values ($1)', [users.outsider]), { code: '23502' });

    const markers = {
      a: ['Rollout apple', 'Rollout shop A', 'Rollout task A', 'Rollout bill A', 'Rollout contact A', 'Rollout date A', 'Alice A'],
      b: ['Rollout pear', 'Rollout shop B', 'Rollout task B', 'Rollout bill B', 'Rollout contact B', 'Rollout date B', 'Beth B'],
    };
    for (const [user, key, household] of [['a2', 'a', A], ['b2', 'b', B]]) {
      const [item, store, task, bill, contact, date, person] = markers[key];
      const { trip } = await one(user, `select public.shopping_snapshot()->>'tripId' as trip`);
      await sql(user, "select public.shopping_save_item($1, null, $2, '', '', 'produce')", [trip, item]);
      await sql(user, `select public.shopping_save_receipt($1, $2, 0, true, $3,
        (now() at time zone 'Europe/London')::date, 200, 0, true, $4::jsonb)`,
        [randomUUID(), randomUUID(), store, JSON.stringify([{ label: item, receipt_label: item, category: 'produce', amount_pence: 200 }])]);
      await sql(user, 'select public.todo_create_task($1, false, $2, null, null, null, null, null)', [randomUUID(), task]);
      const payer = await one(user, 'select id from public.home_bills_payers_view() where name = $1', [person]);
      await sql(user, 'insert into public.home_bills_bills (name, amount_pence, payer_id, payment_day) values ($1, 200, $2, 1)', [bill, payer.id]);
      await sql(user, "insert into public.contacts_trades_contacts (name, category) values ($1, 'Trades')", [contact]);
      await sql(user, "insert into public.important_dates (label, kind, month, day) values ($1, 'birthday', 5, 4)", [date]);
      await sql(user, `insert into public.meal_planner_recipes (title, servings, ingredients, steps)
        values ($1, 2, $2::jsonb, array['Boil pasta'])`,
      [`Rollout recipe ${key}`, JSON.stringify([{ name: 'Pasta', quantity: '300 g', variant: '' }])]);
      markers[key].push(household, trip);
    }

    const reads = [
      ['shopping list RPC', 'select public.shopping_snapshot()', 0],
      ['shopping spending RPC', 'select public.shopping_spending()', 1],
      ['shopping report RPC', `select public.shopping_report(day, day) from (select (now() at time zone 'Europe/London')::date as day) d`, 1],
      ['shopping items', 'select * from public.shopping_items', 0],
      ['shopping purchases', 'select * from public.shopping_purchases', 0],
      ['To Do RPC', 'select public.todo_snapshot()', 2],
      ['Home Bills', 'select * from public.home_bills_bills', 3],
      ['Home Bills payer RPC', 'select * from public.home_bills_payers_view()', 6],
      ['Contacts', 'select * from public.contacts_trades_contacts', 4],
      ['Important Dates', 'select * from public.important_dates', 5],
    ];
    for (const [user, own, other] of [['a1', 'a', 'b'], ['a2', 'a', 'b'], ['b2', 'b', 'a']]) {
      for (const [surface, query, index] of reads) {
        const rows = await sql(user, query);
        assert.deepEqual(leaks(rows, [markers[own][index]]), [markers[own][index]], `${user}: own ${surface}`);
        assert.deepEqual(leaks(rows, markers[other]), [], `${user}: other ${surface}`);
      }
      assert.deepEqual(await sql(user, 'select title from public.meal_planner_recipes order by title'),
        [{ title: 'Rollout recipe a' }, { title: 'Rollout recipe b' }]);
      assert.deepEqual(await sql(user, "select * from public.shopping_dictionary_suggest('Rollout')"),
        [{ name: markers[own][0], category: 'produce' }]);
    }

    await h.as(null);
    await h.db.exec('set role anon');
    for (const [surface, query] of [...reads, ['shared recipes', 'select title from public.meal_planner_recipes'],
      ['product dictionary', "select * from public.shopping_dictionary_suggest('Rollout')"]]) {
      await assert.rejects(h.db.query(query), { code: '42501' }, `signed out: ${surface}`);
    }
  } finally {
    await h.close();
  }
});
