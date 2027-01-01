// Shared recipes across households (plan 2.3.6): everyone sees live recipes, only the adding household edits
// or soft-deletes them, and only the platform admin restores, edits, deletes or purges them from the Admin menu.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, createHouseholds, migrationFiles, OUR_HOME, supabaseShell } from '../../../shared/tests/households.mjs';

const ingredients = [{ name: 'Pasta', quantity: '300 g', variant: '' }];
const add = (h, user, title, extra = '', params = []) => h.one(user, `
  insert into public.meal_planner_recipes (title, servings, ingredients, steps${extra ? ', household_id' : ''})
  values ($1, 2, $2::jsonb, array['Cook it.']${extra ? `, ${extra}` : ''}) returning id`, [title, JSON.stringify(ingredients), ...params]);
const titles = async (h, user) => (await h.sql(user, 'select title from public.meal_planner_recipes order by title')).map(row => row.title);
const credits = (h, user) => h.sql(user, 'select id, household_name, mine from public.meal_planner_recipe_credits() order by household_name');

test('existing recipes all land in "Our home" with nothing lost', async () => {
  const db = new PGlite();
  try {
    await supabaseShell(db);
    const number = Number((await migrationFiles()).find(name => name.endsWith('_meal_planner_households.sql')).slice(0, 3));
    await applyMigrations(db, { before: number });
    for (const title of ['Basil pasta', 'Fish pie', 'Stew']) {
      await db.query(`insert into public.meal_planner_recipes (title, servings, ingredients, steps)
        values ($1, 2, $2::jsonb, array['Cook it.'])`, [title, JSON.stringify(ingredients)]);
    }
    await applyMigrations(db, { from: number, before: number + 1 });
    const rows = (await db.query(`select title, household_id, created_by, deleted_at from public.meal_planner_recipes order by title`)).rows;
    assert.deepEqual(rows, ['Basil pasta', 'Fish pie', 'Stew'].map(title => ({ title, household_id: OUR_HOME, created_by: null, deleted_at: null })));
  } finally {
    await db.close();
  }
});

test('every household sees shared recipes, but only the adding household can edit or delete them', async () => {
  const h = await createHouseholds();
  try {
    const { id: ours } = await add(h, 'a1', 'Basil pasta');
    const { id: theirs } = await add(h, 'b2', 'Fish pie');
    assert.deepEqual(await h.admin('select household_id, created_by from public.meal_planner_recipes order by title'),
      [{ household_id: h.A, created_by: h.users.a1 }, { household_id: h.B, created_by: h.users.b2 }]);

    for (const user of ['a1', 'a2', 'b1', 'b2']) assert.deepEqual(await titles(h, user), ['Basil pasta', 'Fish pie']);
    assert.deepEqual(await titles(h, 'outsider'), []);
    assert.deepEqual(await credits(h, 'outsider'), []);
    assert.deepEqual(await credits(h, 'a2'), [
      { id: theirs, household_name: 'Other home', mine: false }, { id: ours, household_name: 'Our home', mine: true },
    ]);
    assert.deepEqual(await credits(h, 'b1'), [
      { id: theirs, household_name: 'Other home', mine: true }, { id: ours, household_name: 'Our home', mine: false },
    ]);

    // Clients read the recipe only, never who added it or which household owns it.
    for (const column of ['household_id', 'created_by', 'deleted_at', 'deleted_by', '*']) {
      await assert.rejects(h.sql('b1', `select ${column} from public.meal_planner_recipes`), { code: '42501' });
    }

    // B can't change, delete, forge or move A's recipe, including the platform admin acting as a member.
    assert.deepEqual(await h.sql('b1', "update public.meal_planner_recipes set title = 'Mine now' where id = $1 returning id", [ours]), []);
    assert.deepEqual(await h.sql('a1', "update public.meal_planner_recipes set title = 'Mine now' where id = $1 returning id", [theirs]), []);
    await assert.rejects(h.sql('b1', 'select public.meal_planner_delete_recipe($1)', [ours]), { code: 'MP001' });
    await assert.rejects(h.sql('b1', 'delete from public.meal_planner_recipes where id = $1', [ours]), { code: '42501' });
    await assert.rejects(add(h, 'b1', 'Forged', '$3', [h.A]), { code: '42501' });
    await assert.rejects(add(h, 'outsider', 'Nobody’s'), { code: '42501' });
    await h.sql('a1', `update public.meal_planner_recipes set household_id = $2, created_by = $3, deleted_at = now(), deleted_by = $3
      where id = $1`, [ours, h.B, h.users.b1]);
    assert.deepEqual(await h.admin('select household_id, created_by, deleted_at from public.meal_planner_recipes where id = $1', [ours]),
      [{ household_id: h.A, created_by: h.users.a1, deleted_at: null }]);

    // The adding household edits as before.
    assert.equal((await h.sql('a2', "update public.meal_planner_recipes set title = 'Fresh pasta' where id = $1 returning id", [ours])).length, 1);
    assert.deepEqual(await titles(h, 'b1'), ['Fish pie', 'Fresh pasta']);
    for (const user of ['a2', 'b1', 'outsider']) {
      for (const call of ['platform_recipes(true)', 'platform_purge_recipes()', `platform_restore_recipe('${ours}')`,
        `platform_delete_recipe('${ours}')`, `platform_update_recipe('${ours}', '{"title":"Hacked"}')`]) {
        await assert.rejects(h.sql(user, `select * from public.${call}`), { code: '42501' }, `${user}: ${call}`);
      }
    }
  } finally {
    await h.close();
  }
});

