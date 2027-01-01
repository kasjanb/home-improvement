import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, createHouseholds, migrationFiles, OUR_HOME, supabaseShell } from '../../../shared/tests/households.mjs';

test('dictionary only exposes own votes, curated rows, and thresholded names and categories', async () => {
  const h = await createHouseholds();
  try {
    const suggest = (user, prefix) => h.sql(user, 'select * from public.shopping_dictionary_suggest($1)', [prefix]);
    const category = async (user, name) => (await h.one(user, 'select public.shopping_dictionary_category($1) as category', [name])).category;
    const snapshot = async user => (await h.one(user, 'select public.shopping_snapshot() as snapshot')).snapshot;
    const tripA = (await snapshot('a1')).tripId;
    const save = (user, trip, name, aisle, item = null) => h.sql(user,
      "select public.shopping_save_item($1, $2, $3, 'private quantity', 'private variant', $4)",
      [trip, item, name, aisle]);
    const extraTrips = [];
    await h.admin('update public.platform_settings set multi_household_enabled = true where singleton');
    for (const name of ['Third home', 'Fourth home']) {
      const { id } = (await h.admin('insert into public.households (name) values ($1) returning id', [name]))[0];
      await h.admin('select public.household_seed($1)', [id]);
      const [{ id: trip }] = await h.admin('select id from public.shopping_trips where household_id = $1 and completed_at is null', [id]);
      extraTrips.push({ id, trip });
    }
    const add = ({ id, trip }, name, aisle) => h.admin(
      'insert into public.shopping_items (id, household_id, trip_id, name, category) values ($1, $2, $3, $4, $5)',
      [randomUUID(), id, trip, name, aisle]);
    const product = 'Zesty oat spread';

    await save('a1', tripA, product, 'misc');
    const item = (await snapshot('a1')).items.find(row => row.name === product);
    await save('a2', tripA, product, 'snacks', item.id);
    await save('a1', tripA, 'zesty oat spread', 'snacks');
    await save('a1', tripA, 'Zesty 123456 sauce', 'produce');
    await save('a1', tripA, `Zesty ${'x'.repeat(55)}`, 'produce');
    await save('a1', tripA, 'Zebra spread', 'other');
    await save('a1', tripA, 'mILK', 'misc');
    assert.deepEqual(await suggest('a2', ' zeST '), [{ name: 'zesty oat spread', category: 'snacks' }]);
    assert.deepEqual(await suggest('b2', 'ze'), []);
    assert.deepEqual(await suggest('a1', 'z'), []);
    assert.deepEqual(await suggest('a1', '%z'), []);
    assert.deepEqual(await suggest('b2', 'milk'), [{ name: 'Milk', category: 'other' }]);
    assert.equal(await category('b2', 'MILK'), 'other');
    assert.equal(await category('a1', product), null);

    await add(extraTrips[0], product, 'snacks');
    await add(extraTrips[0], 'Zebra spread', 'other');
    assert.deepEqual(await suggest('b2', 'ze'), []);
    assert.equal(await category('b2', product), null);
    await add(extraTrips[1], product, 'produce');
    await add(extraTrips[1], 'Zebra spread', 'other');
    await save('b1', (await snapshot('b1')).tripId, 'Zesty private B', 'misc');
    assert.deepEqual(await suggest('b2', 'ze'), [
      { name: 'Zesty private B', category: 'misc' },
      { name: 'Zebra spread', category: 'other' },
      { name: product, category: 'snacks' },
    ]);
    assert.equal(await category('b1', ' ZESTY  OAT SPREAD '), 'snacks');
    assert.deepEqual(await suggest('outsider', 'milk'), []);
    assert.equal(await category('outsider', 'milk'), null);
    for (const table of ['shopping_dictionary', 'shopping_dictionary_votes']) {
      await assert.rejects(h.sql('a1', `select * from public.${table}`), { code: '42501' });
    }
    await assert.rejects(h.sql('a1', "select public.shopping_dictionary_vote($1, 'Forged name', 'other')", [h.B]), { code: '42501' });
    const starter = await h.admin('select starter_category as category, count(*)::int as count from public.shopping_dictionary where starter_name is not null group by starter_category');
    assert.deepEqual(starter.map(row => row.category).sort(), ['chilled', 'home_use', 'misc', 'other', 'produce', 'snacks']);
    assert.ok(Math.abs(starter.reduce((total, row) => total + row.count, 0) - 200) <= 10);

    await h.admin('update public.platform_settings set dictionary_min_households = 4 where singleton');
    assert.deepEqual(await suggest('b2', 'ze'), [{ name: 'Zesty private B', category: 'misc' }]);
    await h.expireSession('b2');
    assert.deepEqual(await suggest('b2', 'ze'), []);
  } finally {
    await h.close();
  }
});

test('dictionary backfill casts just the founding household’s latest eligible vote per normalised name', async () => {
  const db = new PGlite();
  try {
    const file = (await migrationFiles()).find(name => name.endsWith('_shopping_dictionary.sql'));
    assert.ok(file);
    const number = Number(file.slice(0, 3));
    await supabaseShell(db);
    await applyMigrations(db, { before: number });
    await db.query(`
      insert into public.shopping_items (trip_id, household_id, name, category, created_at, carry_count)
      select t.id, t.household_id, x.name, x.category, x.created_at::timestamptz, x.carry_count
      from public.shopping_trips t cross join (values
        ('Bramley   apples', 'other', '2026-01-01', 0),
        ('Bramley apples', 'produce', '2026-01-02', 0),
        ('BRAMLEY APPLES', 'other', '2026-01-03', 1),
        ('Shop 123456 code', 'other', '2026-01-03', 0)
      ) x(name, category, created_at, carry_count)
      where t.household_id = $1 and t.completed_at is null
    `, [OUR_HOME]);
    await applyMigrations(db, { from: number, before: number + 1 });
    assert.deepEqual((await db.query('select name, category, households from public.shopping_dictionary where households > 0')).rows,
      [{ name: 'Bramley apples', category: 'produce', households: 1 }]);
  } finally {
    await db.close();
  }
});

