import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleRequest } from '../../../supabase/functions/scan-receipt/index.ts';

const env = { GEMINI_API_KEY: 'test-gemini-key', SUPABASE_URL: 'https://project.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_test' };
const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDEiLCJlbWFpbCI6InNob3BwZXJAZXhhbXBsZS5jb20ifQ.sig';
const photo = { mime_type: 'image/jpeg', data: Buffer.from('synthetic receipt photo').toString('base64') };

// A realistic synthetic Sainsbury's receipt as Gemini might return it, including fields to be cleaned.
const synthetic = {
  store: "Sainsbury's",
  date: '2026-12-28',
  total_pence: 2187,
  items: [
    { label: 'JS ORG SEMI SKMD MILK 2PT', quantity: 1, unit: 'each', amount_pence: 165, saving_pence: 0, uncertain: false },
    { label: 'JS BANANAS LOOSE', quantity: 0.8125, unit: 'kg', amount_pence: 73, saving_pence: 0, uncertain: false },
    { label: 'JS CHKN BRST FILLETS 640G', quantity: 1, unit: 'each', amount_pence: 450, saving_pence: 125, uncertain: false },
    { label: 'TULIPS 10 STEM', quantity: 1, unit: 'each', amount_pence: 400, saving_pence: 0, uncertain: true },
    { label: '', quantity: 1, unit: 'each', amount_pence: 99, saving_pence: 0, uncertain: true },
    { label: 'HEINZ BAKED BNZ 4PK', quantity: -2, unit: 'pallet', amount_pence: 349.6, saving_pence: 'x', uncertain: 'no', secret: 'ignored' },
  ],
  adjustments: [
    { label: 'MEAL DEAL SAVING', kind: 'multibuy', amount_pence: 150, already_in_item_prices: false },
    { label: 'NECTAR POINTS', kind: 'loyalty', amount_pence: 0, already_in_item_prices: false },
    { label: 'BAG', kind: 'surcharge', amount_pence: 10, already_in_item_prices: false },
  ],
  card_last_digits: '1234',
};

function stub({ allowance = { status: 200, body: { left: 19, user: '00000000-0000-4000-8000-000000000001', day: '2026-12-31' } }, gemini = { status: 200, body: geminiReply(synthetic) } } = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), init });
    const answer = String(url).includes('/rest/v1/rpc/shopping_scan_reserve') ? allowance
      : String(url).includes('/rest/v1/rpc/shopping_scan_refund') ? { status: 200, body: true } : gemini;
    return new Response(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body), { status: answer.status });
  };
  return { calls, fetcher };
}

function geminiReply(receipt) {
  return { candidates: [{ content: { parts: [{ text: 'thinking about it', thought: true }, { text: JSON.stringify(receipt) }] } }] };
}