test('deleted recipes are hidden from everyone until the platform admin restores them', async () => {
  const h = await createHouseholds();
  try {
    const { id } = await add(h, 'a1', 'Basil pasta');
    await h.sql('a2', 'select public.meal_planner_delete_recipe($1)', [id]);
    await assert.rejects(h.sql('a2', 'select public.meal_planner_delete_recipe($1)', [id]), { code: 'MP001' });
    for (const user of ['a1', 'b1']) {
      assert.deepEqual(await titles(h, user), []);
      assert.deepEqual(await credits(h, user), []);
    }
    assert.deepEqual(await h.sql('a1', "update public.meal_planner_recipes set title = 'Back' where id = $1 returning id", [id]), []);
    assert.deepEqual(await h.admin('select deleted_by from public.meal_planner_recipes where id = $1', [id]), [{ deleted_by: h.users.a2 }]);

    assert.deepEqual(await h.sql('a1', 'select id from public.platform_recipes()'), []);
    const [listed] = await h.sql('a1', 'select id, title, household_name, deleted_at is not null as deleted, purgeable from public.platform_recipes(true)');
    assert.deepEqual(listed, { id, title: 'Basil pasta', household_name: 'Our home', deleted: true, purgeable: false });
    await h.sql('a1', 'select public.platform_restore_recipe($1)', [id]);
    await assert.rejects(h.sql('a1', 'select public.platform_restore_recipe($1)', [id]), { code: 'MP001' });
    assert.deepEqual(await titles(h, 'b1'), ['Basil pasta']);
    assert.deepEqual(await h.admin('select deleted_at, deleted_by from public.meal_planner_recipes where id = $1', [id]),
      [{ deleted_at: null, deleted_by: null }]);

    await h.expireSession('a1');
    await assert.rejects(h.sql('a1', 'select * from public.platform_recipes(true)'), { code: '42501' });
  } finally {
    await h.close();
  }
});