test('shopping trips, list writes and repeat suggestions stay in their household', async () => {
  const h = await createHouseholds();
  try {
    const snapshot = async user => (await h.one(user, 'select public.shopping_snapshot() as snapshot')).snapshot;
    const add = (user, trip, name) => h.sql(user, "select public.shopping_save_item($1, null, $2, '2', '', 'produce')", [trip, name]);
    const a = (await snapshot('a1')).tripId;
    const b = (await snapshot('b1')).tripId;
    assert.ok(a && b && a !== b);

    await h.admin('select public.household_seed($1)', [h.B]);
    assert.equal((await snapshot('b2')).tripId, b);
    await assert.rejects(h.sql('b1', 'select public.household_seed_shopping_list($1)', [h.A]), { code: '42501' });
    await assert.rejects(h.admin('insert into public.shopping_trips (household_id) values ($1)', [h.B]), { code: '23505' });

    await add('a2', a, 'Private fennel');
    await add('b2', b, 'Other home apples');
    const before = await snapshot('a1');
    const [{ id: itemA }] = before.items;
    const [{ id: itemB }] = (await snapshot('b1')).items;
    const foreignActiveWrites = [
      ["select public.shopping_save_item($1, null, 'Pear', '', '', 'produce')", [a]],
      ["select public.shopping_save_item($1, $2, 'Pear', '', '', 'produce')", [a, itemA]],
      ['select public.shopping_set_checked($1, $2, true)', [a, itemA]],
      ['select public.shopping_remove_item($1, $2)', [a, itemA]],
      ['select public.shopping_finish($1, true)', [a]],
      ['select public.shopping_finish($1, false, true)', [a]],
    ];
    for (const [sql, params] of foreignActiveWrites) {
      await assert.rejects(h.sql('b2', sql, params), { code: 'SL001' });
    }
    for (const [sql] of foreignActiveWrites.slice(1, 4)) {
      await assert.rejects(h.sql('b1', sql, [b, itemA]), { code: 'SL003' });
    }
    assert.deepEqual(await h.sql('b1', 'select id from public.shopping_trips where id = $1', [a]), []);
    assert.deepEqual(await h.sql('b1', 'select id from public.shopping_items where trip_id = $1', [a]), []);
    assert.deepEqual(await h.sql('a1', 'select id from public.shopping_items where id = $1', [itemB]), []);
    const forged = "insert into public.shopping_items (household_id, trip_id, name, category) values ($1, $2, 'Banana', 'produce')";
    await assert.rejects(h.sql('b1', forged, [h.A, a]), { code: '42501' });
    await assert.rejects(h.admin(forged, [h.B, a]), { code: '23503' });

    await h.sql('b2', 'select public.shopping_finish($1, false, true)', [b]);
    const afterB = await snapshot('b1');
    assert.notEqual(afterB.tripId, b);
    assert.equal(afterB.householdId, h.B);
    assert.deepEqual(afterB.history.map(trip => trip.id), [b]);
    assert.deepEqual(afterB.items.map(item => [item.name, item.carry_count]), [['Other home apples', 1]]);
    assert.deepEqual(await snapshot('a1'), before);

    await h.sql('a2', 'select public.shopping_set_checked($1, $2, true)', [a, itemA]);
    await h.sql('a1', 'select public.shopping_finish($1, false)', [a]);
    const afterA = await snapshot('a1');
    const foreignPastWrites = [
      "select public.shopping_edit_past_item($1, $2, 'Pear', '', '', 'produce', true)",
      'select public.shopping_remove_past_item($1, $2)',
    ];
    for (const sql of foreignPastWrites) {
      await assert.rejects(h.sql('b2', sql, [a, itemA]), { code: 'SL009' });
      await assert.rejects(h.sql('b2', sql, [b, itemA]), { code: 'SL003' });
      await assert.rejects(h.sql('a1', sql, [b, itemB]), { code: 'SL009' });
    }
    assert.equal(afterA.householdId, h.A);
    assert.deepEqual(afterA.history.map(trip => [trip.id, trip.total, trip.bought]), [[a, 1, 1]]);
    assert.deepEqual(afterA.suggestions.map(item => item.name), ['Private fennel']);
    assert.deepEqual(await snapshot('a1'), afterA);
    assert.deepEqual(await snapshot('b2'), afterB);
    assert.deepEqual(h.leaks(afterB, [h.A, a, afterA.tripId, itemA, 'Private fennel']), []);
    assert.deepEqual(h.leaks(afterA, [h.B, b, afterB.tripId, itemB, 'Other home apples']), []);

    // Logging a shop creates a completed trip in the caller's household.
    const logged = await h.one('a1', `
      with trip as (select gen_random_uuid() as id)
      select id, public.shopping_save_spend(id, 0, true, 'Corner shop', (now() at time zone 'Europe/London')::date,
        850, 0, false, '[]'::jsonb) as revision from trip
    `);
    assert.equal(logged.revision, 1);
    assert.ok((await snapshot('a1')).history.some(trip => trip.id === logged.id));
    assert.deepEqual(await snapshot('b2'), afterB);

    const empty = { member: false, householdId: null, tripId: null, items: [], history: [], suggestions: [] };
    assert.deepEqual(await snapshot('outsider'), empty);
    await assert.rejects(add('outsider', a, 'Pear'), { code: '42501' });
    await h.expireSession('a1');
    assert.deepEqual(await snapshot('a1'), empty);
    await h.admin('update public.households set disabled_at = now() where id = $1', [h.B]);
    assert.deepEqual(await snapshot('b2'), empty);
    await assert.rejects(add('b2', afterB.tripId, 'Pear'), { code: '42501' });
  } finally {
    await h.close();
  }
});

test('existing shopping trips and items, including removals, are backfilled without changes', async () => {
  const db = new PGlite();
  try {
    await supabaseShell(db);
    const migration = (await migrationFiles()).find(name => name.endsWith('_households_shopping_list.sql'));
    assert.ok(migration);
    const number = Number(migration.slice(0, 3));
    await applyMigrations(db, { before: number });
    await db.exec(`
      insert into public.shopping_items (trip_id, name, category)
        select id, 'Active apples', 'produce' from public.shopping_trips where completed_at is null;
      with past as (
        insert into public.shopping_trips (completed_at) values (now()) returning id
      )
      insert into public.shopping_items (trip_id, name, category, checked, removed_at)
        select id, 'Past pears', 'produce', true, null from past
        union all select id, 'Removed pears', 'produce', false, now() from past;
    `);
    const tables = ['public.shopping_trips', 'public.shopping_items'];
    const rows = async () => Promise.all(tables.map(async table =>
      (await db.query(`select to_jsonb(t) - 'household_id' as data from ${table} t order by id`)).rows));
    const before = await rows();
    await applyMigrations(db, { from: number, before: number + 1 });
    assert.deepEqual(await rows(), before);
    for (const table of tables) {
      assert.deepEqual((await db.query(`select distinct household_id from ${table}`)).rows, [{ household_id: OUR_HOME }]);
    }
  } finally {
    await db.close();
  }
});

