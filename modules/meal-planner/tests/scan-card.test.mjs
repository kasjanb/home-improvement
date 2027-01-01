import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRequest } from '../../../supabase/functions/scan-receipt/index.ts';

const env = { GEMINI_API_KEY: 'test-gemini-key', SUPABASE_URL: 'https://project.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_test' };
const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDEiLCJlbWFpbCI6ImNvb2tAZXhhbXBsZS5jb20ifQ.sig';
const photo = { mime_type: 'image/jpeg', data: Buffer.from('synthetic recipe card').toString('base64') };

const tags = [
  { slug: 'meat', name: 'Meat', diet: 'meat' }, { slug: 'vegetarian', name: 'Vegetarian', diet: 'vegetarian' },
  { slug: 'chicken', name: 'Chicken', diet: 'meat' }, { slug: 'oven', name: 'Oven', diet: null },
];

function stub(answer, allowance = { status: 200, body: { left: 18, user: '00000000-0000-4000-8000-000000000001', day: '2026-12-31' } },
  context = { status: 200, body: { portions: 2, tags } }) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), init });
    const reply = String(url).includes('/rest/v1/rpc/shopping_scan_reserve') ? allowance
      : String(url).includes('/rest/v1/rpc/meal_planner_card_context') ? context
      : String(url).includes('/rest/v1/rpc/shopping_scan_refund') ? { status: 200, body: true }
      : { status: 200, body: { candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] } };
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  };
  const gemini = () => JSON.parse(calls.find(call => call.url.includes('generativelanguage')).init.body);
  return { calls, fetcher, gemini };
}

