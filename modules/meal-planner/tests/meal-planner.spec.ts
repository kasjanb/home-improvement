import { expect, test, type BrowserContext } from '@playwright/test';
import { join } from 'node:path';
import type { Category, Item } from '../../shopping-list-pal/src/model';
import type { Recipe, Tag } from '../src/model';

const user = '00000000-0000-4000-8000-000000000001';
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const sample: Recipe = {
  id: 'traybake', title: 'Lemon chicken traybake', servings: 2,
  ingredients: [
    { name: 'Lemon', quantity: '1', variant: 'unwaxed' },
    { name: 'Chicken thighs', quantity: '400 g', variant: 'boneless' },
    { name: 'Potatoes', quantity: '500 g', variant: 'baby' },
  ],
  steps: ['Heat the oven to 220°C.', 'Slice the lemon and toss the potatoes with oil.', 'Roast the potatoes and chicken until cooked through.'],
  tags: ['chicken', 'meat', 'oven'], oven_temperature: 220,
};
const tagList: Tag[] = [
  { slug: 'meat', name: 'Meat', tag_group: 'dish', diet: 'meat' },
  { slug: 'vegetarian', name: 'Vegetarian', tag_group: 'dish', diet: 'vegetarian' },
  { slug: 'fish', name: 'Fish', tag_group: 'dish', diet: 'fish' },
  { slug: 'pasta', name: 'Pasta', tag_group: 'dish', diet: null },
  { slug: 'soup', name: 'Soup', tag_group: 'dish', diet: null },
  { slug: 'chicken', name: 'Chicken', tag_group: 'protein', diet: 'meat' },
  { slug: 'salmon', name: 'Salmon', tag_group: 'protein', diet: 'fish' },
  { slug: 'prawns', name: 'Prawns', tag_group: 'seafood', diet: 'fish' },
  { slug: 'oven', name: 'Oven', tag_group: 'method', diet: null },
];

async function stub(context: BrowserContext, recipes: Recipe[] = [], items: Item[] = []) {
  const state = {
    recipes, items, tripId: 'trip-1', failItem: '', failRecipe: false, schemaReady: true,
    credits: [] as { id: string; household_name: string; mine: boolean }[],
    scans: [] as { kind: string; images: { mime_type: string; data: string }[] }[],
    scanReply: { status: 200, body: {} as unknown },
  };
  const authUser = { id: user, email: 'recipe-test@example.com', aud: 'authenticated', user_metadata: {}, app_metadata: {} };
  const expires = Math.floor(Date.now() / 1000) + 86400;
  const claims = Buffer.from(JSON.stringify({ exp: expires, sub: user, session_id: user, role: 'authenticated' })).toString('base64url');
  await context.addInitScript(session => {
    if (!localStorage.getItem('home-hub-auth')) localStorage.setItem('home-hub-auth', JSON.stringify(session));
  }, {
    access_token: `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${claims}.stub`, refresh_token: 'stub',
    expires_at: expires, expires_in: 3600, token_type: 'bearer', user: authUser,
  });
  await context.route('https://hub-test.invalid/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const name = url.pathname.split('/').at(-1);
    const verb = request.method();
    const reply = (json: unknown, status = 200) => route.fulfill({ json, status, headers });
    if (verb === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname === '/auth/v1/user') return reply(authUser);
    if (name === 'household_session') return reply({ member: true, remaining_ms: 28_800_000 });
    if (name === 'household_context') return reply(householdContext(user, true));
    if (name === 'household_is_member') return reply(true);
    if (url.pathname === '/functions/v1/scan-receipt') {
      state.scans.push(request.postDataJSON());
      return reply(state.scanReply.body, state.scanReply.status);
    }
    if (name === 'meal_planner_recipe_credits') return reply(state.credits);
    if (name === 'meal_planner_tags') return reply(state.schemaReady ? tagList : { code: 'PGRST205', message: 'Table not found' }, state.schemaReady ? 200 : 404);
    if (name === 'meal_planner_delete_recipe') {
      const index = recipes.findIndex(recipe => recipe.id === request.postDataJSON().p_recipe);
      if (index < 0) return reply({ code: 'MP001', message: 'This recipe is no longer available' }, 400);
      recipes.splice(index, 1);
      return reply(null);
    }
    if (name === 'meal_planner_recipes') {
      if (!state.schemaReady) return reply({ code: 'PGRST205', message: 'Table not found' }, 404);
      if (verb === 'GET') return reply(recipes);
      if (state.failRecipe) return reply({ message: 'Recipe save failed' }, 503);
      if (verb === 'POST') {
        const recipe = { ...request.postDataJSON(), id: 'new-recipe' };
        recipes.push(recipe);
        return reply([recipe], 201);
      }
      const filter = url.searchParams.get('id');
      if (!filter?.startsWith('eq.')) return reply({ message: 'An exact recipe filter is required' }, 400);
      const index = recipes.findIndex(recipe => recipe.id === filter.slice(3));
      if (index < 0) return reply([]);
      if (verb === 'PATCH') {
        Object.assign(recipes[index], request.postDataJSON());
        return reply([recipes[index]]);
      }
    }
    if (name === 'shopping_snapshot') return reply({ member: true, tripId: state.tripId, items, history: [] });
    if (name === 'shopping_save_item') {
      const data: { p_trip: string; p_item: string | null; p_name: string; p_quantity: string; p_variant: string; p_category: Category } =
        request.postDataJSON();
      if (data.p_trip !== state.tripId || data.p_item !== null) return reply({ message: 'Unexpected write' }, 400);
      if (data.p_name === state.failItem) return reply({ message: 'Item save failed' }, 503);
      items.push({
        id: `item-${items.length + 1}`, trip_id: data.p_trip, checked: false, carry_count: 0,
        name: data.p_name, quantity: data.p_quantity, variant: data.p_variant, category: data.p_category,
      });
      return reply(null);
    }
    return reply({ message: `Unexpected test request ${verb} ${url.pathname}` }, 500);
  });
  return state;
}