test('spending, prices, receipts and reports stay in their household', async () => {
  const h = await createHouseholds();
  try {
    const today = (await h.one(null, "select (now() at time zone 'Europe/London')::date::text as d")).d;
    const save = (user, trip, revision, log, store, paid, lines) => h.one(user,
      'select public.shopping_save_spend($1, $2, $3, $4, $5::date, $6, 0, true, $7::jsonb) as revision',
      [trip, revision, log, store, today, paid, JSON.stringify(lines)]);
    const receipt = (user, importId, trip, revision, log, store, lines) => h.one(user,
      'select public.shopping_save_receipt($1, $2, $3, $4, $5, $6::date, null, 0, true, $7::jsonb) as revision',
      [importId, trip, revision, log, store, today, JSON.stringify(lines)]);
    const read = async user => ({
      spending: (await h.one(user, 'select public.shopping_spending() as d')).d,
      report: (await h.one(user, 'select public.shopping_report($1::date - 31, $1::date) as d', [today])).d,
      context: (await h.one(user, "select public.shopping_receipt_context('Sainsbury''s') as d")).d,
      tables: await h.sql(user, `select 'store' as t, id::text, name as label from public.shopping_stores
        union all select 'product', id::text, name from public.shopping_products
        union all select 'spend', trip_id::text, null from public.shopping_spend
        union all select 'purchase', id::text, label from public.shopping_purchases
        union all select 'alias', product_id::text, receipt_key from public.shopping_receipt_aliases order by 1, 2, 3`),
    });

    // "Our home" keeps its stores; a new household starts with none.
    assert.deepEqual((await read('a1')).spending.stores, ["Sainsbury's", 'M&S']);
    assert.deepEqual((await read('b1')).spending.stores, []);
    await h.admin('select public.household_seed($1)', [h.B]);
    assert.deepEqual((await read('b1')).spending.stores, []);

    // A finishes a list and records its receipt, then logs a scanned shop.
    const a = (await h.one('a1', 'select public.shopping_snapshot() as s')).s.tripId;
    await h.sql('a1', "select public.shopping_save_item($1, null, 'Lemons', '2', 'Unwaxed', 'produce')", [a]);
    const [{ id: lemons }] = (await h.one('a1', 'select public.shopping_snapshot() as s')).s.items;
    await h.sql('a1', 'select public.shopping_finish($1, true)', [a]);
    assert.equal((await save('a2', a, 0, false, "Sainsbury's", 900, [{ item_id: lemons, amount_pence: 130 }])).revision, 1);
    const aLogged = randomUUID();
    const aImport = randomUUID();
    const aLines = [{ label: 'Secret saffron', category: 'other', receipt_label: 'JS SAFFRON', amount_pence: 700 }];
    assert.equal((await receipt('a1', aImport, aLogged, 0, true, "Sainsbury's", aLines)).revision, 1);
    const aProduct = (await h.one('a1', "select id from public.shopping_products where name = 'Secret saffron'")).id;
    const aBefore = await read('a1');
    assert.equal(aBefore.spending.week.spent_pence, 900 + 700);
    assert.deepEqual(aBefore.context.aliases.map(alias => alias.name), ['Secret saffron']);

    // B gets nothing of A's through tables or RPCs, and every write aimed at A's IDs fails as if they didn't exist.
    const b = (await h.one('b1', 'select public.shopping_snapshot() as s')).s.tripId;
    await h.sql('b1', "select public.shopping_save_item($1, null, 'Lemons', '', 'Unwaxed', 'produce')", [b]);
    const [{ id: bLemons }] = (await h.one('b1', 'select public.shopping_snapshot() as s')).s.items;
    await h.sql('b1', 'select public.shopping_finish($1, true)', [b]);
    const foreign = [
      [() => save('b1', a, 0, false, 'Corner shop', 100, []), 'SL006'],
      [() => save('b1', a, 1, false, 'Corner shop', 100, []), 'SL006'],
      [() => save('b2', aLogged, 0, true, 'Corner shop', 100, []), 'SL006'],
      [() => save('b2', aLogged, 1, true, 'Corner shop', 100, []), 'SL006'],
      [() => h.sql('b1', 'select public.shopping_delete_spend($1, 1)', [a]), 'SL006'],
      [() => h.sql('b1', 'select public.shopping_delete_spend($1, 1)', [aLogged]), 'SL006'],
      [() => receipt('b1', aImport, aLogged, 0, true, 'Corner shop', aLines), 'SL007'],
      [() => receipt('b1', aImport, b, 0, false, 'Corner shop', aLines), 'SL007'],
      [() => receipt('b2', randomUUID(), a, 1, false, 'Corner shop', aLines), 'SL006'],
      [() => save('b1', b, 0, false, 'Corner shop', null, [{ item_id: lemons, amount_pence: 1 }]), 'SL003'],
      [() => h.sql('b1', "select public.shopping_edit_past_item($1, $2, 'Pear', '', '', 'produce', true)", [a, lemons]), 'SL009'],
    ];
    for (const [write, code] of foreign) await assert.rejects(write(), { code });
    assert.deepEqual(await read('a1'), aBefore);
    assert.deepEqual((await h.one('b1', 'select public.shopping_trip_spend($1) as d', [a])).d, { lines: [] });
    assert.deepEqual((await h.one('b1', 'select public.shopping_product_prices($1) as d', [aProduct])).d, { product: null, prices: [] });
    assert.deepEqual(await h.sql('b1', 'select * from public.shopping_price_observations()'), []);
    assert.deepEqual(await h.sql('b1', 'select * from public.shopping_trip_totals() where trip_id = any($1)', [[a, aLogged]]), []);
    await assert.rejects(h.sql('b1', 'select * from public.shopping_receipt_imports'), { code: '42501' });
    await assert.rejects(h.sql('b1', "insert into public.shopping_stores (name) values ('Sneaky')"), { code: '42501' });

    // The same store and product names are separate rows in each household, and B's learning stays in B.
    assert.equal((await save('b1', b, 0, false, "sainsbury's", null, [{ item_id: bLemons, amount_pence: 90 }])).revision, 1);
    await receipt('b2', randomUUID(), randomUUID(), 0, true, "Sainsbury's",
      [{ label: 'Secret saffron', category: 'other', receipt_label: 'JS SAFFRON', amount_pence: 650 }]);
    const bAfter = await read('b1');
    assert.deepEqual(bAfter.spending.stores, ["sainsbury's"]);
    assert.equal(bAfter.spending.week.spent_pence, 90 + 650);
    assert.deepEqual(bAfter.context.aliases.map(alias => alias.name), ['Secret saffron']);
    assert.deepEqual(await h.admin(`select household_id = $1 as a, count(*)::int as n from public.shopping_stores
      where lower(name) = 'sainsbury''s' group by 1 order by 1`, [h.A]), [{ a: false, n: 1 }, { a: true, n: 1 }]);
    assert.equal((await h.one(null, "select count(distinct household_id)::int as n from public.shopping_products where name = 'Secret saffron'")).n, 2);
    const aRows = aBefore.tables.map(row => row.id);
    assert.deepEqual(h.leaks(bAfter, [h.A, a, aLogged, aImport, lemons, aProduct, ...aRows]), []);
    assert.deepEqual(await read('a1'), aBefore);
    assert.deepEqual(h.leaks(aBefore, [h.B, b, bLemons, ...bAfter.tables.map(row => row.id)]), []);
    // The platform admin is in "Our home" and sees none of B's spending either.
    assert.deepEqual(h.leaks(await read('a1'), [h.B, b, ...bAfter.tables.map(row => row.id)]), []);

    // Editing past trips in "Our home" keeps its price history there.
    await h.sql('a1', "select public.shopping_edit_past_item($1, $2, 'Lemons', '4', 'Unwaxed', 'produce', true)", [a, lemons]);
    assert.equal((await h.one('a1', 'select public.shopping_trip_spend($1) as d', [a])).d.lines[0].label, 'Lemons');
    await h.sql('a1', 'select public.shopping_remove_past_item($1, $2)', [a, lemons]);
    assert.equal((await h.one('a1', 'select public.shopping_spending() as d')).d.week.spent_pence, 900 + 700);
    assert.deepEqual((await read('b1')).tables, bAfter.tables);

    // Forged rows can't point at another household's trip, store, product or item.
    const bStore = bAfter.tables.find(row => row.t === 'store').id;
    const bProduct = bAfter.tables.find(row => row.t === 'product' && row.label === 'Lemons').id;
    const aNext = (await h.one('a1', 'select public.shopping_snapshot() as s')).s.tripId;
    await assert.rejects(h.admin('insert into public.shopping_spend (household_id, trip_id, store_id, purchased_on) values ($1, $2, $3, now())',
      [h.B, aNext, bStore]), { code: '23503' });
    await assert.rejects(h.admin(`insert into public.shopping_purchases (household_id, trip_id, product_id, position, label, category, amount_pence)
      values ($1, $2, $3, 9, 'x', 'other', 1)`, [h.B, b, aProduct]), { code: '23503' });
    await assert.rejects(h.admin(`insert into public.shopping_purchases (household_id, trip_id, item_id, product_id, position, label, category, amount_pence)
      values ($1, $2, $3, $4, 9, 'x', 'other', 1)`, [h.B, b, lemons, bProduct]), { code: '23503' });
    await assert.rejects(h.admin("insert into public.shopping_receipt_aliases (household_id, store_id, receipt_key, product_id) values ($1, $2, 'X', $3)",
      [h.B, bStore, aProduct]), { code: '23503' });

    // Signed out, outsiders and disabled households get nothing.
    for (const user of ['outsider']) {
      await assert.rejects(save(user, b, 1, false, 'Corner shop', 1, []), { code: '42501' });
      await assert.rejects(receipt(user, randomUUID(), b, 1, false, 'Corner shop', []), { code: '42501' });
      assert.equal((await h.one(user, "select public.shopping_receipt_context('Sainsbury''s') as d")).d, null);
      assert.deepEqual((await h.one(user, 'select public.shopping_spending() as d')).d.trips, []);
    }
    await h.admin('update public.households set disabled_at = now() where id = $1', [h.B]);
    assert.deepEqual((await read('b1')).tables, []);
  } finally {
    await h.close();
  }
});

