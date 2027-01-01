import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { OUR_HOME } from '../../../shared/tests/households.mjs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { authSessions } from '../../../shared/tests/auth-fixture.mjs';

test('approved members share contacts; other accounts cannot read or change them', async () => {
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
    const add = (name, category, notes = '') => db.query(`
      insert into public.contacts_trades_contacts (name, category, notes)
      values ($1, $2, $3) returning id
    `, [name, category, notes]);
    const list = () => db.query('select id, notes from public.contacts_trades_contacts');
    const update = (id, notes) => db.query(
      'update public.contacts_trades_contacts set notes = $2 where id = $1 returning id', [id, notes],
    );
    const remove = id => db.query('delete from public.contacts_trades_contacts where id = $1 returning id', [id]);

    await as(alice);
    const [{ id }] = (await add('Maple & Pipe', 'Trades')).rows;
    const [other] = (await add('Example HR', 'Work')).rows;
    await assert.rejects(add('\t', 'Health'), { code: '23514' });
    await assert.rejects(add('Bad category', 'Unknown'), { code: '23514' });
    await assert.rejects(add('Huge notes', 'Other', 'x'.repeat(4001)), { code: '23514' });

    await as(bob);
    assert.equal((await list()).rows.length, 2);
    assert.deepEqual((await update(id, 'Fixed the sink for £90.')).rows, [{ id }]);
    assert.deepEqual((await remove(other.id)).rows, [other]);

    await as(outsider);
    assert.deepEqual((await list()).rows, []);
    assert.deepEqual((await update(id, 'tampered')).rows, []);
    assert.deepEqual((await remove(id)).rows, []);
    await assert.rejects(add('Outsider', 'Work'), { code: '42501' });
    await db.exec('reset role; set role anon');
    await assert.rejects(list(), { code: '42501' });

    await as(alice);
    assert.deepEqual((await list()).rows, [{ id, notes: 'Fixed the sink for £90.' }]);
  } finally {
    await db.close();
  }
});

test('each household sees and changes only its own contacts', async () => {
  const { createHouseholds, leaks } = await import('../../../shared/tests/households.mjs');
  const h = await createHouseholds();
  try {
    const { A, B } = h;
    const add = (user, name, extra = '') => h.one(user,
      `insert into public.contacts_trades_contacts (name, category, notes${extra ? ', household_id' : ''})
       values ($1, 'Trades', 'private'${extra ? ', $2' : ''}) returning id, household_id`, extra ? [name, extra] : [name]);
    const list = user => h.sql(user, 'select id, name, notes, household_id from public.contacts_trades_contacts order by name');

    const ours = await add('a1', 'Our plumber');
    assert.equal(ours.household_id, A);
    const theirs = await add('b2', 'Their electrician');
    assert.equal(theirs.household_id, B);

    for (const user of ['b1', 'b2']) {
      const rows = await list(user);
      assert.deepEqual(rows.map(row => row.id), [theirs.id]);
      assert.deepEqual(leaks(rows, [ours.id, 'Our plumber', A]), []);
      assert.deepEqual(await h.sql(user, "update public.contacts_trades_contacts set notes = 'tampered' where id = $1 returning id", [ours.id]), []);
      assert.deepEqual(await h.sql(user, 'delete from public.contacts_trades_contacts where id = $1 returning id', [ours.id]), []);
    }
    // Forged or moved rows are rejected.
    await assert.rejects(add('b1', 'Forged', A), { code: '42501' });
    await assert.rejects(h.sql('b1', 'update public.contacts_trades_contacts set household_id = $2 where id = $1', [theirs.id, A]),
      { code: '42501' });
    // The platform admin, an outsider and an expired session get nothing of B's.
    for (const user of ['a1', 'a2']) assert.deepEqual((await list(user)).map(row => row.id), [ours.id]);
    assert.deepEqual(await list('outsider'), []);
    await assert.rejects(add('outsider', 'Nobody'));
    await h.expireSession('b1');
    assert.deepEqual(await list('b1'), []);
    await assert.rejects(add('b1', 'Expired'));

    assert.deepEqual(await h.admin('select id, notes, household_id from public.contacts_trades_contacts order by name'), [
      { id: ours.id, notes: 'private', household_id: A },
      { id: theirs.id, notes: 'private', household_id: B },
    ]);
  } finally {
    await h.close();
  }
});

test('existing contacts move to "Our home" unchanged', async () => {
  const { OUR_HOME, applyMigrations, supabaseShell } = await import('../../../shared/tests/households.mjs');
  const db = new PGlite();
  try {
    await supabaseShell(db);
    await applyMigrations(db, { before: 23 });
    await db.exec(`insert into public.contacts_trades_contacts (name, category, phone)
      values ('Dave', 'Trades', '07700 900123'), ('Surgery', 'Health', '')`);
    const before = (await db.query('select * from public.contacts_trades_contacts order by name')).rows;
    await applyMigrations(db, { from: 23 });
    const after = (await db.query('select * from public.contacts_trades_contacts order by name')).rows;
    assert.deepEqual(after, before.map(row => ({ ...row, household_id: OUR_HOME })));
  } finally {
    await db.close();
  }
});
