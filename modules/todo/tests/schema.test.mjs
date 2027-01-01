import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, createHouseholds, migrationFiles, OUR_HOME, supabaseShell } from '../../../shared/tests/households.mjs';

test('household and private tasks: visibility, crossing off, archiving, moving, deleting and notes', async () => {
  const db = new PGlite();
  try {
    const [alice, bob, outsider] = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`);
    await supabaseShell(db);
    await applyMigrations(db);
    // Supabase's pg-safeupdate rejects UPDATE/DELETE without WHERE on API requests; PGlite doesn't, so check the final function bodies.
    const unsafe = (await db.query(`select proname, prosrc from pg_proc
      where pronamespace = 'public'::regnamespace and left(proname, 5) = 'todo_'`)).rows
      .flatMap(({ proname, prosrc }) => (prosrc.match(/\b(update\s+public\.\w+\s+set|delete\s+from)\b[^;]*/gi) ?? [])
        .filter(statement => !/\bwhere\b/i.test(statement)).map(statement => `${proname}: ${statement.trim()}`));
    assert.deepEqual(unsafe, []);
    await db.query(`insert into auth.users (id, raw_user_meta_data)
      values ($1, '{"full_name": "Alice Example"}'), ($2, '{"name": "Bob"}'), ($3, '{}')`, [alice, bob, outsider]);
    await db.query('insert into public.household_members (user_id, household_id) values ($1, $3), ($2, $3)', [alice, bob, OUR_HOME]);
    await db.query('insert into auth.sessions (id, user_id) values ($1, $1), ($2, $2), ($3, $3)', [alice, bob, outsider]);
    const as = async id => {
      await db.exec('reset role; set role authenticated;');
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: id, session_id: id })]);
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
    assert.deepEqual(mine.tasks.map(task => [task.title, task.owner_id, task.due_date, task.due_time, task.household_id]),
      [['Take out the bins', null, '2026-12-31', '19:30:00', OUR_HOME], ['Buy a birthday gift', alice, null, null, OUR_HOME]]);
    assert.deepEqual(mine.people.map(person => person.name).sort(), ['Alice Example', 'Bob']);

    await as(bob);
    const theirs = await snapshot();
    assert.deepEqual(theirs.tasks.map(task => task.id), [bins]);
    assert.deepEqual((await db.query('select id from public.todo_tasks')).rows, [{ id: bins }]);
    for (const call of ['todo_archive($1)', 'todo_delete($1)', 'todo_set_done($1, true, null)']) {
      await assert.rejects(db.query(`select public.${call}`, [gift]), { code: 'TD001' });
    }
    await assert.rejects(save(gift, false, 'Stolen'), { code: 'TD001' });
    await assert.rejects(db.query('update public.todo_tasks set title = $1 where id = $2', ['x', bins]), { code: '42501' });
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

    const create = async (id, personal, title, date = null, repeat = null, time = null, notes = null) =>
      (await db.query("select public.todo_create_task($1, $2, $3, $4, $5, $6, $7, '2026-01-01T09:00Z') as task",
        [id, personal, title, date, time, notes, repeat])).rows[0].task;
    const complete = async id => db.query("select public.todo_set_done($1, true, '2026-01-01T09:30Z')", [id]);
    const occurrences = async title => (await snapshot()).tasks.filter(task => task.title === title);
    const bedsheets = randomUUID();
    await as(alice);
    await assert.rejects(create(bedsheets, true, 'Change bedsheets', null, 14), { code: '23514' });
    await create(bedsheets, true, 'Change bedsheets', '2026-12-29', 14, '19:30', 'Use the spare set');
    assert.equal((await create(bedsheets, false, 'Do not overwrite')).owner_id, alice);
    assert.equal((await occurrences('Change bedsheets')).length, 1);
    await complete(bedsheets);
    await complete(bedsheets);
    await db.query('select public.todo_set_done($1, false, null)', [bedsheets]);
    await complete(bedsheets);
    const [original, next] = (await occurrences('Change bedsheets')).sort((a, b) => a.due_date.localeCompare(b.due_date));
    assert.equal(original.done_at, '2026-01-01T09:30:00+00:00');
    assert.deepEqual([next.owner_id, next.due_date, next.due_time, next.notes, next.repeat_days, next.done_at],
      [alice, '2027-01-12', '19:30:00', 'Use the spare set', 14, null]);
    await as(bob);
    assert.equal((await occurrences('Change bedsheets')).length, 0, 'private successor stays private');
    await assert.rejects(create(bedsheets, false, 'Not Bob’s receipt'), { code: '23505' });
    await as(alice);
    await db.query('select public.todo_archive($1)', [bedsheets]);
    assert.equal(await create(bedsheets, true, 'Change bedsheets'), null);
    await db.query('select public.todo_delete($1)', [bedsheets]);
    assert.equal(await create(bedsheets, true, 'Change bedsheets'), null, 'retry cannot resurrect a deleted task');
    assert.equal((await occurrences('Change bedsheets')).length, 1);

    const edit = (id, personal, date, repeat) => db.query(
      "select public.todo_edit_task($1, $2, 'Check the meter', $3, null, 'Photo of the reading', $4)", [id, personal, date, repeat]);
    const meter = (await create(randomUUID(), true, 'Check the meter')).id;
    await edit(meter, false, '2026-12-29', 7);
    await as(bob);
    await complete(meter);
    const nextMeter = (await occurrences('Check the meter')).find(task => !task.done_at);
    assert.equal(nextMeter.due_date, '2027-01-05');
    await edit(nextMeter.id, false, null, null);
    await complete(nextMeter.id);
    assert.equal((await occurrences('Check the meter')).length, 2, 'removing the schedule stops the series');
    await assert.rejects(db.query('select * from public.todo_create_receipts'), { code: '42501' });

    await as(outsider);
    assert.deepEqual(await snapshot(), { member: false, me: outsider, tasks: [], history: [], people: [] });
    assert.deepEqual((await db.query('select * from public.todo_tasks')).rows, []);
    assert.deepEqual((await db.query('select * from public.todo_household')).rows, []);
    await assert.rejects(save(null, true, 'Sneaky'), { code: '42501' });
    await assert.rejects(create(randomUUID(), true, 'Sneaky offline add'), { code: '42501' });
    await assert.rejects(db.query('select public.todo_archive_done(false)'), { code: '42501' });
    await assert.rejects(db.query('select public.todo_delete($1)', [gift]), { code: '42501' });
    await db.exec('reset role; set role anon;');
    await assert.rejects(snapshot(), { code: '42501' });
  } finally {
    await db.close();
  }
});

test('migration keeps existing tasks, history and the revision in Our home', async () => {
  const db = new PGlite();
  try {
    const file = (await migrationFiles()).find(name => name.endsWith('_todo_households.sql'));
    assert.ok(file, 'the To Do households migration exists');
    const version = Number(file.slice(0, 3));
    await supabaseShell(db);
    await applyMigrations(db, { before: version });
    await db.exec(`
      insert into public.todo_tasks (title, due_date, repeat_days, notes, done_at, archived_at)
        values ('Current chore', '2026-12-31', 7, 'Keep my schedule', null, null),
          ('Old chore', null, null, 'Keep my history', now(), now());
      update public.todo_household set revision = 9 where singleton;
    `);
    const { rows: before } = await db.query('select * from public.todo_tasks order by id');
    await applyMigrations(db, { from: version });
    const { rows: after } = await db.query('select * from public.todo_tasks order by id');
    assert.deepEqual(after, before.map(task => ({ ...task, household_id: OUR_HOME })));
    assert.deepEqual((await db.query('select * from public.todo_household')).rows, [{ household_id: OUR_HOME, revision: 9 }]);
  } finally {
    await db.close();
  }
});

test('two households isolate To Do lists, people, mutations, recurring tasks and revisions', async () => {
  const h = await createHouseholds();
  try {
    const { users, A, B, one, sql, admin } = h;
    const rpc = (user, body, params) => one(user, `select public.${body} as result`, params).then(row => row.result);
    const snapshot = user => rpc(user, 'todo_snapshot()');
    const revision = user => sql(user, 'select household_id, revision from public.todo_household');
    const save = (user, title, personal = false) => rpc(user, 'todo_save_task(null, $1, $2, null, null)', [personal, title]);
    const done = (user, id) => rpc(user, 'todo_set_done($1, true, null)', [id]);
    const create = (user, id, title) => rpc(user, "todo_create_task($1, false, $2, '2027-01-01', '10:00', 'Schedule note', 7::smallint, null)", [id, title]);
    await admin('insert into public.user_profiles (user_id, preferred_name) values ($1, $2), ($3, $4)',
      [users.a1, 'Alice Preferred', users.b1, 'Beth Preferred']);

    const aTask = await save('a1', 'A active');
    const aDone = await save('a2', 'A awaiting archive');
    const aArchived = await save('a1', 'A history');
    const bPrivate = await save('b1', 'B private', true);
    const bDone = await save('b1', 'B awaiting archive');
    const bOpen = await rpc('b2', "todo_save_task(null, false, 'B open', null, null, 'B note')");
    await done('a2', aDone);
    await done('a1', aArchived);
    await rpc('a1', 'todo_archive($1)', [aArchived]);
    await done('b1', bDone);
    await done('b1', bPrivate);

    const aBefore = await snapshot('a1');
    const bBefore = await snapshot('b2');
    assert.equal(aBefore.household_id, A);
    assert.equal(bBefore.household_id, B);
    assert.deepEqual(aBefore.people.sort((a, b) => a.name.localeCompare(b.name)),
      [{ id: users.a2, name: 'Adam A' }, { id: users.a1, name: 'Alice Preferred' }]);
    assert.deepEqual(bBefore.people.sort((a, b) => a.name.localeCompare(b.name)),
      [{ id: users.b2, name: 'Ben B' }, { id: users.b1, name: 'Beth Preferred' }]);
    assert.deepEqual(h.leaks(aBefore, [B, bDone, bOpen, bPrivate, 'B note', 'Beth Preferred', users.b1, users.b2]), []);
    assert.deepEqual(h.leaks(bBefore, [A, aTask, aDone, aArchived, bPrivate, 'A history', 'Alice Preferred', users.a1, users.a2]), []);
    assert.deepEqual(await sql('b2', 'select id from public.todo_tasks where household_id = $1 or id = $2', [A, bPrivate]), []);

    for (const body of [
      'todo_archive($1)', 'todo_delete($1)', 'todo_set_done($1, true, null)',
      "todo_save_task($1, true, 'Not yours', null, null)",
      "todo_save_task($1, true, 'Not yours', null, null, 'Not yours')",
      "todo_edit_task($1, true, 'Not yours', null, null, null, null)",
    ]) {
      await assert.rejects(rpc('b1', body, [aTask]), { code: 'TD001' });
      await assert.rejects(rpc('a1', body, [bOpen]), { code: 'TD001' });
    }
    await assert.rejects(sql('b1', "insert into public.todo_tasks (household_id, title) values ($1, 'Forged')", [A]), { code: '42501' });
    await assert.rejects(sql('b1', 'update public.todo_tasks set household_id = $1 where id = $2', [A, bOpen]), { code: '42501' });
    await assert.rejects(rpc('b1', 'todo_bump_household()'), { code: '42501' });
    await assert.rejects(rpc('b1', 'household_seed_todo($1)', [A]), { code: '42501' });
    await assert.rejects(create('b1', aTask, 'Already used ID'), { code: '23505' });

    assert.equal(await rpc('b2', 'todo_archive_done(false)'), 1);
    assert.deepEqual((await snapshot('b1')).history.map(task => task.id), [bDone]);
    assert.deepEqual((await snapshot('b1')).tasks.map(task => task.id).sort(), [bPrivate, bOpen].sort());
    assert.equal(await rpc('b1', 'todo_archive_done(true)'), 1);
    assert.deepEqual((await snapshot('b2')).history.map(task => task.id), [bDone]);
    assert.deepEqual((await snapshot('a1')).tasks, aBefore.tasks);
    assert.deepEqual((await snapshot('a1')).history, aBefore.history);

    await rpc('b2', "todo_edit_task($1, true, 'B open', null, null, 'B note', null)", [bOpen]);
    assert.deepEqual(await revision('a2'), [{ household_id: A, revision: 0 }]);
    assert.deepEqual(await revision('b1'), [{ household_id: B, revision: 1 }]);
    await rpc('a1', 'todo_delete($1)', [aTask]);
    await rpc('b2', 'todo_delete($1)', [bDone]);
    await admin('select public.household_seed($1)', [B]);
    assert.deepEqual(await revision('a2'), [{ household_id: A, revision: 1 }]);
    assert.deepEqual(await revision('b1'), [{ household_id: B, revision: 2 }]);

    const recurring = randomUUID();
    const original = await create('b1', recurring, 'B recurring');
    assert.equal(original.household_id, B);
    await done('b2', recurring);
    assert.equal((await create('b1', recurring, 'Retry')).title, 'B recurring');
    const successor = (await snapshot('b2')).tasks.find(task => task.title === 'B recurring' && !task.done_at);
    assert.deepEqual([successor.household_id, successor.due_date, successor.notes], [B, '2027-01-08', 'Schedule note']);
    assert.deepEqual(h.leaks(await snapshot('a1'), [recurring, successor.id, successor.title]), []);

    await admin('update public.household_members set household_id = $1 where user_id = $2', [A, users.b1]);
    assert.equal(await create('b1', recurring, 'Old household retry'), null);
    await h.expireSession('b2');
    await admin('update public.households set disabled_at = now() where id = $1', [A]);
    for (const user of ['a1', 'b2', 'outsider']) {
      assert.deepEqual(await snapshot(user), { member: false, me: users[user], tasks: [], history: [], people: [] });
      assert.deepEqual(await revision(user), []);
      await assert.rejects(rpc(user, 'todo_archive_done(false)'), { code: '42501' });
    }
  } finally {
    await h.close();
  }
});