test('scans stop at the whole-app daily cap and when a household turns scanning off', async () => {
  const h = await createHouseholds();
  try {
    await h.admin('create role service_role');
    await h.admin('grant execute on function public.shopping_scan_refund(uuid, date, text) to service_role');
    const reserve = (user, kind = 'receipt') => h.one(user, 'select public.shopping_scan_reserve($1) as r', [kind]).then(row => row.r);
    await h.admin('update public.platform_settings set daily_receipt_scan_cap = 2, daily_card_scan_cap = 1 where singleton');

    assert.equal((await reserve('a1')).left, 19);
    const second = await reserve('b1');
    assert.equal(second.left, 19);
    await assert.rejects(reserve('b2'), { code: 'SL010', message: /receipt scan limit/ });
    await assert.rejects(reserve('a2'), { code: 'SL010' });
    // A rejected reservation isn't counted, and a refunded failed read frees room under the cap.
    assert.equal((await h.one(null, "select sum(scans)::int as n from public.shopping_scan_usage where kind = 'receipt'")).n, 2);
    await h.as(null);
    await h.db.exec('set role service_role');
    assert.equal((await h.db.query('select public.shopping_scan_refund($1, $2, $3) as ok', [second.user, second.day, 'receipt'])).rows[0].ok, true);
    assert.equal((await reserve('b2')).left, 19);
    assert.equal((await reserve('a1', 'recipe_card')).left, 49);
    await assert.rejects(reserve('b1', 'recipe_card'), { code: 'SL010', message: /card scan limit/ });
    await assert.rejects(h.sql('b1', "select public.shopping_scan_allowance('receipt')"), { code: 'SL010' });

    // Per-person limits still apply under a generous cap.
    await h.admin('update public.platform_settings set daily_receipt_scan_cap = 1000 where singleton');
    for (let n = 0; n < 19; n++) await reserve('a1');
    await assert.rejects(reserve('a1'), { code: 'SL008' });

    // The household switch turns scanning off for B only.
    await h.admin('update public.households set scans_enabled = false where id = $1', [h.B]);
    await assert.rejects(reserve('b1'), { code: 'SL011' });
    await assert.rejects(reserve('b2', 'recipe_card'), { code: 'SL011' });
    assert.equal((await reserve('a2')).left, 19);
    await assert.rejects(reserve('outsider'), { code: '42501' });
  } finally {
    await h.close();
  }
});

test('existing spending, prices and receipt names are backfilled into "Our home" without changes', async () => {
  const db = new PGlite();
  try {
    await supabaseShell(db);
    const migration = (await migrationFiles()).find(name => name.endsWith('_households_shopping_spending.sql'));
    assert.ok(migration);
    const number = Number(migration.slice(0, 3));
    await applyMigrations(db, { before: number });
    await db.exec(`
      with trip as (insert into public.shopping_trips (household_id, completed_at) values ('${OUR_HOME}', now()) returning id),
      item as (insert into public.shopping_items (household_id, trip_id, name, category, checked)
        select '${OUR_HOME}', id, 'Lemons', 'produce', true from trip returning id, trip_id),
      store as (select id from public.shopping_stores where name = 'M&S'),
      product as (insert into public.shopping_products (name, category) values ('Lemons', 'produce') returning id),
      spend as (insert into public.shopping_spend (trip_id, store_id, purchased_on, paid_pence)
        select trip.id, store.id, current_date, 130 from trip, store returning trip_id),
      purchase as (insert into public.shopping_purchases (trip_id, item_id, product_id, position, label, category, amount_pence)
        select spend.trip_id, item.id, product.id, 1, 'Lemons', 'produce', 130 from spend, item, product returning id),
      alias as (insert into public.shopping_receipt_aliases (store_id, receipt_key, product_id)
        select store.id, 'LEMONS', product.id from store, product returning store_id)
      insert into public.shopping_receipt_imports (id, trip_id, revision) select gen_random_uuid(), id, 1 from trip;
    `);
    const tables = ['shopping_stores', 'shopping_products', 'shopping_spend', 'shopping_purchases',
      'shopping_receipt_aliases', 'shopping_receipt_imports'];
    const rows = async () => Promise.all(tables.map(async table =>
      (await db.query(`select to_jsonb(t) - 'household_id' as data from public.${table} t order by 1`)).rows));
    const before = await rows();
    assert.ok(before.every(table => table.length > 0));
    await applyMigrations(db, { from: number, before: number + 1 });
    assert.deepEqual(await rows(), before);
    for (const table of tables) {
      assert.deepEqual((await db.query(`select distinct household_id from public.${table}`)).rows, [{ household_id: OUR_HOME }]);
    }

    // Supabase rejects UPDATE/DELETE without WHERE on API requests; PGlite doesn't, so check every shopping function.
    await applyMigrations(db, { from: number + 1 });
    const unsafe = (await db.query(`select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace and proname like 'shopping%'`)).rows
      .flatMap(({ proname, prosrc }) => (prosrc.match(/\b(update\s+public\.\w+\s+set|delete\s+from)\b[^;]*/gi) ?? [])
        .filter(statement => !/\bwhere\b/i.test(statement)).map(statement => `${proname}: ${statement.trim()}`));
    assert.deepEqual(unsafe, []);
  } finally {
    await db.close();
  }
});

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