const scan = body => new Request('https://project.supabase.co/functions/v1/scan-receipt', {
  method: 'POST',
  headers: { authorization: `Bearer ${jwt}`, apikey: 'sb_publishable_app', origin: 'https://kasjanb.github.io', 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('reads a recipe card with only the photos and card instructions sent to Gemini', async () => {
  const { calls, fetcher } = stub({
    title: '  Lemon   Chicken Traybake ',
    servings: 2.2,
    ingredients: [
      { name: 'Chicken thighs', quantity: '300g', variant: 'boneless' },
      { name: '', quantity: '1', variant: '' },
      { name: 'Garlic clove', quantity: 'x'.repeat(40), variant: 7 },
    ],
    steps: ['1. Heat the oven to 220°C.', 'Step 2 Roast for 25 min.', '   ', '2 onions go in the pan.'],
    tags: ['chicken', 'oven', 'chicken', 'vegetarian', 'made-up'],
    oven_temperature: 220.4,
    email: 'cook@example.com',
  });
  const response = await handleRequest(scan({ kind: 'recipe_card', images: [photo, photo] }), env, fetcher);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.scans_left, 18);
  assert.equal('receipt' in body, false);
  assert.deepEqual(body.recipe, {
    title: 'Lemon Chicken Traybake',
    servings: 2,
    ingredients: [
      { name: 'Chicken thighs', quantity: '300g', variant: 'boneless' },
      { name: 'Garlic clove', quantity: 'x'.repeat(24), variant: '' },
    ],
    steps: ['Heat the oven to 220°C.', 'Roast for 25 min.', '2 onions go in the pan.'],
    // Only listed tags, once each, and never Vegetarian next to a meat tag.
    tags: ['chicken', 'oven'],
    oven_temperature: 220,
  });

  assert.equal(calls[0].url, 'https://project.supabase.co/rest/v1/rpc/shopping_scan_reserve');
  assert.deepEqual(JSON.parse(calls[0].init.body), { p_kind: 'recipe_card' });
  assert.equal(calls[1].url, 'https://project.supabase.co/rest/v1/rpc/meal_planner_card_context');
  assert.equal(calls[1].init.headers.authorization, `Bearer ${jwt}`);
  const sent = JSON.parse(calls[2].init.body);
  assert.match(sent.contents[0].parts[0].text, /recipe card/);
  assert.deepEqual(sent.contents[0].parts.slice(1), [{ inline_data: photo }, { inline_data: photo }]);
  assert.ok(sent.generationConfig.responseJsonSchema.properties.steps);
  assert.deepEqual(sent.generationConfig.responseJsonSchema.properties.tags.items.enum, ['meat', 'vegetarian', 'chicken', 'oven']);
  assert.match(sent.contents[0].parts[0].text, /use only the x2 column/);
  assert.deepEqual(sent.generationConfig.thinkingConfig, { thinkingLevel: 'LOW' });
  for (const secret of [jwt, 'cook@example.com', '00000000-0000-4000-8000-000000000001', 'sb_publishable']) {
    assert.equal(calls[2].init.body.includes(secret), false, `${secret} must not be sent to Gemini`);
  }
});

test('keeps each step’s printed lines and drops Gousto allergen codes from names', async () => {
  // Shaped like Gemini's answer for a real older-style card (Chicken Schnitzel Burger).
  const { fetcher } = stub({
    title: 'Chicken Schnitzel Burger With Chips And Apple & Dill Slaw',
    servings: 2,
    ingredients: [
      { name: 'panko breadcrumbs A1', quantity: '30g', variant: '' },
      { name: 'Dijon mustard A10, A12', quantity: '18g', variant: '' },
      { name: 'brioche style buns A1', quantity: '2', variant: '' },
      { name: 'pepper', quantity: '', variant: '' },
    ],
    steps: [
      'Preheat the oven to 220°C/200°C (fan)/gas 7\n  Cut the potatoes   (skins on) into thin chips\n\nGive everything a good mix up',
      '2. Tap, tail, peel and grate the carrot[s]',
    ],
  });
  const { recipe } = await (await handleRequest(scan({ kind: 'recipe_card', images: [photo, photo] }), env, fetcher)).json();
  assert.deepEqual(recipe.ingredients.map(item => item.name), ['panko breadcrumbs', 'Dijon mustard', 'brioche style buns', 'pepper']);
  assert.deepEqual(recipe.steps, [
    'Preheat the oven to 220°C/200°C (fan)/gas 7\nCut the potatoes (skins on) into thin chips\nGive everything a good mix up',
    'Tap, tail, peel and grate the carrot[s]',
  ]);
});

test('rejects unknown kinds, empty results and over-limit scans with card wording', async () => {
  const unknown = stub({});
  const bad = await handleRequest(scan({ kind: 'menu', images: [photo] }), env, unknown.fetcher);
  assert.equal(bad.status, 400);
  assert.equal(unknown.calls.length, 0);

  const empty = await handleRequest(scan({ kind: 'recipe_card', images: [photo] }), env,
    stub({ title: ' ', servings: null, ingredients: [], steps: [] }).fetcher);
  assert.equal(empty.status, 422);
  assert.equal((await empty.json()).error, 'nothing_found');

  const limited = stub({}, { status: 400, body: { code: 'SL008', message: 'Today’s receipt scans are used up.' } });
  const response = await handleRequest(scan({ kind: 'recipe_card', images: [photo] }), env, limited.fetcher);
  assert.equal(response.status, 429);
  assert.match((await response.json()).message, /50 card scans are used up\. Type the recipe/);
  assert.equal(limited.calls.length, 1, 'Gemini must not be called');
});

test('refunds a card scan when Gemini times out, but not when the card simply had no recipe', async () => {
  const server = { ...env, SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_server_only' }) };
  const timeout = stub({});
  const late = await handleRequest(scan({ kind: 'recipe_card', images: [photo] }), server, async (url, init) => {
    if (String(url).includes('/rest/v1/')) return timeout.fetcher(url, init);
    throw new DOMException('aborted', 'AbortError');
  });
  assert.equal((await late.json()).error, 'scan_timeout');
  const refunds = timeout.calls.filter(call => call.url.endsWith('/rest/v1/rpc/shopping_scan_refund'));
  assert.deepEqual(refunds.map(call => JSON.parse(call.init.body)),
    [{ p_user: '00000000-0000-4000-8000-000000000001', p_day: '2026-12-31', p_kind: 'recipe_card' }]);

  const empty = stub({ title: '', servings: null, ingredients: [], steps: [] });
  await handleRequest(scan({ kind: 'recipe_card', images: [photo] }), server, empty.fetcher);
  assert.equal(empty.calls.some(call => call.url.endsWith('shopping_scan_refund')), false);
});

test('asks for the household’s portions, kept between 2 and 4, and copes without the card context', async () => {
  const answer = { title: 'Stew', servings: 4, ingredients: [{ name: 'Beef', quantity: '500g', variant: '' }], steps: ['Cook.'] };
  for (const [portions, expected] of [[1, 2], [3, 3], [4, 4], [9, 4]]) {
    const run = stub(answer, undefined, { status: 200, body: { portions, tags } });
    await handleRequest(scan({ kind: 'recipe_card', images: [photo] }), env, run.fetcher);
    const prompt = run.gemini().contents[0].parts[0].text;
    assert.match(prompt, new RegExp(`amounts are for ${expected} people`));
    assert.match(prompt, new RegExp(`use only the x${expected} column`));
    assert.match(prompt, expected === 4 ? /Double for 4 people\]": double every printed amount/ : /Double for 4 people\]": use the amounts as printed/);
  }

  const missing = stub(answer, undefined, { status: 404, body: { code: 'PGRST202' } });
  const response = await handleRequest(scan({ kind: 'recipe_card', images: [photo] }), env, missing.fetcher);
  const { recipe } = await response.json();
  assert.deepEqual([recipe.tags, recipe.oven_temperature], [[], null]);
  assert.match(missing.gemini().contents[0].parts[0].text, /amounts are for 2 people[\s\S]*tags is always \[\]/);
});
