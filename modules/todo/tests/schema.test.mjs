import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('household and private tasks: visibility, crossing off, archiving, moving, deleting and notes', async () => {
  const db = new PGlite();
  try {
    const [alice, bob, outsider] = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`);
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
    for (const file of ['001_shopping_list_pal.sql', '002_remove_shopping_items.sql', '003_shared_household_members.sql', '004_todo.sql', '005_todo_bump_where.sql', '006_todo_notes.sql']) {
      await db.exec(await readFile(new URL(`../../../supabase/migrations/${file}`, import.meta.url), 'utf8'));
    }
    // Supabase's pg-safeupdate rejects UPDATE/DELETE without WHERE on API requests; PGlite doesn't, so check the final function bodies.
    const unsafe = (await db.query(`select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace`)).rows
      .flatMap(({ proname, prosrc }) => (prosrc.match(/\b(update\s+public\.\w+\s+set|delete\s+from)\b[^;]*/gi) ?? [])
        .filter(statement => !/\bwhere\b/i.test(statement)).map(statement => `${proname}: ${statement.trim()}`));
    assert.deepEqual(unsafe, []);
    await db.query(`insert into auth.users values ($1, '{"full_name": "Alice Example"}'), ($2, '{"name": "Bob"}'), ($3, '{}')`, [alice, bob, outsider]);
    await db.query('insert into public.household_members values ($1), ($2)', [alice, bob]);
    const as = async id => {
      await db.exec('reset role; set role authenticated;');
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    };
    const snapshot = async () => (await db.query('select public.todo_snapshot() as data')).rows[0].data;
    const save = async (task, personal, title, date = null, time = null) =>
      (await db.query('select public.todo_save_task($1, $2, $3, $4, $5) as id', [task, personal, title, date, time])).rows[0].id;
    const revision = async () => (await db.query('select revision from public.todo_household')).rows[0].revision;

    await as(alice);
    const bins = await save(null, false, '  Take out the bins ', '2026-12-31', '19:30');
    const gift = await save(null, true, 'Buy a birthday gift');
    await assert.rejects(save(null, false, 'Time without a date', null, '10:00'), { code: 'TD003' });
    await assert.rejects(save(null, false, '   '), { code: '23514' });
    let mine = await snapshot();
    assert.equal(mine.member, true);
    assert.equal(mine.me, alice);
    assert.deepEqual(mine.tasks.map(task => [task.title, task.owner_id, task.due_date, task.due_time]),
      [['Take out the bins', null, '2026-12-31', '19:30:00'], ['Buy a birthday gift', alice, null, null]]);
    assert.deepEqual(mine.people.map(person => person.name).sort(), ['Alice Example', 'Bob']);

    await as(bob);
    const theirs = await snapshot();
    assert.deepEqual(theirs.tasks.map(task => task.id), [bins]);
    assert.deepEqual((await db.query('select id from public.todo_tasks')).rows, [{ id: bins }]);
    for (const call of ['todo_archive($1)', 'todo_delete($1)', 'todo_set_done($1, true, null)']) {
      await assert.rejects(db.query(`select public.${call}`, [gift]), { code: 'TD001' });
    }
    await assert.rejects(save(gift, false, 'Stolen'), { code: 'TD001' });
    await assert.rejects(db.query('update public.todo_tasks set title = $1', ['x']), { code: '42501' });
    await assert.rejects(db.query('select public.todo_lock_task($1)', [bins]), { code: '42501' });

    await assert.rejects(db.query('select public.todo_archive($1)', [bins]), { code: 'TD004' });
    await db.query("select public.todo_set_done($1, true, now() - interval '1 year')", [bins]);
    let done = (await snapshot()).tasks[0];
    assert.equal(done.done_by, bob);
    assert.ok(Date.parse(done.done_at) >= Date.parse(done.created_at), 'offline time is clamped to creation');
    await db.query("select public.todo_set_done($1, true, now() + interval '1 day')", [bins]);
    assert.equal((await snapshot()).tasks[0].done_at, done.done_at, 'crossing off twice keeps the first time');
    await db.query('select public.todo_set_done($1, false, null)', [bins]);
    done = (await snapshot()).tasks[0];
    assert.equal(done.done_at, null);
    assert.equal(done.done_by, null);
    await db.query("select public.todo_set_done($1, true, now() + interval '1 day')", [bins]);
    assert.ok(Date.parse((await snapshot()).tasks[0].done_at) <= Date.now() + 1000, 'future time is clamped to now');

    await as(alice);
    const laundry = await save(null, false, 'Laundry');
    await db.query('select public.todo_set_done($1, true, null)', [gift]);
    assert.equal(await db.query('select public.todo_archive_done(false) as n').then(result => result.rows[0].n), 1);
    mine = await snapshot();
    assert.deepEqual(mine.tasks.map(task => task.title), ['Buy a birthday gift', 'Laundry']);
    assert.deepEqual(mine.history.map(task => [task.title, task.done_by, task.archived_by]), [['Take out the bins', bob, alice]]);
    await assert.rejects(db.query('select public.todo_set_done($1, false, null)', [bins]), { code: 'TD002' });
    await assert.rejects(save(bins, false, 'Rename'), { code: 'TD002' });
    await db.query('select public.todo_archive($1)', [bins]);
    await db.query('select public.todo_archive($1)', [gift]);
    assert.deepEqual((await snapshot()).history.map(task => task.title).sort(), ['Buy a birthday gift', 'Take out the bins']);

    await as(bob);
    assert.deepEqual((await snapshot()).history.map(task => task.title), ['Take out the bins']);
    await as(alice);
    const before = await revision();
    await save(laundry, true, 'Laundry', '2027-01-02');
    assert.equal(await revision(), before + 1);
    await as(bob);
    assert.deepEqual((await snapshot()).tasks, []);
    await as(alice);
    await save(laundry, false, 'Laundry');
    await as(bob);
    assert.deepEqual((await snapshot()).tasks.map(task => task.title), ['Laundry']);
    await db.query('select public.todo_delete($1)', [laundry]);
    await db.query('select public.todo_delete($1)', [bins]);
    assert.equal(await revision(), before + 3);
    assert.deepEqual((await snapshot()).history, []);
    await assert.rejects(db.query('select public.todo_delete($1)', [bins]), { code: 'TD001' });
    await as(alice);
    assert.deepEqual((await snapshot()).history.map(task => task.title), ['Buy a birthday gift']);

    const saveNotes = async (task, personal, title, notes) =>
      (await db.query('select public.todo_save_task($1, $2, $3, null, null, $4) as id', [task, personal, title, notes])).rows[0].id;
    const plumber = await saveNotes(null, false, 'Call the plumber', '  Dave: 07700 900123\r\n12 High Street, Leeds LS1 4AP \n');
    const secret = await saveNotes(null, true, 'Surprise party', 'Ask Bob’s sister');
    const notesOf = async id => (await snapshot()).tasks.find(task => task.id === id)?.notes;
    assert.equal(await notesOf(plumber), 'Dave: 07700 900123\n12 High Street, Leeds LS1 4AP');
    await save(plumber, false, 'Call the plumber today');
    assert.equal(await notesOf(plumber), 'Dave: 07700 900123\n12 High Street, Leeds LS1 4AP', 'older app versions keep notes');
    await assert.rejects(saveNotes(plumber, false, 'Call the plumber', 'x'.repeat(2001)), { code: 'TD005' });
    await as(bob);
    assert.equal(await notesOf(plumber), 'Dave: 07700 900123\n12 High Street, Leeds LS1 4AP');
    assert.equal(await notesOf(secret), undefined, 'private notes stay private');
    await assert.rejects(saveNotes(secret, false, 'Surprise party', 'Peeked'), { code: 'TD001' });
    await saveNotes(plumber, false, 'Call the plumber', '   ');
    assert.equal(await notesOf(plumber), null, 'blank notes are cleared');
    await as(alice);

    await as(outsider);
    assert.deepEqual(await snapshot(), { member: false, me: outsider, tasks: [], history: [], people: [] });
    assert.deepEqual((await db.query('select * from public.todo_tasks')).rows, []);
    assert.deepEqual((await db.query('select * from public.todo_household')).rows, []);
    await assert.rejects(save(null, true, 'Sneaky'), { code: '42501' });
    await assert.rejects(db.query('select public.todo_archive_done(false)'), { code: '42501' });
    await assert.rejects(db.query('select public.todo_delete($1)', [gift]), { code: '42501' });
    await db.exec('reset role; set role anon;');
    await assert.rejects(snapshot(), { code: '42501' });
  } finally {
    await db.close();
  }
});