async function household(migrations) {
  const db = new PGlite();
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
  for (const filename of migrations) {
    await db.exec(await readFile(new URL(`../../../supabase/migrations/${filename}`, import.meta.url), 'utf8'));
  }
  for (const id of [alice, bob, outsider]) await db.query('insert into auth.users values ($1)', [id]);
  for (const id of [alice, bob]) await db.query('insert into public.household_members values ($1)', [id]);
  const as = async id => {
    await db.exec('reset role; set role authenticated;');
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  };
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  return { db, alice, bob, outsider, as, one };
}

const base = ['001_shopping_list_pal.sql', '002_remove_shopping_items.sql', '003_shared_household_members.sql'];
const save = 'select public.shopping_save_spend($1, $2, $3, $4, $5, $6, $7, $8, $9) as revision';

test('records trip spending with week and month totals for members only', async () => {
  const { db, alice, bob, outsider, as, one } = await household([...base, '008_shopping_spending.sql']);
  try {
    await as(alice);
    const snapshot = async () => (await one('select public.shopping_snapshot() as data')).data;
    const trip = (await snapshot()).tripId;
    await db.query("select public.shopping_save_item($1, null, 'Lemons', '2', 'Unwaxed', 'produce')", [trip]);
    await db.query("select public.shopping_save_item($1, null, 'Salmon', '', '', 'chilled')", [trip]);
    const [lemons, salmon] = (await snapshot()).items.map(item => item.id);
    await assert.rejects(db.query(save, [trip, 0, false, "Sainsbury's", '2026-03-30', 500, 0, false, '[]']), { code: 'SL006' });
    await db.query('select public.shopping_finish($1, true)', [trip]);
    const next = (await snapshot()).tripId;
    await db.query("select public.shopping_save_item($1, null, 'Pears', '', '', 'produce')", [next]);
    const pears = (await snapshot()).items[0].id;

    await assert.rejects(db.query(save, [trip, 0, false, "Sainsbury's", '2026-03-30', null, 0, false, '[]']), { code: 'SL007' });
    await assert.rejects(db.query(save, [trip, 0, false, "Sainsbury's", '2026-03-30', null, 0, false,
      JSON.stringify([{ item_id: pears, amount_pence: 100 }])]), { code: 'SL003' });
    const lines = [
      { item_id: lemons, amount_pence: 130, quantity: 2, unit: 'each' },
      { item_id: salmon, amount_pence: 450, saving_pence: 50 },
      { label: 'Flowers', category: 'other', amount_pence: 400 },
    ];
    assert.equal((await one(save, [trip, 0, false, "sainsbury's ", '2026-03-30', 5240, 0, false, JSON.stringify(lines)])).revision, 1);
    await as(bob);
    await assert.rejects(db.query(save, [trip, 0, false, 'M&S', '2026-03-30', 5000, 0, false, '[]']), { code: 'SL005' });
    assert.equal((await one(save, [trip, 1, false, "Sainsbury's", '2026-03-30', 5240, 0, false, JSON.stringify(lines)])).revision, 2);
    assert.equal((await one('select count(*)::int as n from public.shopping_stores')).n, 2);
    assert.equal((await one('select spend_revision::int as n from public.shopping_trips where id = $1', [trip])).n, 2);
    const detail = (await one('select public.shopping_trip_spend($1) as data', [trip])).data;
    assert.deepEqual(detail.lines.map(line => [line.label, line.variant, line.amount_pence, Number(line.quantity)]),
      [['Lemons', 'Unwaxed', 130, 2], ['Salmon', '', 450, 1], ['Flowers', '', 400, 1]]);
    await assert.rejects(db.query('update public.shopping_spend set paid_pence = 1 where trip_id = $1', [trip]), { code: '42501' });

    // An extra with the same wording as a list item shares the exact product identity.
    const logged = '00000000-0000-4000-8000-0000000000aa';
    const extra = [{ label: ' lemons ', variant: 'UNWAXED', category: 'produce', amount_pence: 140 }];
    assert.equal((await one(save, [logged, 0, true, 'Co-op', '2026-04-05', null, -20, true, JSON.stringify(extra)])).revision, 1);
    await assert.rejects(db.query(save, [logged, 0, true, 'Co-op', '2026-04-05', null, -20, true, JSON.stringify(extra)]), { code: 'SL005' });
    assert.equal((await one('select count(distinct product_id)::int as n from public.shopping_purchases where label ilike $1', ['%lemons%'])).n, 1);

    // Without a receipt date, a trip finished at 23:30 UTC on Sunday 29 March is Monday in British Summer Time.
    await db.query('select public.shopping_finish($1, true)', [next]);
    const late = async time => {
      await db.exec('reset role');
      await db.query('update public.shopping_trips set completed_at = $2 where id = $1', [next, time]);
      await as(alice);
    };
    const spendingOn = async day => (await one('select public.shopping_spending($1) as data', [day])).data;
    await late('2026-03-29T23:30:00Z');
    const spending = await spendingOn('2026-04-02');
    assert.deepEqual(spending.week, { from: '2026-03-30', to: '2026-04-05', spent_pence: 5240 + 120, counted: 2, partial: 0, partial_pence: 0, unrecorded: 1 });
    assert.deepEqual([spending.month.from, spending.month.spent_pence, spending.month.unrecorded], ['2026-04-01', 120, 0]);
    assert.deepEqual(spending.stores.slice(0, 2), ['Co-op', "Sainsbury's"]);
    assert.equal(spending.last_store, 'Co-op');
    assert.equal(spending.trips.find(entry => entry.trip_id === logged).counted_pence, 120);
    await late('2026-03-29T22:30:00Z');
    assert.equal((await spendingOn('2026-04-02')).week.unrecorded, 0);
    assert.deepEqual([(await spendingOn('2026-03-29')).week.from, (await spendingOn('2026-03-29')).week.unrecorded], ['2026-03-23', 1]);

    await db.query('select public.shopping_delete_spend($1, 1)', [logged]);
    assert.equal((await one('select count(*)::int as n from public.shopping_trips where id = $1', [logged])).n, 0);
    await db.query('select public.shopping_delete_spend($1, 2)', [trip]);
    assert.equal((await one('select count(*)::int as n from public.shopping_trips where id = $1', [trip])).n, 1);
    assert.deepEqual((await one("select public.shopping_spending('2026-04-02') as data")).data.trips, []);

    await as(outsider);
    await assert.rejects(db.query(save, [trip, 0, false, 'M&S', '2026-03-30', 100, 0, false, '[]']), { code: '42501' });
    const hidden = (await one("select public.shopping_spending('2026-04-02') as data")).data;
    assert.deepEqual([hidden.trips, hidden.stores, hidden.week.unrecorded], [[], [], 0]);
    await db.exec('reset role; set role anon;');
    await assert.rejects(db.query("select public.shopping_spending()"), { code: '42501' });
  } finally {
    await db.close();
  }
});

