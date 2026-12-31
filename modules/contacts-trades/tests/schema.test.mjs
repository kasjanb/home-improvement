import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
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
    await db.query('insert into public.household_members values ($1), ($2)', [alice, bob]);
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