test('the platform admin edits and deletes any recipe, and purges only those deleted over 90 days ago', async () => {
  const h = await createHouseholds();
  try {
    const { id: theirs } = await add(h, 'b1', 'Fish pie');
    await h.sql('a1', `select public.platform_update_recipe($1, $2::jsonb)`,
      [theirs, JSON.stringify({ title: 'Cod pie', steps: ['Poach the fish.', 'Top with mash.'] })]);
    assert.deepEqual(await h.sql('b2', 'select title, servings, steps from public.meal_planner_recipes'),
      [{ title: 'Cod pie', servings: 2, steps: ['Poach the fish.', 'Top with mash.'] }]);
    await assert.rejects(h.sql('a1', 'select public.platform_update_recipe($1, $2::jsonb)', [theirs, '{"owner":"me"}']), { code: '22023' });
    await assert.rejects(h.sql('a1', 'select public.platform_update_recipe($1, $2::jsonb)', [theirs, '{"steps":"Cook"}']), { code: '22023' });
    await assert.rejects(h.sql('a1', 'select public.platform_update_recipe($1, $2::jsonb)', [theirs, '{"title":" "}']), { code: '23514' });
    assert.deepEqual(await h.admin('select household_id from public.meal_planner_recipes'), [{ household_id: h.B }]);

    await h.sql('a1', 'select public.platform_delete_recipe($1)', [theirs]);
    assert.deepEqual(await titles(h, 'b1'), []);
    const { id: old } = await add(h, 'a1', 'Old stew');
    const { id: recent } = await add(h, 'a1', 'Recent stew');
    await h.sql('a1', 'select public.meal_planner_delete_recipe($1)', [old]);
    await h.sql('a1', 'select public.meal_planner_delete_recipe($1)', [recent]);
    assert.equal((await h.one('a1', 'select public.platform_purge_recipes() as n')).n, 0);
    await h.admin("update public.meal_planner_recipes set deleted_at = now() - interval '91 days' where id = $1", [old]);
    await h.admin("update public.meal_planner_recipes set deleted_at = now() - interval '89 days' where id in ($1, $2)", [recent, theirs]);
    assert.deepEqual((await h.sql('a1', 'select title, purgeable from public.platform_recipes(true) order by title')),
      [{ title: 'Cod pie', purgeable: false }, { title: 'Old stew', purgeable: true }, { title: 'Recent stew', purgeable: false }]);
    assert.equal((await h.one('a1', 'select public.platform_purge_recipes() as n')).n, 1);
    assert.deepEqual(await h.admin('select title from public.meal_planner_recipes order by title'),
      [{ title: 'Cod pie' }, { title: 'Recent stew' }]);

    assert.deepEqual(await h.admin(`select actor, action, household_id, details->>'title' as title from public.platform_audit_log
      where action like 'recipe%' order by id`), [
      { actor: h.users.a1, action: 'recipe_updated', household_id: h.B, title: 'Cod pie' },
      { actor: h.users.a1, action: 'recipe_deleted', household_id: h.B, title: 'Cod pie' },
      { actor: h.users.a1, action: 'recipes_purged', household_id: null, title: null },
    ]);

    // Supabase's pg-safeupdate rejects UPDATE/DELETE without WHERE; PGlite doesn't, so check these functions.
    const unsafe = (await h.admin(`select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace
      and (proname like 'meal_planner_%' or proname like 'platform_%recipe%')`))
      .flatMap(({ proname, prosrc }) => (prosrc.match(/\b(update\s+public\.\w+\s+set|delete\s+from)\b[^;]*/gi) ?? [])
        .filter(statement => !/\bwhere\b/i.test(statement)).map(statement => `${proname}: ${statement.trim()}`));
    assert.deepEqual(unsafe, []);
  } finally {
    await h.close();
  }
});