test('compares prices with the last comparable purchase and reports spending', async () => {
  const { db, alice, outsider, as, one } = await household([...base, '008_shopping_spending.sql', '009_shopping_price_history.sql']);
  try {
    await as(alice);
    const ids = [1, 2, 3, 4].map(n => `00000000-0000-4000-8000-0000000000b${n}`);
    const line = (label, amount_pence, extra = {}) => ({ label, category: 'produce', amount_pence, ...extra });
    const shop = (trip, store, day, paid, adjust, complete, lines) =>
      db.query(save, [trip, 0, true, store, day, paid, adjust, complete, JSON.stringify(lines)]);
    await shop(ids[0], "Sainsbury's", '2026-03-02', 2000, 0, false, [
      line('Lemons', 130), line('Salmon', 650, { category: 'chilled' }), line('Bananas', 130, { quantity: 0.65, unit: 'kg' })]);
    await shop(ids[1], 'M&S', '2026-03-05', 300, 0, false, [line('Lemons', 200)]);
    await shop(ids[2], "Sainsbury's", '2026-03-09', null, -10, true, [
      line('Lemons', 140), line(' lemons', 140), line('Bananas', 190, { quantity: 1, unit: 'kg' })]);
    await shop(ids[3], "Sainsbury's", '2026-03-10', null, 0, false, [line('Bread', 100, { category: 'other' })]);

    const lines = (await one('select public.shopping_trip_spend($1) as data', [ids[2]])).data.lines;
    assert.deepEqual(lines.map(entry => [entry.label, Number(entry.unit_pence), Number(entry.previous_unit_pence), entry.previous_on]), [
      ['Lemons', 140, 130, '2026-03-02'], ['lemons', 140, 130, '2026-03-02'], ['Bananas', 190, 200, '2026-03-02']]);
    const lemons = lines[0].product_id;
    const history = (await one('select public.shopping_product_prices($1) as data', [lemons])).data;
    assert.equal(history.product.name, 'Lemons');
    assert.deepEqual(history.prices.map(price => [price.store, Number(price.quantity), Number(price.unit_pence), price.previous_unit_pence]),
      [["Sainsbury's", 2, 140, 130], ['M&S', 1, 200, null], ["Sainsbury's", 1, 130, null]]);

    const report = (await one("select public.shopping_report('2026-03-01', '2026-03-31') as data")).data;
    assert.deepEqual(report.total, { spent_pence: 2760, counted: 3, partial: 1, partial_pence: 100, unrecorded: 0, itemised_pence: 1580 });
    assert.deepEqual(report.stores, [{ store: "Sainsbury's", spent_pence: 2460, trips: 2 }, { store: 'M&S', spent_pence: 300, trips: 1 }]);
    assert.deepEqual(report.categories, [{ category: 'produce', spent_pence: 930 }, { category: 'chilled', spent_pence: 650 }]);
    assert.deepEqual(report.months.map(month => [month.month, month.spent_pence, month.trips]).slice(-2), [['2026-02-01', 0, 0], ['2026-03-01', 2760, 3]]);
    assert.equal(report.months.length, 6);
    assert.deepEqual(report.products.map(product => [product.name, product.trips]).slice(0, 2), [['Lemons', 3], ['Bananas', 2]]);
    assert.deepEqual([report.products[0].latest.store, Number(report.products[0].latest.unit_pence), Number(report.products[0].latest.previous_unit_pence)],
      ["Sainsbury's", 140, 130]);
    assert.equal((await one("select public.shopping_report('2026-04-01', '2026-04-30') as data")).data.total.spent_pence, 0);

    await as(outsider);
    const hidden = (await one("select public.shopping_report('2026-03-01', '2026-03-31') as data")).data;
    assert.deepEqual([hidden.total.spent_pence, hidden.stores, hidden.products], [0, [], []]);
    assert.deepEqual((await one('select public.shopping_product_prices($1) as data', [lemons])).data, { product: null, prices: [] });
    await db.exec('reset role; set role anon;');
    await assert.rejects(db.query("select public.shopping_report('2026-03-01', '2026-03-31')"), { code: '42501' });
  } finally {
    await db.close();
  }
});

