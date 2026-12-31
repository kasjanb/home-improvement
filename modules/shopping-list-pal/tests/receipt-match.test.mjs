import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReview, candidatesFor, matchLine, readableName, receiptKey, receiptLines, reviewTotals, storeFor, tokens, unresolved } from '../src/receipt.ts';

const item = (id, name, variant = '', category = 'other') => ({ id, trip_id: 't', name, variant, category, quantity: '', checked: true });
const list = [
  item('milk', 'Milk', 'Semi skimmed 2 pints', 'other'),
  item('milk4', 'Milk', 'Semi skimmed 4 pints', 'other'),
  item('bananas', 'Bananas', '', 'produce'),
  item('chicken', 'Chicken breast', '', 'chilled'),
  item('beans', 'Baked beans', '4 pack'),
];
const products = [
  { id: 'p-bananas', name: 'Bananas', variant: '', category: 'produce' },
  { id: 'p-yog', name: 'Greek yoghurt', variant: '500g', category: 'other' },
  { id: 'p-bread', name: 'Sourdough bread', variant: '', category: 'other' },
];
const candidates = candidatesFor(list, products);

// Synthetic Sainsbury's receipt lines with typical till abbreviations.
const sainsburys = {
  store: "SAINSBURY'S SUPERMARKETS LTD", date: '2026-12-28', total_pence: 1612,
  items: [
    { label: 'JS SEMI SKMD MILK 2PT', quantity: 1, unit: 'each', amount_pence: 165, saving_pence: 0, uncertain: false },
    { label: 'JS BANANAS LOOSE', quantity: 0.81, unit: 'kg', amount_pence: 73, saving_pence: 0, uncertain: false },
    { label: 'JS CHKN BRST FILLETS 640G', quantity: 1, unit: 'each', amount_pence: 450, saving_pence: 125, uncertain: false },
    { label: 'HEINZ BAKED BNZ 4X415G', quantity: 1, unit: 'each', amount_pence: 400, saving_pence: 0, uncertain: false },
    { label: 'TULIPS 10 STEM', quantity: 1, unit: 'each', amount_pence: 400, saving_pence: 0, uncertain: true },
    { label: 'JS SEMI SKMD MILK 2PT', quantity: 1, unit: 'each', amount_pence: 165, saving_pence: 0, uncertain: false },
    { label: 'CARRIER BAG', quantity: 1, unit: 'each', amount_pence: 10, saving_pence: 0, uncertain: false },
  ],
  adjustments: [
    { label: 'NECTAR PRICE SAVING', kind: 'loyalty', amount_pence: 50, already_in_item_prices: false },
    { label: 'YOU SAVED', kind: 'discount', amount_pence: 175, already_in_item_prices: true },
  ],
};

test('normalises receipt wording, sizes and abbreviations', () => {
  assert.equal(receiptKey('  js  semi skmd\tmilk 2pt '), 'JS SEMI SKMD MILK 2PT');
  assert.deepEqual(tokens('JS ORG SEMI SKMD MILK 2PT'), { words: ['organic', 'semi', 'skimmed', 'milk'], sizes: ['2pt'] });
  assert.deepEqual(tokens('Semi skimmed 2 pints'), { words: ['semi', 'skimmed'], sizes: ['2pt'] });
  assert.deepEqual(tokens("M&S Greek Yogurt 500 g"), { words: ['greek', 'yoghurt'], sizes: ['500g'] });
  assert.deepEqual(tokens('HEINZ BAKED BNZ 4X415G'), { words: ['heinz', 'baked', 'bean'], sizes: ['4pk', '415g'] });
  assert.deepEqual(tokens('Yoghurt 1kg').sizes, tokens('yoghurt 1000 g').sizes);
  assert.equal(readableName('JS TULIPS 10 STEM'), 'Tulips 10 stem');
  assert.equal(storeFor("SAINSBURY'S SUPERMARKETS LTD", ["Sainsbury's", 'M&S'], 'M&S'), "Sainsbury's");
  assert.equal(storeFor('Marks & Spencer Simply Food', ["Sainsbury's", 'M&S'], "Sainsbury's"), 'M&S');
  assert.equal(storeFor(null, ["Sainsbury's"], "Sainsbury's"), "Sainsbury's");
  assert.equal(storeFor('Co-op', ["Sainsbury's"], "Sainsbury's"), 'Co-op');
});

test('matches and keeps the category of a household item on a receipt', () => {
  const options = candidatesFor([item('foil', 'Kitchen foil', '', 'misc')], []);
  const receipt = { ...sainsburys, items: [{ ...sainsburys.items[0], label: 'KITCHEN FOIL' }] };
  const { rows } = buildReview(receipt, options, []);
  assert.deepEqual(rows[0].choice, { type: 'item', id: 'foil' });
  assert.equal(receiptLines(rows, options)[0].category, 'misc');
});