test('creates a recipe, keeps a failed draft, edits and reorders steps, then deletes it', async ({ context, page }) => {
  const state = await stub(context);
  await page.goto('./');
  await page.getByRole('link', { name: /Meal Planner/ }).click();
  await expect(page).toHaveURL(/#\/meal-planner$/);
  await page.getByRole('button', { name: 'Add recipe' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByLabel('Recipe title').fill('Tomato pasta');
  await editor.getByLabel('Servings').fill('3');
  await editor.getByLabel('Ingredient name').fill('Tomatoes');
  await editor.getByLabel('Quantity').fill('250 g');
  await editor.getByLabel('Variant').fill('cherry');
  await editor.getByLabel('Instructions').fill('Slice the tomatoes.');
  await editor.getByRole('button', { name: 'Add step' }).click();
  await editor.getByLabel('Instructions').nth(1).fill('Boil the pasta.');
  state.failRecipe = true;
  await editor.getByRole('button', { name: 'Save recipe' }).click();
  await expect(editor.getByRole('alert')).toContainText('Couldn’t save');
  await expect(editor.getByLabel('Instructions').nth(1)).toHaveValue('Boil the pasta.');
  state.failRecipe = false;
  await editor.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('heading', { name: 'Tomato pasta' })).toBeVisible();
  await expect(page.getByText('Serves 3')).toBeVisible();
  await page.getByRole('button', { name: 'Edit recipe' }).click();
  await editor.getByLabel('Instructions').nth(1).fill('Boil salted water and cook the pasta.');
  await editor.getByRole('button', { name: 'Move step 2 up' }).click();
  await editor.getByRole('button', { name: 'Save recipe' }).click();
  const steps = page.getByRole('region', { name: 'Cooking steps' }).getByRole('listitem');
  await expect(steps).toHaveText(['Boil salted water and cook the pasta.', 'Slice the tomatoes.']);
  await page.reload();
  await page.getByRole('button', { name: 'Open Tomato pasta' }).click();
  await expect(steps).toHaveText(['Boil salted water and cook the pasta.', 'Slice the tomatoes.']);
  await page.getByRole('button', { name: 'Delete recipe' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Tomato pasta' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete recipe' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete recipe' }).click();
  await expect(page.getByText('No recipes yet.', { exact: false })).toBeVisible();
  expect(state.recipes).toEqual([]);
});

test('shows who added another household’s recipe, without Edit or Delete', async ({ context, page }) => {
  const shared = { ...sample, id: 'shared', title: 'Borrowed curry' };
  const state = await stub(context, [sample, shared]);
  state.credits = [
    { id: sample.id, household_name: 'Our home', mine: true },
    { id: shared.id, household_name: 'Other home', mine: false },
  ];
  await page.goto('./#/meal-planner');
  await page.getByRole('button', { name: 'Open Borrowed curry' }).click();
  await expect(page.getByRole('heading', { name: 'Borrowed curry' })).toBeVisible();
  await expect(page.getByText('Added by Other home')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit recipe' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete recipe' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add to Shopping List Pal' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to recipes' }).click();
  await page.getByRole('button', { name: `Open ${sample.title}` }).click();
  await expect(page.getByRole('button', { name: 'Edit recipe' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete recipe' })).toBeVisible();
  await expect(page.getByText(/Added by/)).toHaveCount(0);
});

test('skips duplicates, categorises shopping ingredients and retries just the unfinished selection', async ({ context, page }) => {
  const state = await stub(context, [sample], [
    { id: 'lemon', trip_id: 'trip-1', checked: true, carry_count: 0, name: 'LEMON', quantity: '2', variant: 'unwaxed', category: 'produce' },
  ]);
  await page.goto('./#/meal-planner');
  await page.getByRole('button', { name: `Open ${sample.title}` }).click();
  const ingredients = page.getByRole('region', { name: 'Ingredients' });
  for (const checkbox of await ingredients.getByRole('checkbox').all()) await checkbox.check();
  state.failItem = 'Potatoes';
  await ingredients.getByRole('button', { name: 'Add to Shopping List Pal' }).click();
  await expect(ingredients.getByRole('status')).toContainText('Added 1. Skipped 1');
  await expect(ingredients.getByRole('status')).toContainText('retry');
  await expect(ingredients.getByRole('checkbox', { name: /Potatoes/ })).toBeChecked();
  await expect(ingredients.getByRole('checkbox', { name: /Chicken/ })).not.toBeChecked();
  state.failItem = '';
  await ingredients.getByRole('button', { name: 'Add to Shopping List Pal' }).click();
  await expect(ingredients.getByRole('status')).toContainText('Added 1. Skipped 0');
  expect(state.items.map(({ name, quantity, variant, category }) => [name, quantity, variant, category])).toEqual([
    ['LEMON', '2', 'unwaxed', 'produce'], ['Chicken thighs', '400 g', 'boneless', 'chilled'], ['Potatoes', '500 g', 'baby', 'produce'],
  ]);

  await ingredients.getByRole('checkbox', { name: /Potatoes/ }).check();
  state.items.pop();
  state.failItem = 'Potatoes';
  await ingredients.getByRole('button', { name: 'Add to Shopping List Pal' }).click();
  await expect(ingredients.getByRole('status')).toContainText('retry');
  state.tripId = 'trip-2';
  state.failItem = '';
  await ingredients.getByRole('button', { name: 'Add to Shopping List Pal' }).click();
  await expect(ingredients.getByRole('status')).toContainText('That shopping list closed.');
  expect(state.items.some(item => item.trip_id === 'trip-2')).toBe(false);
});

test('sends snacks and kitchen supplies to their shopping categories', async ({ context, page }) => {
  const recipe = { ...sample, ingredients: [
    { name: 'Crackers', quantity: '1 pack', variant: '' },
    { name: 'Kitchen paper', quantity: '1 roll', variant: '' },
    { name: 'Kitchen foil', quantity: '1 roll', variant: '' },
  ] };
  const state = await stub(context, [recipe]);
  await page.goto('./#/meal-planner');
  await page.getByRole('button', { name: `Open ${recipe.title}` }).click();
  const ingredients = page.getByRole('region', { name: 'Ingredients' });
  for (const checkbox of await ingredients.getByRole('checkbox').all()) await checkbox.check();
  await ingredients.getByRole('button', { name: 'Add to Shopping List Pal' }).click();
  await expect(ingredients.getByRole('status')).toContainText('Added 3');
  expect(state.items.map(item => item.category)).toEqual(['snacks', 'home_use', 'misc']);
});

test('shows setup and offline states and renders the phone view in both themes', async ({ context, page }) => {
  const state = await stub(context, [sample]);
  state.schemaReady = false;
  await page.goto('./#/meal-planner');
  await expect(page.getByText(/Meal Planner isn’t set up yet/)).toBeVisible();
  state.schemaReady = true;
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByRole('button', { name: `Open ${sample.title}` }).click();
  const menuButton = page.getByRole('button', { name: 'Open menu' });
  const menu = page.getByRole('dialog', { name: 'Home Hub' });
  async function theme(value: 'light' | 'dark') {
    const previous = page.url();
    await menuButton.click();
    await expect(menu.getByRole('link', { name: 'Meal Planner' })).toHaveAttribute('aria-current', 'page');
    await menu.getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByRole('combobox', { name: 'Theme' }).selectOption(value);
    await page.goto(previous);
    await page.getByRole('button', { name: `Open ${sample.title}` }).click();
    await expect(page.getByRole('heading', { name: sample.title })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', value);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    const dir = process.env.MEAL_SCREENSHOTS;
    if (dir) await page.screenshot({ path: join(dir, `meal-planner-${value}-phone.png`), fullPage: true, animations: 'disabled' });
  }
  await theme('light');
  await theme('dark');
  await context.setOffline(true);
  await expect(page.getByText('Connect to the internet to view Meal Planner.')).toBeVisible();
  await expect(page.getByText(sample.title, { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(sample.title);
  await context.setOffline(false);
  await expect(page.getByRole('heading', { name: sample.title })).toBeVisible();
});

test('scans a card photo into an unsaved draft that is saved only after review', async ({ context, page }) => {
  const state = await stub(context);
  await page.goto('./#/meal-planner');
  await page.getByRole('button', { name: 'Scan a card' }).click();
  const dialog = page.getByRole('dialog', { name: 'Scan a recipe card' });
  await expect(dialog.getByRole('button', { name: 'Read card' })).toBeDisabled();
  const card = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 640;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff8ec';
    ctx.fillRect(0, 0, 900, 640);
    ctx.fillStyle = '#e4002b';
    ctx.fillRect(0, 0, 900, 90);
    ctx.fillStyle = '#222';
    ctx.font = 'bold 44px Georgia';
    ctx.fillText('Sticky Teriyaki Salmon', 40, 170);
    ctx.font = '26px sans-serif';
    ['150g basmati rice', '2 salmon fillets', '1 pak choi', '30ml teriyaki sauce'].forEach((line, i) => ctx.fillText(line, 40, 250 + i * 50));
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('[data-meal="scan-file"]').setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: Buffer.from(card, 'base64') });
  await expect(dialog.getByRole('img', { name: 'Card photo 1' })).toBeVisible();
  const dir = process.env.MEAL_SCREENSHOTS;
  if (dir) await page.screenshot({ path: join(dir, 'meal-planner-scan-phone.png'), animations: 'disabled' });

  state.scanReply = { status: 429, body: { error: 'daily_limit', message: 'Today’s 50 card scans are used up. Type the recipe instead, or scan again tomorrow.' } };
  await dialog.getByRole('button', { name: 'Read card' }).click();
  await expect(dialog.getByRole('status')).toContainText('Today’s 50 card scans are used up');

  state.scanReply = { status: 200, body: { scans_left: 17, recipe: {
    title: 'Sticky Teriyaki Salmon', servings: null,
    ingredients: [{ name: 'Basmati rice', quantity: '150g', variant: '' }, { name: 'Salmon fillets', quantity: '2', variant: 'skin-on' }],
    steps: ['Rinse the rice\nSimmer it for 12 min with a lid on\nFluff it up with a fork and keep warm', 'Glaze the salmon with teriyaki and roast for 10 min.'],
  } } };
  await dialog.getByRole('button', { name: 'Read card' }).click();
  const editor = page.getByRole('dialog', { name: 'Check scanned recipe' });
  await expect(editor.getByText('not saved yet')).toBeVisible();
  await expect(editor.getByLabel('Recipe title')).toHaveValue('Sticky Teriyaki Salmon');
  await expect(editor.getByLabel('Servings')).toHaveValue('2');
  await expect(editor.getByLabel('Ingredient name')).toHaveCount(2);
  await expect(editor.getByLabel('Instructions').nth(1)).toHaveValue('Glaze the salmon with teriyaki and roast for 10 min.');
  // Multi-line steps show in full rather than scrolling inside a two-line box.
  const firstStep = editor.getByLabel('Instructions').first();
  await expect(firstStep).toHaveValue(/Rinse the rice\nSimmer/);
  expect(await firstStep.evaluate(box => box.scrollHeight - box.clientHeight)).toBeLessThanOrEqual(2);
  expect(state.scans).toHaveLength(2);
  for (const sent of state.scans) {
    expect(sent.kind).toBe('recipe_card');
    expect(sent.images).toHaveLength(1);
    // Re-encoded on the phone, so the original file and its hidden details are never sent.
    expect(sent.images[0].mime_type).toBe('image/jpeg');
    expect(sent.images[0].data).not.toBe(card);
  }
  expect(state.recipes).toEqual([]);
  if (dir) await page.screenshot({ path: join(dir, 'meal-planner-scan-review-phone.png'), animations: 'disabled' });

  await editor.getByLabel('Servings').fill('4');
  await editor.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('heading', { name: 'Sticky Teriyaki Salmon' })).toBeVisible();
  expect(state.recipes.map(({ title, servings, ingredients }) => [title, servings, ingredients.length])).toEqual([['Sticky Teriyaki Salmon', 4, 2]]);
  expect(state.recipes[0].tags).toEqual([]);
});
import { householdContext } from '../../../hub/tests/mock-household';

test('suggested scan tags are confirmed on the check screen, with the oven temperature', async ({ context, page }) => {
  const state = await stub(context);
  state.scanReply = { status: 200, body: { scans_left: 17, recipe: {
    title: 'Sticky Teriyaki Salmon', servings: 2, ingredients: [{ name: 'Salmon fillets', quantity: '2', variant: '' }],
    steps: ['Preheat the oven to 220°C/200°C (fan)/gas 7', 'Roast the salmon for 10 min.'],
    tags: ['fish', 'salmon', 'oven'], oven_temperature: 220,
  } } };
  await page.goto('./#/meal-planner');
  await page.getByRole('button', { name: 'Scan a card' }).click();
  const dialog = page.getByRole('dialog', { name: 'Scan a recipe card' });
  const card = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 120;
    canvas.getContext('2d')!.fillRect(0, 0, 50, 50);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('[data-meal="scan-file"]').setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: Buffer.from(card, 'base64') });
  await dialog.getByRole('button', { name: 'Read card' }).click();
  const editor = page.getByRole('dialog', { name: 'Check scanned recipe' });
  await expect(editor.getByText('change the suggested tags')).toBeVisible();
  const tags = editor.getByRole('region', { name: 'Tags' });
  await expect(tags.getByRole('checkbox', { checked: true })).toHaveCount(3);
  await expect(tags.getByLabel('Pre-heat temperature (°C, optional)')).toHaveValue('220');
  // The user changes a suggestion; Vegetarian with a fish tag is refused before saving.
  await tags.getByRole('checkbox', { name: 'Vegetarian' }).check();
  await editor.getByRole('button', { name: 'Save recipe' }).click();
  await expect(editor.getByRole('alert')).toHaveText('A vegetarian recipe can’t also have a meat or fish tag.');
  await tags.getByRole('checkbox', { name: 'Vegetarian' }).uncheck();
  await tags.getByRole('checkbox', { name: 'Fish' }).uncheck();
  await editor.getByRole('button', { name: 'Save recipe' }).click();
  await expect(page.getByRole('heading', { name: 'Sticky Teriyaki Salmon' })).toBeVisible();
  expect(state.recipes.map(({ tags, oven_temperature }) => [tags, oven_temperature])).toEqual([[['salmon', 'oven'], 220]]);
  await expect(page.getByText('Pre-heat the oven to 220 °C')).toBeVisible();
});

test('searches by partial name, ingredient or tag and filters by all selected tags', async ({ context, page }) => {
  const recipes: Recipe[] = [
    sample,
    { id: 'soup', title: 'Roasted tomato soup', servings: 4, ingredients: [{ name: 'Tomatoes', quantity: '6', variant: '' }],
      steps: ['Roast and blend.'], tags: ['soup', 'vegetarian', 'oven'], oven_temperature: null },
    { id: 'prawn', title: 'Garlic prawn linguine', servings: 2, ingredients: [{ name: 'King prawns', quantity: '150g', variant: '' }],
      steps: ['Cook the pasta.'], tags: ['pasta', 'fish', 'prawns'], oven_temperature: null },
    { id: 'bake', title: 'Chicken pasta bake', servings: 2, ingredients: [{ name: 'Penne', quantity: '200g', variant: '' }],
      steps: ['Bake.'], tags: ['pasta', 'chicken', 'meat', 'oven'], oven_temperature: 200 },
  ];
  await stub(context, recipes);
  await page.goto('./#/meal-planner');
  const library = page.getByRole('region', { name: 'Recipe library' }).or(page.locator('[data-meal="library"]'));
  const titles = library.locator('.meal-recipe strong');
  await expect(titles).toHaveText(['Chicken pasta bake', 'Garlic prawn linguine', 'Lemon chicken traybake', 'Roasted tomato soup']);
  await expect(library.locator('.meal-oven')).toHaveCount(3);
  const search = page.getByRole('searchbox', { name: 'Search recipes' });
  await search.fill('LINGU');
  await expect(titles).toHaveText(['Garlic prawn linguine']);
  await search.fill('tomato');
  await expect(titles).toHaveText(['Roasted tomato soup']);
  await search.fill('potato');
  await expect(titles).toHaveText(['Lemon chicken traybake']);
  await search.fill('prawn');
  await expect(titles).toHaveText(['Garlic prawn linguine']);
  await search.fill('vegetarian');
  await expect(titles).toHaveText(['Roasted tomato soup']);
  await search.fill('');
  await page.getByText('Filter by tag').click();
  await page.getByRole('button', { name: 'Pasta', exact: true }).click();
  await expect(titles).toHaveText(['Chicken pasta bake', 'Garlic prawn linguine']);
  await page.getByRole('button', { name: 'Oven', exact: true }).click();
  await expect(titles).toHaveText(['Chicken pasta bake']);
  await expect(page.getByText('1 of 4 recipes')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pasta', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  const dir = process.env.MEAL_SCREENSHOTS;
  if (dir) await page.screenshot({ path: join(dir, 'meal-planner-search-tags-phone.png'), fullPage: true, animations: 'disabled' });
  await search.fill('soup');
  await expect(page.getByText('No recipes match.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear tag filters' }).click();
  await expect(titles).toHaveText(['Roasted tomato soup']);

  await search.fill('');
  await page.getByRole('button', { name: 'Open Chicken pasta bake' }).click();
  await expect(page.getByRole('list', { name: 'Tags' }).getByRole('listitem')).toHaveText(['Meat', 'Pasta', 'Chicken', 'Oven']);
  await expect(page.getByText('Pre-heat the oven to 200 °C')).toBeVisible();
});
