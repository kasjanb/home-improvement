// Isolation harness for multiple households: an in-memory Supabase-like Postgres with every migration applied,
// the founding household "Our home" (A) and a second household (B), two people each, plus one approved nobody.
// Module tests sign in as B and check they can't read, change or point at A's data, and the reverse.
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

export const OUR_HOME = '00000000-0000-4000-8000-000000000001';
const migrationsDir = new URL('../../supabase/migrations/', import.meta.url);

export async function migrationFiles() {
  return (await readdir(migrationsDir)).filter(name => /^\d{3}_.*\.sql$/.test(name)).sort();
}

// The parts of Supabase the migrations rely on. auth.uid() and auth.jwt() read request.jwt.claims, as PostgREST sets it.
export async function supabaseShell(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    grant usage on schema auth to authenticated;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}');
    create table auth.sessions (
      id uuid primary key,
      user_id uuid not null references auth.users(id) on delete cascade,
      created_at timestamptz not null default now()
    );
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
    $$;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(auth.jwt()->>'sub', '')::uuid
    $$;
    create publication supabase_realtime;
  `);
}

// Applies the migrations in order. `before` stops before the first file with that number or higher.
export async function applyMigrations(db, { from = 0, before = Infinity } = {}) {
  for (const file of await migrationFiles()) {
    const number = Number(file.slice(0, 3));
    if (number >= from && number < before) await db.exec(await readFile(new URL(file, migrationsDir), 'utf8'));
  }
}

// Returns { db, A, B, users, as, sql, one, admin, expireSession, leaks, close }.
// users: a1 (A owner and platform admin), a2 (A owner), b1 (B owner), b2 (B member), outsider (no household).
export async function createHouseholds() {
  const db = new PGlite();
  await supabaseShell(db);
  await applyMigrations(db);

  const users = Object.fromEntries(['a1', 'a2', 'b1', 'b2', 'outsider'].map(key => [key, randomUUID()]));
  const names = { a1: 'Alice A', a2: 'Adam A', b1: 'Beth B', b2: 'Ben B', outsider: 'Olive Outsider' };
  const sessions = {};
  for (const [key, id] of Object.entries(users)) {
    sessions[key] = randomUUID();
    await db.query('insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)',
      [id, `${key}@example.test`, { full_name: names[key] }]);
    await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessions[key], id]);
  }

  const A = OUR_HOME;
  const B = randomUUID();
  await db.query("insert into public.household_members (user_id, household_id, role) values ($1, $3, 'owner'), ($2, $3, 'owner')",
    [users.a1, users.a2, A]);
  await db.query('insert into public.platform_admins (user_id) values ($1)', [users.a1]);
  // Production keeps the switch off until go-live; the harness turns it on only to create B.
  await db.exec('update public.platform_settings set multi_household_enabled = true where singleton');
  await db.query("insert into public.households (id, name, created_by) values ($1, 'Other home', $2)", [B, users.b1]);
  await db.exec('update public.platform_settings set multi_household_enabled = false where singleton');
  await db.query("insert into public.household_members (user_id, household_id, role) values ($1, $3, 'owner'), ($2, $3, 'member')",
    [users.b1, users.b2, B]);
  await db.query('select public.household_seed($1)', [B]);

  const keyOf = user => Object.keys(users).find(key => users[key] === user || key === user);
  // Signs in as a user (a key such as 'b1' or a user ID) with their live session, or as the database owner for null.
  const as = async user => {
    await db.exec('reset role');
    if (user == null) {
      await db.query("select set_config('request.jwt.claims', '', false)");
      return;
    }
    const key = keyOf(user);
    if (!key) throw new Error(`Unknown harness user ${user}`);
    await db.query("select set_config('request.jwt.claims', $1, false)",
      [JSON.stringify({ sub: users[key], session_id: sessions[key], role: 'authenticated' })]);
    await db.exec('set role authenticated');
  };
  const sql = async (user, text, params) => {
    await as(user);
    return (await db.query(text, params)).rows;
  };
  const one = async (user, text, params) => (await sql(user, text, params))[0];
  const admin = (text, params) => sql(null, text, params);
  const expireSession = async user => {
    await db.exec('reset role');
    await db.query("update auth.sessions set created_at = now() - interval '8 hours' where id = $1", [sessions[keyOf(user)]]);
  };
  return { db, A, B, users, sessions, as, sql, one, admin, expireSession, leaks, close: () => db.close() };
}

// Returns the needles (IDs, names and so on) found anywhere in a value, such as a snapshot or report.
export function leaks(value, needles) {
  const text = JSON.stringify(value ?? null);
  return needles.filter(needle => needle != null && text.includes(String(needle)));
}