test('limits daily scans, saves a reviewed receipt once and learns confirmed receipt names', async () => {
  const { db, alice, bob, outsider, as, one } = await household([...base, '008_shopping_spending.sql',
    '009_shopping_price_history.sql', '013_shopping_receipts.sql']);
  const receipt = 'select public.shopping_save_receipt($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as revision';
  try {
    await as(alice);
    for (let used = 1; used <= 20; used++) assert.equal((await one('select public.shopping_scan_allowance() as left')).left, 20 - used);
    await assert.rejects(db.query('select public.shopping_scan_allowance()'), { code: 'SL008' });
    await as(bob);
    assert.equal((await one('select public.shopping_scan_allowance() as left')).left, 19);
    await as(outsider);
    await assert.rejects(db.query('select public.shopping_scan_allowance()'), { code: '42501' });
    await db.exec('reset role');
    await db.query('select set_config($1, $2, false)', ['request.jwt.claim.sub', '']);
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select public.shopping_scan_allowance()'), { code: '42501' });
    await db.exec('reset role; set role anon;');
    await assert.rejects(db.query('select public.shopping_scan_allowance()'), { code: '42501' });

    await as(alice);
    const snapshot = async () => (await one('select public.shopping_snapshot() as data')).data;
    const trip = (await snapshot()).tripId;
    await db.query("select public.shopping_save_item($1, null, 'Milk', '', 'Semi skimmed 2 pints', 'chilled')", [trip]);
    const milk = (await snapshot()).items[0].id;
    await db.query('select public.shopping_finish($1, true)', [trip]);
    const imported = '00000000-0000-4000-8000-0000000000c1';
    const lines = JSON.stringify([
      { item_id: milk, receipt_label: 'js  semi skmd   milk 2pt', amount_pence: 165 },
      { label: 'Tulips', category: 'other', receipt_label: 'TULIPS 10 STEM', amount_pence: 400 },
      { label: 'Carrier bag', category: 'other', amount_pence: 10 },
    ]);
    const args = [imported, trip, 0, false, "Sainsbury's", '2026-03-30', 575, 0, true, lines];
    assert.equal((await one(receipt, args)).revision, 1);
    // A retry with the same import ID returns the same result without recording it again.
    assert.equal((await one(receipt, args)).revision, 1);
    assert.equal((await one('select count(*)::int as n from public.shopping_purchases where trip_id = $1', [trip])).n, 3);
    assert.equal((await one('select revision from public.shopping_spend where trip_id = $1', [trip])).revision, 1);
    await assert.rejects(db.query(receipt, [imported, '00000000-0000-4000-8000-0000000000c9', ...args.slice(2)]), { code: 'SL007' });

    const context = (await one("select public.shopping_receipt_context('sainsbury''s') as data")).data;
    assert.deepEqual(context.aliases.map(alias => [alias.receipt_key, alias.name, alias.variant, alias.confirmed]).sort(),
      [['JS SEMI SKMD MILK 2PT', 'Milk', 'Semi skimmed 2 pints', 1], ['TULIPS 10 STEM', 'Tulips', '', 1]]);
    assert.deepEqual(context.products.map(product => product.name).sort(), ['Carrier bag', 'Milk', 'Tulips']);
    assert.deepEqual((await one("select public.shopping_receipt_context('M&S') as data")).data.aliases, []);

    // A later confirmed review that reassigns the same printed name replaces the learned product.
    const logged = '00000000-0000-4000-8000-0000000000c2';
    await db.query(receipt, ['00000000-0000-4000-8000-0000000000c3', logged, 0, true, "Sainsbury's", '2026-04-02', 200, 0, true,
      JSON.stringify([{ label: 'Milk', variant: 'Whole 2 pints', category: 'chilled', receipt_label: 'JS SEMI SKMD MILK 2PT', amount_pence: 200 }])]);
    const relearned = (await one("select public.shopping_receipt_context('Sainsbury''s') as data")).data.aliases
      .find(alias => alias.receipt_key === 'JS SEMI SKMD MILK 2PT');
    assert.deepEqual([relearned.variant, relearned.confirmed], ['Whole 2 pints', 1]);
    await assert.rejects(db.query('delete from public.shopping_receipt_aliases where store_id is not null'), { code: '42501' });

    await as(outsider);
    assert.equal((await one("select public.shopping_receipt_context('Sainsbury''s') as data")).data, null);
    assert.deepEqual((await db.query('select * from public.shopping_receipt_aliases')).rows, []);
    await assert.rejects(db.query(receipt, ['00000000-0000-4000-8000-0000000000c4', logged, 1, false, 'M&S', '2026-04-02', 1, 0, false, '[]']), { code: '42501' });
  } finally {
    await db.close();
  }
});

test('finishing can carry unchecked items over to the next list while history keeps them', async () => {
  const { db, alice, bob, outsider, as, one } = await household([...base, '008_shopping_spending.sql',
    '009_shopping_price_history.sql', '013_shopping_receipts.sql', '014_shopping_carry_over.sql', '019_shopping_list_suggestions.sql']);
  try {
    // Supabase rejects UPDATE/DELETE without WHERE on API requests; PGlite doesn't, so check the function bodies.
    const unsafe = (await db.query(`select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace and proname like 'shopping%'`)).rows
      .flatMap(({ proname, prosrc }) => (prosrc.match(/\b(update\s+public\.\w+\s+set|delete\s+from)\b[^;]*/gi) ?? [])
        .filter(statement => !/\bwhere\b/i.test(statement)).map(statement => `${proname}: ${statement.trim()}`));
    assert.deepEqual(unsafe, []);
    await as(alice);
    const snapshot = async () => (await one('select public.shopping_snapshot() as data')).data;
    const add = (trip, name, quantity, variant, category) =>
      db.query('select public.shopping_save_item($1, null, $2, $3, $4, $5)', [trip, name, quantity, variant, category]);
    const trip = (await snapshot()).tripId;
    await add(trip, 'Lemons', '2', 'Unwaxed', 'produce');
    await add(trip, 'Salmon', '', 'Fillets', 'chilled');
    await add(trip, 'Pears', '', '', 'produce');
    await add(trip, 'Kitchen foil', '2 rolls', '', 'misc');
    // PGlite's clock has millisecond resolution, so space the items out to give the list a definite order.
    await db.exec('reset role');
    await db.query(`update public.shopping_items i set created_at = i.created_at + make_interval(secs => array_position($2::text[], i.name))
      where i.trip_id = $1`, [trip, ['Lemons', 'Salmon', 'Pears', 'Kitchen foil']]);
    await as(alice);
    assert.deepEqual((await snapshot()).items.map(item => item.name), ['Lemons', 'Salmon', 'Pears', 'Kitchen foil']);
    const ids = Object.fromEntries((await snapshot()).items.map(item => [item.name, item.id]));
    await db.query('select public.shopping_set_checked($1, $2, true)', [trip, ids.Lemons]);
    await db.query('select public.shopping_remove_item($1, $2)', [trip, ids.Pears]);

    await assert.rejects(db.query('select public.shopping_finish($1, false, false)', [trip]), { code: 'SL002' });
    await as(outsider);
    await assert.rejects(db.query('select public.shopping_finish($1, false, true)', [trip]), { code: '42501' });
    await db.exec('reset role; set role anon;');
    await assert.rejects(db.query('select public.shopping_finish($1, false, true)', [trip]), { code: '42501' });

    await as(bob);
    await db.query('select public.shopping_finish($1, false, true)', [trip]);
    await assert.rejects(db.query('select public.shopping_finish($1, true, true)', [trip]), { code: 'SL001' });
    const next = await snapshot();
    assert.notEqual(next.tripId, trip);
    assert.deepEqual(next.items.map(({ name, quantity, variant, category, checked, trip_id }) => ({ name, quantity, variant, category, checked, trip_id })), [
      { name: 'Salmon', quantity: '', variant: 'Fillets', category: 'chilled', checked: false, trip_id: next.tripId },
      { name: 'Kitchen foil', quantity: '2 rolls', variant: '', category: 'misc', checked: false, trip_id: next.tripId },
    ]);
    assert.equal(next.history[0].id, trip);
    assert.equal(next.history[0].total, 3);
    assert.equal(next.history[0].bought, 1);
    await db.exec('reset role');
    assert.deepEqual((await db.query('select name, checked from public.shopping_items where trip_id = $1 and removed_at is null order by created_at, id', [trip])).rows,
      [{ name: 'Lemons', checked: true }, { name: 'Salmon', checked: false }, { name: 'Kitchen foil', checked: false }]);

    await as(alice);
    let current = next;
    for (let count = 1; count <= 4; count++) {
      assert.deepEqual(current.items.map(item => item.carry_count), [count, count]);
      if (count < 4) {
        await db.query('select public.shopping_finish($1, false, true)', [current.tripId]);
        current = await snapshot();
      }
    }
    await db.query('select public.shopping_set_checked($1, $2, true)', [current.tripId, current.items[0].id]);
    await db.query('select public.shopping_finish($1, false, true)', [current.tripId]);
    current = await snapshot();
    assert.deepEqual(current.items.map(item => [item.name, item.carry_count]), [['Kitchen foil', 5]]);
    await add(current.tripId, 'Salmon', '3', 'fillets', 'chilled');
    await add(current.tripId, 'Crisps', '2 packs', 'Sea salt', 'snacks');
    assert.equal((await snapshot()).items.find(item => item.name === 'Salmon').carry_count, 0);
    // The original two-argument finish, used by cached app copies, still starts a blank list.
    await db.query('select public.shopping_finish($1, true)', [current.tripId]);
    const blank = await snapshot();
    assert.deepEqual(blank.items, []);
    assert.equal(blank.history[0].bought, 0);
    assert.deepEqual(blank.suggestions[0], { name: 'Salmon', quantity: '3', variant: 'fillets', category: 'chilled' });
    assert.deepEqual(blank.suggestions.map(item => item.name).sort(), ['Crisps', 'Kitchen foil', 'Lemons', 'Salmon']);

    // Reviewed receipts can save and learn products in the new categories.
    await db.query('select public.shopping_save_receipt($1, $2, 0, false, $3, $4, 450, 0, true, $5::jsonb)', [
      '00000000-0000-4000-8000-0000000000e1', trip, "Sainsbury's", '2026-04-02', JSON.stringify([
        { label: 'Kitchen foil', category: 'misc', receipt_label: 'KITCHEN FOIL', amount_pence: 200 },
        { label: 'Kitchen paper', category: 'home_use', receipt_label: 'KITCHEN PAPER', amount_pence: 250 },
      ]),
    ]);
    const context = (await one("select public.shopping_receipt_context('Sainsbury''s') as data")).data;
    assert.deepEqual(context.aliases.map(alias => [alias.name, alias.category]).sort(), [['Kitchen foil', 'misc'], ['Kitchen paper', 'home_use']]);
    await add(blank.tripId, 'Milk', '', '', 'chilled');
    await db.query('select public.shopping_set_checked($1, $2, true)', [blank.tripId, (await snapshot()).items[0].id]);
    await db.query('select public.shopping_finish($1, false, true)', [blank.tripId]);
    assert.deepEqual((await snapshot()).items, []);
    await as(outsider);
    assert.deepEqual((await snapshot()).suggestions, []);
  } finally {
    await db.close();
  }
});

