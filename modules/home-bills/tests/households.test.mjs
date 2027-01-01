import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, createHouseholds, migrationFiles, OUR_HOME, supabaseShell } from '../../../shared/tests/households.mjs';

const billsMigration = async () => (await migrationFiles()).find(file => file.endsWith('_home_bills_households.sql'));
const names = rows => rows.map(row => row.name).sort();

test('existing payers, categories and bills all move to "Our home" unchanged', async () => {
  const db = new PGlite();
  try {
    await supabaseShell(db);
    const file = await billsMigration();
    const number = Number(file.slice(0, 3));
    await applyMigrations(db, { before: number });
    await db.exec(`
      insert into auth.users (id) values ('00000000-0000-4000-8000-0000000000aa');
      insert into public.household_members (user_id) values ('00000000-0000-4000-8000-0000000000aa');
      insert into public.home_bills_payers (name) values ('Kasjan');
      insert into public.home_bills_categories (name) values ('Car');
      insert into public.home_bills_bills (name, amount_pence, category_id, payer_id, payment_day)
      select 'Fuel', 4000, c.id, p.id, 3 from public.home_bills_payers p, public.home_bills_categories c
      where p.name = 'Kasjan' and c.name = 'Car';
    `);
    const snapshot = async () => ({
      payers: (await db.query('select id, name from public.home_bills_payers order by id')).rows,
      categories: (await db.query('select id, name from public.home_bills_categories order by id')).rows,
      bills: (await db.query('select id, name, category_id, payer_id from public.home_bills_bills order by id')).rows,
    });
    const before = await snapshot();
    await applyMigrations(db, { from: number });
    assert.deepEqual(await snapshot(), before);
    for (const table of ['home_bills_payers', 'home_bills_categories', 'home_bills_bills']) {
      assert.deepEqual((await db.query(`select distinct household_id from public.${table}`)).rows, [{ household_id: OUR_HOME }]);
    }
    assert.deepEqual((await db.query('select count(*)::int as linked from public.home_bills_payers where user_id is not null')).rows,
      [{ linked: 0 }], 'existing members of "Our home" keep their payers as they were');
  } finally {
    await db.close();
  }
});

test('each household has its own bills, payers and categories, and members get linked payers', async () => {
  const h = await createHouseholds();
  try {
    const { users, sql, one, admin, leaks } = h;
    const view = user => sql(user, 'select id, name from public.home_bills_payers_view()');

    // B's seed: Joint, the four default categories and a payer for each member.
    assert.deepEqual(names(await view('b1')), ['Ben B', 'Beth B', 'Joint']);
    assert.deepEqual(names(await sql('b2', 'select name from public.home_bills_categories')),
      ['Household', 'Media', 'Mobiles', 'Subscriptions']);
    await admin('select public.household_seed($1)', [h.B]);
    assert.equal((await sql('b1', 'select id from public.home_bills_payers')).length, 3, 'the seed is idempotent');

    // A's data, including names B also uses.
    const aPayer = await one('a1', "insert into public.home_bills_payers (name) values ('Alice private') returning id");
    const aCategory = await one('a1', "insert into public.home_bills_categories (name) values ('Finance') returning id");
    const aBill = await one('a1', `insert into public.home_bills_bills (name, amount_pence, category_id, payer_id, payment_day)
      values ('Secret loan', 12345, $1, $2, 5) returning id, household_id`, [aCategory.id, aPayer.id]);
    assert.equal(aBill.household_id, h.A);
    const aIds = [aPayer.id, aCategory.id, aBill.id, 'Alice private', 'Secret loan', 'Alice A', 'Adam A'];

    // B sees none of it, in tables or the payer labels.
    for (const table of ['home_bills_payers', 'home_bills_categories', 'home_bills_bills']) {
      assert.deepEqual(leaks(await sql('b1', `select * from public.${table}`), aIds), []);
    }
    assert.deepEqual(leaks(await view('b2'), aIds), []);

    // Names are unique per household, not across households.
    const bCategory = await one('b1', "insert into public.home_bills_categories (name) values ('Finance') returning id");
    const bPayer = await one('b1', "insert into public.home_bills_payers (name) values ('Alice private') returning id");
    await assert.rejects(sql('b1', "insert into public.home_bills_categories (name) values ('finance')"), { code: '23505' });

    // B can't change, move or delete A's rows.
    for (const [table, id, patch] of [['home_bills_bills', aBill.id, 'amount_pence = 1'], ['home_bills_categories', aCategory.id, "name = 'Taken'"]]) {
      assert.deepEqual(await sql('b1', `update public.${table} set ${patch} where id = $1 returning id`, [id]), []);
      assert.deepEqual(await sql('b1', `delete from public.${table} where id = $1 returning id`, [id]), []);
    }
    await assert.rejects(sql('b1', "update public.home_bills_payers set name = 'Taken' where id = $1", [aPayer.id]), { code: '42501' });

    // B can't point at A's payer or category, or write rows into A.
    const addBill = (user, payer, category, household = null) => sql(user, `
      insert into public.home_bills_bills (name, amount_pence, category_id, payer_id, payment_day, household_id)
      values ('Probe', 100, $2, $1, 1, coalesce($3, public.current_household_id())) returning id`, [payer, category, household]);
    await assert.rejects(addBill('b1', aPayer.id, bCategory.id), { code: '23503' });
    await assert.rejects(addBill('b1', bPayer.id, aCategory.id), { code: '23503' });
    await assert.rejects(addBill('b1', aPayer.id, aCategory.id, h.A), { code: '42501' });
    await assert.rejects(sql('b1', "insert into public.home_bills_categories (name, household_id) values ('Forged', $1)", [h.A]), { code: '42501' });
    await assert.rejects(sql('b1', "insert into public.home_bills_payers (name, household_id) values ('Forged', $1)", [h.A]), { code: '42501' });
    const bBill = (await addBill('b1', bPayer.id, bCategory.id))[0];
    await assert.rejects(sql('b1', 'update public.home_bills_bills set household_id = $1 where id = $2', [h.A, bBill.id]), { code: '42501' });
    await assert.rejects(sql('b1', 'update public.home_bills_bills set payer_id = $1 where id = $2', [aPayer.id, bBill.id]), { code: '23503' });

    // Only the database links payers to people.
    await assert.rejects(sql('b1', "insert into public.home_bills_payers (name, user_id) values ('Impostor', $1)", [users.a1]), { code: '42501' });

    // Deleting B's "Finance" uncategorizes only B's bills.
    await sql('b1', 'delete from public.home_bills_categories where id = $1', [bCategory.id]);
    assert.equal((await one('b1', 'select category_id from public.home_bills_bills where id = $1', [bBill.id])).category_id, null);
    assert.deepEqual(await sql('a1', 'select amount_pence, category_id, payer_id from public.home_bills_bills'),
      [{ amount_pence: 12345, category_id: aCategory.id, payer_id: aPayer.id }]);
    assert.equal((await sql('a2', "select id from public.home_bills_categories where name = 'Finance'")).length, 1);

    // The platform admin (in A), an outsider and expired sessions see nothing of B.
    const bIds = [bBill.id, bPayer.id, 'Beth B', 'Ben B'];
    for (const user of ['a1', 'outsider']) {
      for (const table of ['home_bills_payers', 'home_bills_categories', 'home_bills_bills']) {
        assert.deepEqual(leaks(await sql(user, `select * from public.${table}`), bIds), []);
      }
      assert.deepEqual(leaks(await view(user), bIds), []);
    }
    assert.deepEqual(await view('outsider'), []);
    await h.expireSession('b2');
    assert.deepEqual(await view('b2'), []);
    assert.deepEqual(await sql('b2', 'select id from public.home_bills_bills'), []);
  } finally {
    await h.close();
  }
});