test('recipe tags: a fixed list, the recipe edit rule, no Vegetarian with meat or fish, admin-only changes', async () => {
  const h = await createHouseholds();
  try {
    const tagsOf = (user, id) => h.one(user, 'select tags, oven_temperature from public.meal_planner_recipes where id = $1', [id]);
    const slugs = async user => (await h.sql(user, 'select slug from public.meal_planner_tags where retired_at is null order by tag_group, position'))
      .map(row => row.slug);
    assert.deepEqual(await slugs('b2'), ['meat', 'vegetarian', 'fish', 'pasta', 'burger', 'soup', 'oven',
      'chicken', 'beef', 'pork', 'salmon', 'cod', 'prawns', 'mussels']);
    assert.deepEqual(await slugs('outsider'), []);
    for (const statement of ["insert into public.meal_planner_tags (slug, name, tag_group) values ('lamb', 'Lamb', 'protein')",
      "update public.meal_planner_tags set name = 'Hacked' where slug = 'oven'", "delete from public.meal_planner_tags where slug = 'oven'"]) {
      await assert.rejects(h.sql('a1', statement), { code: '42501' }, statement);
    }

    const { id } = await add(h, 'a1', 'Roast chicken');
    await h.sql('a2', "update public.meal_planner_recipes set tags = array['oven', 'chicken', 'chicken'], oven_temperature = 200 where id = $1", [id]);
    assert.deepEqual(await tagsOf('b1', id), { tags: ['chicken', 'oven'], oven_temperature: 200 });
    // Another household can't change the tags; the platform admin can, and it's audited.
    assert.deepEqual(await h.sql('b1', "update public.meal_planner_recipes set tags = '{}' where id = $1 returning id", [id]), []);
    await assert.rejects(h.sql('a1', "update public.meal_planner_recipes set tags = array['vegetarian', 'chicken'] where id = $1", [id]), { code: 'MP002' });
    await assert.rejects(h.sql('a1', "update public.meal_planner_recipes set tags = array['vegetarian', 'prawns'] where id = $1", [id]), { code: 'MP002' });
    await assert.rejects(h.sql('a1', "update public.meal_planner_recipes set tags = array['made-up'] where id = $1", [id]), { code: 'MP003' });
    await assert.rejects(h.sql('a1', "update public.meal_planner_recipes set oven_temperature = 900 where id = $1", [id]), { code: '23514' });
    const { id: theirs } = await add(h, 'b1', 'Veg soup');
    await h.sql('a1', 'select public.platform_update_recipe($1, $2::jsonb)', [theirs, JSON.stringify({ tags: ['soup', 'vegetarian'], oven_temperature: null })]);
    assert.deepEqual(await tagsOf('b2', theirs), { tags: ['soup', 'vegetarian'], oven_temperature: null });
    await assert.rejects(h.sql('a1', 'select public.platform_update_recipe($1, $2::jsonb)', [theirs, '{"tags":"soup"}']), { code: '22023' });
    await assert.rejects(h.sql('a1', 'select public.platform_update_recipe($1, $2::jsonb)', [theirs, '{"tags":["fish","vegetarian"]}']), { code: 'MP002' });

    // Only the platform admin manages the list, and every change is audited.
    for (const user of ['a2', 'b1', 'outsider']) {
      for (const call of ['platform_recipe_tags()', "platform_add_recipe_tag('Lamb', 'protein', 'meat')",
        "platform_rename_recipe_tag('oven', 'Bake')", "platform_set_recipe_tag_retired('oven', true)"]) {
        await assert.rejects(h.sql(user, `select * from public.${call}`), { code: '42501' }, `${user}: ${call}`);
      }
    }
    assert.equal((await h.one('a1', "select public.platform_add_recipe_tag('  Lamb  shank ', 'protein', 'meat') as slug")).slug, 'lamb-shank');
    await assert.rejects(h.sql('a1', "select public.platform_add_recipe_tag('lamb shank', 'protein', null)"), { code: 'MP004' });
    await assert.rejects(h.sql('a1', "select public.platform_add_recipe_tag('Tofu', 'nonsense', null)"), { code: '22023' });
    await h.sql('a1', "select public.platform_rename_recipe_tag('lamb-shank', 'Lamb')");
    await h.sql('a1', "select public.platform_set_recipe_tag_retired('oven', true)");
    const listed = await h.sql('a1', 'select slug, name, tag_group, diet, position, retired_at is not null as retired, recipes from public.platform_recipe_tags()');
    assert.deepEqual(listed.find(tag => tag.slug === 'lamb-shank'), { slug: 'lamb-shank', name: 'Lamb', tag_group: 'protein', diet: 'meat', position: 6, retired: false, recipes: 0 });
    assert.deepEqual(listed.find(tag => tag.slug === 'oven'), { slug: 'oven', name: 'Oven', tag_group: 'method', diet: null, position: 1, retired: true, recipes: 1 });
    assert.equal(h.leaks(listed, [h.A, h.B, 'Our home', 'Other home']).length, 0);

    // A retired tag stays on recipes that have it but can't be added again.
    await h.sql('a1', "update public.meal_planner_recipes set title = 'Roast chicken thighs' where id = $1", [id]);
    assert.deepEqual((await tagsOf('a1', id)).tags, ['chicken', 'oven']);
    await assert.rejects(h.sql('b1', "update public.meal_planner_recipes set tags = array['oven'] where id = $1", [theirs]), { code: 'MP003' });
    await h.sql('a1', "select public.platform_set_recipe_tag_retired('oven', false)");
    await h.sql('b1', "update public.meal_planner_recipes set tags = array['oven'] where id = $1", [theirs]);

    assert.deepEqual((await h.admin("select action from public.platform_audit_log where action like 'recipe%' order by id")).map(row => row.action),
      ['recipe_updated', 'recipe_tag_added', 'recipe_tag_renamed', 'recipe_tag_retired', 'recipe_tag_restored']);
  } finally {
    await h.close();
  }
});

test('the card reader gets the household’s member count, kept between 2 and 4, and the live tag list', async () => {
  const h = await createHouseholds();
  try {
    const context = async user => (await h.one(user, 'select public.meal_planner_card_context() as c')).c;
    const a = await context('a2');
    assert.equal(a.portions, 2);
    assert.deepEqual(a.tags.slice(0, 2), [{ slug: 'meat', name: 'Meat', diet: 'meat' }, { slug: 'vegetarian', name: 'Vegetarian', diet: 'vegetarian' }]);
    await assert.rejects(h.sql('outsider', 'select public.meal_planner_card_context()'), { code: '42501' });

    const join = async count => {
      for (let i = 0; i < count; i++) {
        const { id } = await h.one(null, "insert into auth.users (id, email) values (gen_random_uuid(), 'extra' || gen_random_uuid() || '@example.test') returning id");
        await h.admin("insert into public.household_members (user_id, household_id, role) values ($1, $2, 'member')", [id, h.B]);
      }
    };
    await join(1);
    assert.equal((await context('b1')).portions, 3);
    await join(3);
    assert.equal((await context('b1')).portions, 4);
    await h.sql('a1', "select public.platform_set_recipe_tag_retired('oven', true)");
    assert.equal((await context('b1')).tags.some(tag => tag.slug === 'oven'), false);
  } finally {
    await h.close();
  }
});