const scan = (body, headers = {}) => new Request('https://project.supabase.co/functions/v1/scan-receipt', {
  method: 'POST',
  headers: { authorization: `Bearer ${jwt}`, apikey: 'sb_publishable_from_app', origin: 'https://kasjanb.github.io', 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

test('reads a receipt with only the photos sent to Gemini and returns cleaned line items', async () => {
  const { calls, fetcher } = stub();
  const response = await handleRequest(scan({ images: [photo, photo] }), env, fetcher);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://kasjanb.github.io');
  const { receipt, scans_left } = await response.json();
  assert.equal(scans_left, 19);
  assert.deepEqual([receipt.store, receipt.date, receipt.total_pence], ["Sainsbury's", '2026-12-28', 2187]);
  assert.deepEqual(receipt.items.map(item => [item.label, item.quantity, item.unit, item.amount_pence, item.saving_pence, item.uncertain]), [
    ['JS ORG SEMI SKMD MILK 2PT', 1, 'each', 165, 0, false],
    ['JS BANANAS LOOSE', 0.813, 'kg', 73, 0, false],
    ['JS CHKN BRST FILLETS 640G', 1, 'each', 450, 125, false],
    ['TULIPS 10 STEM', 1, 'each', 400, 0, true],
    ['HEINZ BAKED BNZ 4PK', 1, 'each', 350, 0, false],
  ]);
  assert.deepEqual(receipt.adjustments, [
    { label: 'MEAL DEAL SAVING', kind: 'multibuy', amount_pence: 150, already_in_item_prices: false },
    { label: 'BAG', kind: 'discount', amount_pence: 10, already_in_item_prices: false },
  ]);
  assert.equal('card_last_digits' in receipt, false);

  // The allowance check uses the shopper's own session; Gemini gets the key, prompt and photos only.
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://project.supabase.co/rest/v1/rpc/shopping_scan_reserve');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${jwt}`);
  assert.equal(calls[0].init.headers.apikey, 'sb_publishable_from_app');
  assert.equal(calls[1].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent');
  assert.deepEqual(Object.keys(calls[1].init.headers).sort(), ['content-type', 'x-goog-api-key']);
  assert.equal(calls[1].init.headers['x-goog-api-key'], 'test-gemini-key');
  const sent = JSON.parse(calls[1].init.body);
  assert.deepEqual(sent.contents[0].parts.slice(1), [{ inline_data: photo }, { inline_data: photo }]);
  assert.equal(sent.generationConfig.responseMimeType, 'application/json');
  assert.ok(sent.generationConfig.responseJsonSchema.properties.items);
  for (const secret of [jwt, '00000000-0000-4000-8000-000000000001', 'shopper@example.com', 'sb_publishable']) {
    assert.equal(calls[1].init.body.includes(secret), false, `${secret} must not be sent to Gemini`);
  }
});

test('refuses before calling Gemini when signed out, not configured, not a member, over a daily limit or turned off', async () => {
  const cases = [
    [scan({ images: [photo] }, { authorization: '' }), env, {}, 401, 'signed_out', 0],
    [scan({ images: [photo] }), { ...env, GEMINI_API_KEY: '' }, {}, 503, 'not_configured', 0],
    [scan({ images: [] }), env, {}, 400, 'bad_request', 0],
    [scan({ images: [photo, photo, photo, photo] }), env, {}, 400, 'bad_request', 0],
    [scan({ images: [{ mime_type: 'image/gif', data: photo.data }] }), env, {}, 400, 'bad_request', 0],
    [scan({ images: [{ mime_type: 'image/jpeg', data: 'A'.repeat(5_600_004) }] }), env, {}, 413, 'too_large', 0],
    [scan({ images: [photo] }), env, { allowance: { status: 403, body: { code: '42501', message: 'Household access is required' } } }, 403, 'not_member', 1],
    [scan({ images: [photo] }), env, { allowance: { status: 401, body: { code: 'PGRST301', message: 'JWT expired' } } }, 401, 'signed_out', 1],
    [scan({ images: [photo] }), env, { allowance: { status: 400, body: { code: 'SL008', message: 'Today’s receipt scans are used up.' } } }, 429, 'daily_limit', 1],
    [scan({ images: [photo] }), env, { allowance: { status: 400, body: { code: 'SL010', message: 'Home Hub has reached today’s receipt scan limit.' } } }, 429, 'app_daily_limit', 1],
    [scan({ images: [photo] }), env, { allowance: { status: 400, body: { code: 'SL011', message: 'Scanning is turned off for your household.' } } }, 403, 'scans_off', 1],
    [scan({ images: [photo] }), env, { allowance: { status: 404, body: { code: 'PGRST202', message: 'missing' } } }, 503, 'migration_missing', 1],
  ];
  for (const [request, environment, options, status, code, fetches] of cases) {
    const { calls, fetcher } = stub(options);
    const response = await handleRequest(request, environment, fetcher);
    assert.equal(response.status, status, code);
    assert.equal((await response.json()).error, code);
    assert.equal(calls.length, fetches, `${code}: Gemini must not be called`);
  }
  const preflight = await handleRequest(new Request('https://x/functions/v1/scan-receipt', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://kasjanb.github.io');
});

test('refunds scans Gemini failed to read, with the server key only, and logs no receipt content', async () => {
  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  const server = { ...env, SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_server_only' }) };
  const refundCalls = calls => calls.filter(call => call.url.endsWith('/rest/v1/rpc/shopping_scan_refund'));
  try {
    for (const [gemini, status, code, refunded] of [
      [{ status: 500, body: { error: { message: 'JS ORG SEMI SKMD MILK 2PT failed' } } }, 502, 'scan_failed', true],
      [{ status: 429, body: { error: { message: 'quota' } } }, 429, 'provider_busy', true],
      [{ status: 200, body: { candidates: [{ content: { parts: [{ text: 'not json' }] } }] } }, 502, 'scan_failed', true],
      [{ status: 200, body: 'garbage' }, 502, 'scan_failed', true],
      // A photo Gemini rejects still counts, so bad uploads can't buy unlimited reads.
      [{ status: 400, body: { error: { message: 'invalid image' } } }, 502, 'scan_failed', false],
    ]) {
      const { calls, fetcher } = stub({ gemini });
      const response = await handleRequest(scan({ images: [photo] }), { ...server, GEMINI_MODEL: 'gemini-helium' }, fetcher);
      assert.equal(response.status, status);
      assert.equal((await response.json()).error, code);
      const refunds = refundCalls(calls);
      assert.equal(refunds.length, refunded ? 1 : 0, `${gemini.status} refund`);
      if (refunded) {
        assert.deepEqual(JSON.parse(refunds[0].init.body), { p_user: '00000000-0000-4000-8000-000000000001', p_day: '2026-12-31', p_kind: 'receipt' });
        assert.deepEqual(refunds[0].init.headers, { apikey: 'sb_secret_server_only', 'content-type': 'application/json' });
      }
      for (const call of calls.filter(call => !call.url.endsWith('shopping_scan_refund'))) {
        assert.equal(JSON.stringify(call.init.headers).includes('sb_secret'), false, 'the server key stays out of other requests');
      }
    }

    const timeout = stub();
    const late = await handleRequest(scan({ images: [photo] }), { ...env, SUPABASE_SERVICE_ROLE_KEY: 'eyJservice.role.jwt' }, async (url, init) => {
      if (String(url).includes('/rest/v1/')) return timeout.fetcher(url, init);
      throw new DOMException('aborted', 'AbortError');
    });
    assert.equal((await late.json()).error, 'scan_timeout');
    const [refund] = refundCalls(timeout.calls);
    assert.equal(refund.init.headers.authorization, 'Bearer eyJservice.role.jwt');

    const succeeded = stub();
    assert.equal((await handleRequest(scan({ images: [photo] }), server, succeeded.fetcher)).status, 200);
    assert.equal(refundCalls(succeeded.calls).length, 0, 'a successful read counts');

    // 500 and unreadable answers are retried once before giving up and refunding; a rejected photo isn't retried.
    assert.deepEqual(logged, ['scan-receipt: Gemini returned 500', 'scan-receipt: Gemini returned 500',
      'scan-receipt: Gemini answer was not JSON', 'scan-receipt: Gemini answer was not JSON',
      'scan-receipt: Gemini answer was not JSON', 'scan-receipt: Gemini answer was not JSON',
      'scan-receipt: Gemini returned 400']);
  } finally {
    console.error = original;
  }
});

test('retries once quietly when Gemini is briefly overloaded, and reads receipts with low thinking', async () => {
  const replies = [{ status: 503, body: { error: { message: 'overloaded' } } }];
  const sent = [];
  const original = console.error;
  console.error = () => {};
  try {
    const response = await handleRequest(scan({ images: [photo] }), env, async (url, init) => {
      if (String(url).includes('/rest/v1/')) return new Response(JSON.stringify({ left: 7, user: '00000000-0000-4000-8000-000000000001', day: '2026-12-31' }));
      sent.push(JSON.parse(init.body));
      const reply = replies.shift() ?? { status: 200, body: geminiReply({ store: 'M&S', date: '2026-12-30', total_pence: 1234, items: [], adjustments: [] }) };
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    });
    assert.equal(response.status, 200);
    const { receipt, scans_left } = await response.json();
    assert.deepEqual([receipt.store, receipt.date, receipt.total_pence, scans_left], ['M&S', '2026-12-30', 1234, 7]);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0].generationConfig.thinkingConfig, { thinkingLevel: 'LOW' });
  } finally {
    console.error = original;
  }
});
