import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { OUR_HOME } from '../../shared/tests/households.mjs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('only an approved user with a live session under eight hours can access household APIs', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create table auth.users (id uuid primary key, raw_user_meta_data jsonb not null default '{}');
      create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null);
      create function auth.jwt() returns jsonb language sql stable as $$
        select current_setting('request.jwt.claims', true)::jsonb
      $$;
      create function auth.uid() returns uuid language sql stable as $$
        select (auth.jwt()->>'sub')::uuid
      $$;
      create publication supabase_realtime;
    `);
    const migrations = new URL('../../supabase/migrations/', import.meta.url);
    for (const file of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    }
    const [alice, outsider, recent, expired, missing] = [1, 2, 3, 4, 5].map(n => `00000000-0000-4000-8000-00000000000${n}`);
    await db.query('insert into auth.users values ($1), ($2)', [alice, outsider]);
    await db.query('insert into public.household_members (user_id, household_id) values ($1, $2)', [alice, OUR_HOME]);
    await db.query(`insert into auth.sessions values
      ($1, $3, now() - interval '7 hours 59 minutes'),
      ($2, $3, now() - interval '8 hours')`, [recent, expired, alice]);
    const accessAs = async (user, session) => {
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: user, session_id: session })]);
      return (await db.query(`select public.household_session() as status,
        public.household_is_member() as allowed, public.shopping_is_member() as shopping`)).rows[0];
    };
    await db.exec('set role anon;');
    await assert.rejects(db.query('select public.household_session()'), { code: '42501' });
    await db.exec('reset role; set role authenticated;');
    const active = await accessAs(alice, recent);
    assert.equal(active.allowed, true);
    assert.equal(active.shopping, true);
    assert.equal(active.status.member, true);
    assert.ok(active.status.remaining_ms > 0 && active.status.remaining_ms <= 60_000);
    assert.deepEqual(await accessAs(alice, expired), { status: { member: true, remaining_ms: 0 }, allowed: false, shopping: false });
    const signedOut = { status: { member: false, remaining_ms: null }, allowed: false, shopping: false };
    assert.deepEqual(await accessAs(alice, missing), signedOut);
    assert.deepEqual(await accessAs(outsider, recent), signedOut);
    await db.exec('reset role;');
    await db.query('delete from public.household_members where user_id = $1', [alice]);
    await db.exec('set role authenticated;');
    const removed = await accessAs(alice, recent);
    assert.equal(removed.status.member, false);
    assert.equal(removed.allowed, false);
  } finally {
    await db.close();
  }
});