test('suggests abbreviated matches without preselecting them, and respects sizes', () => {
  // Expanded abbreviations that spell out exactly one list item, size included, are preselected.
  assert.deepEqual(matchLine('JS SEMI SKMD MILK 2PT', candidates, []).choice, { type: 'item', id: 'milk' });
  assert.deepEqual(matchLine('JS SEMI SKMD MILK 4PT', candidates, []).choice, { type: 'item', id: 'milk4' });
  const milk = matchLine('JS ORG SEMI SKMD MILK 2PT', candidates, []);
  assert.equal(milk.confidence, 'medium');
  assert.equal(milk.choice, null);
  assert.deepEqual(milk.suggestions.map(entry => entry.id).slice(0, 2), ['milk', 'milk4']);
  const chicken = matchLine('JS CHKN BRST FILLETS 640G', candidates, []);
  assert.deepEqual([chicken.confidence, chicken.suggestions[0].id], ['medium', 'chicken']);
  const beans = matchLine('HEINZ BAKED BNZ 4X415G', candidates, []);
  assert.deepEqual([beans.confidence, beans.suggestions[0].id], ['medium', 'beans']);
  const yoghurt = matchLine('GREEK YOG 1KG', candidates, []);
  assert.equal(yoghurt.suggestions[0]?.id, 'p-yog');
  assert.match(yoghurt.reason, /size differs/);
  assert.equal(yoghurt.choice, null);
  // The list item wins over the identical past product, and an exact name is preselected.
  const bananas = matchLine('JS BANANAS LOOSE', candidates, []);
  assert.deepEqual([bananas.confidence, bananas.choice], ['high', { type: 'item', id: 'bananas' }]);
  assert.deepEqual(matchLine('TULIPS 10 STEM', candidates, []), { confidence: 'low', reason: 'No match found', choice: null, suggestions: [] });
  assert.equal(candidates.some(entry => entry.id === 'p-bananas'), false);
});

test('learned receipt names are preselected and map to the list item for that product', () => {
  const aliases = [
    { receipt_key: 'JS SEMI SKMD MILK 2PT', product_id: 'p-milk', name: 'milk', variant: 'semi skimmed 2 pints', category: 'other', confirmed: 3 },
    { receipt_key: 'SOURDOUGH BLOOMER', product_id: 'p-bread', name: 'Sourdough bread', variant: '', category: 'other', confirmed: 1 },
    { receipt_key: 'GONE', product_id: 'p-gone', name: 'Old product', variant: '', category: 'other', confirmed: 1 },
  ];
  assert.deepEqual(matchLine('js semi skmd milk 2pt', candidates, aliases).choice, { type: 'item', id: 'milk' });
  assert.deepEqual(matchLine('SOURDOUGH BLOOMER', candidates, aliases), {
    confidence: 'high', reason: 'You confirmed this receipt name before', choice: { type: 'product', id: 'p-bread' },
    suggestions: [candidates.find(entry => entry.id === 'p-bread')],
  });
  assert.notEqual(matchLine('GONE', candidates, aliases).confidence, 'high');
});

test('reconciles reviewed lines with the receipt total and combines repeated items', () => {
  const aliases = [{ receipt_key: 'JS SEMI SKMD MILK 2PT', product_id: 'p-milk', name: 'Milk', variant: 'Semi skimmed 2 pints', category: 'other', confirmed: 1 }];
  const { rows, adjustments } = buildReview(sainsburys, candidates, aliases);
  assert.deepEqual(rows.map(row => row.confidence), ['high', 'high', 'medium', 'medium', 'low', 'high', 'low']);
  assert.deepEqual(adjustments.map(entry => entry.include), [true, false]);
  assert.equal(unresolved(rows).length, 4);

  rows[2].choice = { type: 'item', id: 'chicken' };
  rows[3].choice = { type: 'item', id: 'beans' };
  rows[4].choice = { type: 'extra', name: ' ', category: 'other' };
  rows[6].choice = { type: 'fee' };
  assert.deepEqual(unresolved(rows).map(row => row.label), ['TULIPS 10 STEM']);
  rows[4].choice = { type: 'extra', name: 'Tulips', category: 'other' };
  assert.equal(unresolved(rows).length, 0);

  // Items 1653 + bag 10 − Nectar 50 = 1613, one penny more than paid.
  assert.deepEqual(reviewTotals(rows, adjustments, 1612), { items: 1653, adjust: -40, calculated: 1613, difference: -1 });
  rows[5].amount_pence = 164;
  assert.equal(reviewTotals(rows, adjustments, 1612).difference, 0);
  rows[3].choice = { type: 'ignore' };
  assert.deepEqual(reviewTotals(rows, adjustments, null), { items: 1252, adjust: -40, calculated: 1212, difference: null });
  rows[3].choice = { type: 'item', id: 'beans' };

  const lines = receiptLines(rows, candidates);
  assert.deepEqual(lines.map(line => [line.item_id, line.label, line.amount_pence, line.quantity, line.unit, line.saving_pence, line.receipt_label]), [
    ['milk', 'Milk', 329, 2, 'each', 0, 'JS SEMI SKMD MILK 2PT'],
    ['bananas', 'Bananas', 73, 0.81, 'kg', 0, 'JS BANANAS LOOSE'],
    ['chicken', 'Chicken breast', 450, 1, 'each', 125, 'JS CHKN BRST FILLETS 640G'],
    ['beans', 'Baked beans', 400, 1, 'each', 0, 'HEINZ BAKED BNZ 4X415G'],
    [null, 'Tulips', 400, 1, 'each', 0, 'TULIPS 10 STEM'],
  ]);
});