test('linked payer labels follow preferred names only while the person is a member', async () => {
  const h = await createHouseholds();
  try {
    const { users, sql, one, admin } = h;
    const label = async (user, id) => (await sql(user, 'select name from public.home_bills_payers_view() where id = $1', [id]))[0]?.name;
    const ben = await one(null, 'select id, name from public.home_bills_payers where user_id = $1', [users.b2]);
    assert.equal(ben.name, 'Ben B');

    await admin("insert into public.user_profiles (user_id, preferred_name) values ($1, 'Benny')", [users.b2]);
    assert.equal(await label('b1', ben.id), 'Benny');

    // Ben leaves: the payer keeps his bills and the name saved when he joined; his later names never show.
    await admin('delete from public.household_members where user_id = $1', [users.b2]);
    await admin("update public.user_profiles set preferred_name = 'Ben elsewhere' where user_id = $1", [users.b2]);
    assert.equal(await label('b1', ben.id), 'Ben B');

    // Rejoining links the same payer again rather than adding another.
    await admin("insert into public.household_members (user_id, household_id, role) values ($1, $2, 'member')", [users.b2, h.B]);
    assert.equal(await label('b1', ben.id), 'Ben elsewhere');
    assert.equal((await sql('b1', 'select id from public.home_bills_payers where user_id is not null')).length, 2);

    // A newcomer takes over an unlinked payer with their name, never "Joint"; a clash gets a number.
    const [carl, jo, beth] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await admin(`insert into auth.users (id, raw_user_meta_data) values
      ($1, '{"full_name":"Carl"}'), ($2, '{"full_name":"Joint"}'), ($3, '{"full_name":"Beth B"}')`, [carl, jo, beth]);
    const manual = await one('b1', "insert into public.home_bills_payers (name) values ('Carl') returning id");
    await admin(`insert into public.household_members (user_id, household_id) values ($1, $4), ($2, $4), ($3, $4)`, [carl, jo, beth, h.B]);
    const linked = Object.fromEntries((await admin('select user_id, id, name from public.home_bills_payers where household_id = $1', [h.B]))
      .filter(row => row.user_id).map(row => [row.user_id, row]));
    assert.equal(linked[carl].id, manual.id);
    assert.equal(linked[jo].name, 'Joint 2');
    assert.equal(linked[beth].name, 'Beth B 2');
    assert.equal((await admin("select user_id from public.home_bills_payers where household_id = $1 and name = 'Joint'", [h.B]))[0].user_id, null);
  } finally {
    await h.close();
  }
});