test('fixes items on finished trips while keeping prices and totals consistent', async () => {
  const { db, alice, bob, outsider, as, one } = await household([...base, '008_shopping_spending.sql',
    '009_shopping_price_history.sql', '013_shopping_receipts.sql', '014_shopping_carry_over.sql', '015_shopping_edit_past_items.sql']);
  try {
    const unsafe = (await db.query(`select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace and proname like 'shopping%'`)).rows
      .flatMap(({ proname, prosrc }) => (prosrc.match(/\b(update\s+public\.\w+\s+set|delete\s+from)\b[^;]*/gi) ?? [])
        .filter(statement => !/\bwhere\b/i.test(statement)).map(statement => `${proname}: ${statement.trim()}`));
    assert.deepEqual(unsafe, []);
    await as(alice);
    const snapshot = async () => (await one('select public.shopping_snapshot() as data')).data;
    const edit = 'select public.shopping_edit_past_item($1, $2, $3, $4, $5, $6, $7)';
    const trip = (await snapshot()).tripId;
    for (const name of ['Carrot', 'Carrots', 'Spinach']) {
      await db.query("select public.shopping_save_item($1, null, $2, '', '', 'produce')", [trip, name]);
    }
    const ids = Object.fromEntries((await snapshot()).items.map(item => [item.name, item.id]));
    for (const id of Object.values(ids)) await db.query('select public.shopping_set_checked($1, $2, true)', [trip, id]);
    await assert.rejects(db.query(edit, [trip, ids.Carrot, 'Carrot', '', '', 'produce', true]), { code: 'SL009' });
    await db.query('select public.shopping_finish($1, false)', [trip]);
    await db.query(save, [trip, 0, false, "Sainsbury's", '2026-12-30', 250, 0, false,
      JSON.stringify([{ item_id: ids.Carrots, amount_pence: 60 }, { item_id: ids.Spinach, amount_pence: 150 }])]);

    // A duplicate with no price just disappears from the trip.
    await db.query('select public.shopping_remove_past_item($1, $2)', [trip, ids.Carrot]);
    await assert.rejects(db.query('select public.shopping_remove_past_item($1, $2)', [trip, ids.Carrot]), { code: 'SL003' });
    assert.deepEqual([(await snapshot()).history[0].total, (await snapshot()).history[0].bought], [2, 2]);
    // A priced item can't be marked not bought, but renaming moves its price history to the new name.
    await assert.rejects(db.query(edit, [trip, ids.Spinach, 'Spinach', '', '', 'produce', false]), { code: 'SL009' });
    await db.query(edit, [trip, ids.Carrots, 'Carrots', '1 kg', 'Loose', 'produce', true]);
    assert.deepEqual((await db.query('select label, variant from public.shopping_purchases where item_id = $1', [ids.Carrots])).rows,
      [{ label: 'Carrots', variant: 'Loose' }]);
    assert.equal((await one('select revision from public.shopping_spend where trip_id = $1', [trip])).revision, 2);
    // Removing a priced item keeps its price as an extra, so the trip total doesn't change.
    await as(bob);
    await db.query('select public.shopping_remove_past_item($1, $2)', [trip, ids.Spinach]);
    const spend = (await one('select public.shopping_trip_spend($1) as data', [trip])).data;
    assert.deepEqual(spend.lines.map(line => [line.label, line.item_id === null, line.amount_pence]), [['Carrots', false, 60], ['Spinach', true, 150]]);
    assert.equal((await one('select public.shopping_spending($1::date) as data', ['2026-12-31'])).data.week.spent_pence, 250);
    assert.deepEqual((await snapshot()).items, []);
    assert.equal((await snapshot()).history[0].total, 1);
    // Validation and access.
    await assert.rejects(db.query(edit, [trip, ids.Carrots, '  ', '', '', 'produce', true]), { code: 'SL007' });
    await as(outsider);
    await assert.rejects(db.query(edit, [trip, ids.Carrots, 'Carrots', '', '', 'produce', true]), { code: '42501' });
    await db.exec('reset role; set role anon;');
    await assert.rejects(db.query('select public.shopping_remove_past_item($1, $2)', [trip, ids.Carrots]), { code: '42501' });
  } finally {
    await db.close();
  }
});
