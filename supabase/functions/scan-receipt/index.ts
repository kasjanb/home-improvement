// Shopping List Pal: reads a receipt photo with Google Gemini and returns structured line items.
// Meal Planner: with `kind: 'recipe_card'`, reads printed recipe card photos (e.g. Gousto) instead.
//
// Deploy as the Supabase Edge Function `scan-receipt`. The Gemini key lives only in the
// function secret GEMINI_API_KEY. Only the images and fixed instructions are sent to
// Google: no name, email, user ID or household details. Images and scanned text are never
// stored or logged. Each member gets 20 receipt scans and, separately, 50 card scans a day.
// Self-contained so it can be pasted into the Supabase dashboard editor.

export interface Env {
  GEMINI_API_KEY?: string;
  /** Optional; a free-tier model that reads images. */
  GEMINI_MODEL?: string;
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  /** Named publishable keys as JSON, provided by newer Supabase projects. */
  SUPABASE_PUBLISHABLE_KEYS?: string;
  /** Server-only keys Supabase provides to Edge Functions; used only to refund a failed scan. */
  SUPABASE_SECRET_KEYS?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** Optional comma-separated list of web origins allowed to call the function. */
  ALLOWED_ORIGINS?: string;
}

export type Unit = 'each' | 'kg' | 'l';
export type AdjustmentKind = 'discount' | 'multibuy' | 'loyalty' | 'voucher' | 'fee';

export interface ReceiptItem {
  label: string;
  quantity: number;
  unit: Unit;
  amount_pence: number;
  saving_pence: number;
  uncertain: boolean;
}

export interface ReceiptAdjustment {
  label: string;
  kind: AdjustmentKind;
  amount_pence: number;
  already_in_item_prices: boolean;
}

export interface Receipt {
  store: string | null;
  date: string | null;
  total_pence: number | null;
  items: ReceiptItem[];
  adjustments: ReceiptAdjustment[];
}

export type ScanKind = 'receipt' | 'recipe_card';

export interface RecipeCard {
  title: string;
  servings: number | null;
  ingredients: { name: string; quantity: string; variant: string }[];
  steps: string[];
  /** Suggested tag slugs from the shared tag list, for the member to confirm. */
  tags: string[];
  /** The card's pre-heat temperature in °C. */
  oven_temperature: number | null;
}

/** From meal_planner_card_context(): the household's member count (2 to 4) and the tags Gemini may suggest. */
export interface CardContext {
  portions: number;
  tags: { slug: string; name: string; diet: string | null }[];
}

const DEFAULT_CARD_CONTEXT: CardContext = { portions: 2, tags: [] };

export const DEFAULT_MODEL = 'gemini-3.8-flash';
export const MAX_IMAGES = 3;
/** Base64 characters per image (about 4 MB decoded); the app sends about 1 MB per photo. */
export const MAX_IMAGE_CHARS = 5_600_000;
const MAX_BODY_CHARS = MAX_IMAGES * MAX_IMAGE_CHARS + 10_000;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const DEFAULT_ORIGINS = ['https://kasjanb.github.io', 'http://localhost:5173', 'http://localhost:4173'];
/** Total time for reading, including one retry; stays under Supabase's 150 s function limit. */
const TIMEOUT_MS = 110_000;
const CARD_TIMEOUT_MS = 110_000;
/** Retry only if at least this much of the time is left. */
const RETRY_MIN_MS = 40_000;

const PROMPT = `You read photos of one UK supermarket till receipt (usually Sainsbury's or M&S) and return its contents as JSON.
Several photos are parts of the same long receipt, top to bottom, and may overlap: list each printed line once.
Rules:
- All money is GBP in whole pence as integers (£1.65 = 165).
- items: one entry per product line, in printed order. label is the product text exactly as printed, without the price.
  quantity is the number of packs (e.g. "2 @ £1.10" is quantity 2), or the weight/volume for weighed goods
  (e.g. "0.650 kg @ £2.00/kg" is quantity 0.65, unit kg). Otherwise quantity 1, unit each.
  amount_pence is the money charged for that line.
- If a saving is printed directly under one product and applies only to it (e.g. "Nectar Price Saving", "Sparks offer",
  "Price reduced"), subtract it from that product's amount_pence and put it in saving_pence. Otherwise saving_pence is 0.
- adjustments: multi-buy or meal-deal savings spanning several products, basket coupons, vouchers, loyalty or Nectar points
  redeemed, colleague discount (kind discount/multibuy/loyalty/voucher, positive amount_pence), and fees such as carrier bags
  only if printed separately from products (kind fee). Set already_in_item_prices to true only if the receipt shows the
  saving was already deducted from the item lines.
- total_pence is the final amount payable after all discounts and points, as charged to card or cash.
  It is not a subtotal, cash tendered, change given, or a balance.
- Ignore payment card details, loyalty card numbers, points earned or balances, "You saved" summaries, VAT analysis,
  store address, staff and till numbers, barcodes and adverts.
- store is the retailer name; date is the purchase date as YYYY-MM-DD; use null if not readable.
  UK receipts print the day first (e.g. 30/12/26 or 30DEC2026 is 2026-12-30); a two-digit year is 20YY. Use the
  transaction date and time line, never offer, voucher, coupon or points expiry dates.
- Set uncertain to true for any item whose label, quantity or amount you can't read confidently. Never guess a missing line.`;

/** The card instructions: amounts for the household's member count and tags only from the shared list. */
export function cardPrompt({ portions, tags }: CardContext = DEFAULT_CARD_CONTEXT) {
  const older = portions === 4
    ? 'double every printed amount (e.g. "120g" becomes "240g", "1" becomes "2") and servings is 4'
    : 'use the amounts as printed and servings is 2';
  const tagRules = tags.length ? `
- tags: suggest tags that clearly fit, using only the value before the colon from this list:
${tags.map(tag => `  ${tag.slug}: ${tag.name}`).join('\n')}
  Suggest oven when a step uses the oven (e.g. preheat or bake). Suggest a meat, fish or seafood tag when it's a main
  ingredient, with the matching dish type. Suggest vegetarian only when there is no meat or fish. Use [] if unsure.` : `
- tags is always [].`;
  return `You read photos of one printed recipe card (usually a Gousto card) and return the recipe as JSON.
The photos usually show both sides of the card: one side has the title and ingredients, the other the numbered cooking steps.
Photos may be sideways or upside down. Combine all photos and list everything once.
Rules:
- title is the recipe name as printed, in full, without times, codes or taglines.
- The amounts are for ${portions} people. servings is the number of people the ingredient amounts you return are for:
  - Newer cards have a table with columns such as x2, x3 and x4: use only the x${portions} column, and servings is ${portions}.
  - Older cards say "Ingredients for 2 [Double for 4 people]": ${older}.
  - Otherwise use the amounts for ${portions} people if printed, else the smallest portion size printed, with servings
    set to match, or null if none is printed.
- ingredients: every ingredient in printed order. Then add each item from the "You need" line (e.g. salt, pepper,
  olive oil, flour) as its own ingredient with an empty quantity, ignoring "(or dietary alternatives)".
  Equipment is not an ingredient: on newer cards everything after the "|" on the "You need" line (e.g. baking paper,
  oven-proof dish) is equipment, and older cards list it under "Special equipment". Leave equipment out.
  - quantity is the amount with its unit, moved out of the name, e.g. "2", "120g", "15ml", "1tsp",
    "2 x 150g", "0.5tbsp & 1tbsp"; or "" if none.
  - name is the ingredient without the amount and without allergen codes such as A1, A7 or "A10, A12",
    e.g. "British rump pavé steaks", "Dijon mustard".
  - variant is "" unless the card prints a separate description that isn't part of the product name.
- steps: one string per numbered step, in order. Keep each printed line or sentence of that step on its own line,
  separated by a newline. Keep the wording exactly, including bracketed plurals such as "carrot[s]".
  Leave out the step numbers and the "Instructions for 2 [for 4]" heading.${tagRules}
- oven_temperature is the oven temperature in °C from the step that preheats the oven, as a whole number, using the
  first (non-fan) temperature, e.g. 220 for "220°C/200°C (fan)/gas 7"; or null if no oven temperature is printed.
- Leave out nutrition tables, allergen lists, special equipment, QR code and Spotify text, "Remember to wash" notes,
  cooking times, recipe codes, "Printed sustainably" and photo captions.
- Copy text exactly as printed. Never invent an ingredient, amount or step you can't read; leave it out.`;
}

// Lengths are enforced by cleanRecipeCard rather than the schema.
const cardText = (description: string) => ({ type: 'string', description });
export const cardSchema = ({ tags }: CardContext = DEFAULT_CARD_CONTEXT) => ({
  type: 'object',
  properties: {
    title: cardText('Recipe name'),
    servings: { type: ['integer', 'null'], minimum: 1, maximum: 999, description: 'People the quantities serve' },
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: cardText('Ingredient, e.g. Chicken breast'),
          quantity: cardText('Amount with unit, e.g. 250g, or empty'),
          variant: cardText('Extra description, e.g. diced, or empty'),
        },
        required: ['name', 'quantity', 'variant'],
      },
    },
    steps: { type: 'array', items: cardText('One cooking step') },
    tags: { type: 'array', items: tags.length ? { type: 'string', enum: tags.map(tag => tag.slug) } : cardText('Tag') },
    oven_temperature: { type: ['integer', 'null'], minimum: 50, maximum: 300, description: 'Oven temperature in °C' },
  },
  required: ['title', 'servings', 'ingredients', 'steps', 'tags', 'oven_temperature'],
});

const money = { type: 'integer', minimum: 0, maximum: 10_000_000 };
export const RECEIPT_SCHEMA = {
  type: 'object',
  properties: {
    store: { type: ['string', 'null'], description: "Retailer, e.g. Sainsbury's or M&S" },
    date: { type: ['string', 'null'], description: 'Purchase date, YYYY-MM-DD' },
    total_pence: { type: ['integer', 'null'], minimum: 0, maximum: 10_000_000, description: 'Amount payable after all discounts, in pence' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Product text as printed' },
          quantity: { type: 'number', minimum: 0 },
          unit: { type: 'string', enum: ['each', 'kg', 'l'] },
          amount_pence: { ...money, description: 'Money charged for the line, after any saving printed for this product only' },
          saving_pence: { ...money, description: 'Saving printed for this product only and already subtracted' },
          uncertain: { type: 'boolean' },
        },
        required: ['label', 'quantity', 'unit', 'amount_pence', 'saving_pence', 'uncertain'],
      },
    },
    adjustments: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          kind: { type: 'string', enum: ['discount', 'multibuy', 'loyalty', 'voucher', 'fee'] },
          amount_pence: money,
          already_in_item_prices: { type: 'boolean' },
        },
        required: ['label', 'kind', 'amount_pence', 'already_in_item_prices'],
      },
    },
  },
  required: ['store', 'date', 'total_pence', 'items', 'adjustments'],
};

type Fetch = typeof fetch;

class Failure extends Error {
  status: number;
  code: string;
  /** True when Gemini timed out or failed on its side, so the scan shouldn't count. */
  refund: boolean;
  constructor(status: number, code: string, message: string, refund = false) {
    super(message);
    this.status = status;
    this.code = code;
    this.refund = refund;
  }
}

function text(value: unknown, max = 100) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function pence(value: unknown) {
  const number = typeof value === 'number' ? Math.round(value) : NaN;
  return Number.isFinite(number) ? Math.min(Math.max(number, 0), 10_000_000) : null;
}

/** Keeps only well-formed fields from the model's answer, so the app never trusts raw output. */
export function cleanReceipt(raw: unknown): Receipt {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = (value: unknown, max: number) => (Array.isArray(value) ? value : []).slice(0, max)
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object');
  const date = typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date)
    && !Number.isNaN(Date.parse(`${data.date}T12:00:00Z`)) ? data.date : null;
  const items = list(data.items, 300).flatMap(item => {
    const label = text(item.label);
    const amount = pence(item.amount_pence);
    if (!label || amount === null) return [];
    const unit: Unit = item.unit === 'kg' || item.unit === 'l' ? item.unit : 'each';
    const quantity = typeof item.quantity === 'number' ? Math.round(item.quantity * 1000) / 1000 : 1;
    return [{
      label, unit, amount_pence: amount,
      quantity: quantity > 0 && quantity <= 9999 ? quantity : 1,
      saving_pence: pence(item.saving_pence) ?? 0,
      uncertain: item.uncertain === true,
    }];
  });
  const kinds: AdjustmentKind[] = ['discount', 'multibuy', 'loyalty', 'voucher', 'fee'];
  const adjustments = list(data.adjustments, 50).flatMap(entry => {
    const amount = pence(entry.amount_pence);
    if (!amount) return [];
    return [{
      label: text(entry.label) || 'Adjustment',
      kind: kinds.includes(entry.kind as AdjustmentKind) ? entry.kind as AdjustmentKind : 'discount',
      amount_pence: amount,
      already_in_item_prices: entry.already_in_item_prices === true,
    }];
  });
  return { store: text(data.store, 60) || null, date, total_pence: pence(data.total_pence), items, adjustments };
}

/** Keeps only well-formed recipe fields, within the Meal Planner database limits. */
export function cleanRecipeCard(raw: unknown, context: CardContext = DEFAULT_CARD_CONTEXT): RecipeCard {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = (value: unknown) => (Array.isArray(value) ? value : []).slice(0, 100);
  const servings = typeof data.servings === 'number' ? Math.round(data.servings) : NaN;
  const ingredients = list(data.ingredients).flatMap(entry => {
    const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    // Gousto prints allergen codes after names, e.g. "Dijon mustard A10, A12".
    const name = text(item.name, 100).replace(/(?:[\s,]+A\d{1,2})+$/, '').trim();
    return name ? [{ name, quantity: text(item.quantity, 24), variant: text(item.variant, 80) }] : [];
  });
  // Keeps the printed lines of each step, tidying the spaces within each line.
  const steps = list(data.steps).map(step => (typeof step === 'string' ? step : '').split(/\r?\n/)
    .map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
    .replace(/^(?:step\s*\d+|\d+[.):])\s*/i, '').slice(0, 4000).trim()).filter(Boolean);
  const known = new Map(context.tags.map(tag => [tag.slug, tag.diet]));
  let tags = [...new Set(list(data.tags).filter((tag): tag is string => typeof tag === 'string' && known.has(tag)))];
  // Matches the database rule: never Vegetarian together with a meat or fish tag.
  if (tags.some(tag => known.get(tag) === 'meat' || known.get(tag) === 'fish')) tags = tags.filter(tag => known.get(tag) !== 'vegetarian');
  const oven = typeof data.oven_temperature === 'number' ? Math.round(data.oven_temperature) : NaN;
  return {
    title: text(data.title, 120),
    servings: servings >= 1 && servings <= 999 ? servings : null,
    ingredients,
    steps,
    tags,
    oven_temperature: oven >= 50 && oven <= 300 ? oven : null,
  };
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const configured = env.ALLOWED_ORIGINS?.split(',').map(origin => origin.trim()).filter(Boolean);
  const allowed = configured?.length ? configured : DEFAULT_ORIGINS;
  const origin = request.headers.get('origin') ?? '';
  return {
    'access-control-allow-origin': allowed.includes('*') ? '*' : allowed.includes(origin) ? origin : allowed[0],
    'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
    'access-control-allow-methods': 'POST, OPTIONS',
    vary: 'origin',
  };
}

function readKind(body: unknown): ScanKind {
  const kind = (body as { kind?: unknown } | null)?.kind;
  if (kind === undefined || kind === 'receipt') return 'receipt';
  if (kind === 'recipe_card') return kind;
  throw new Failure(400, 'bad_request', 'Unknown scan type.');
}

function readImages(body: unknown) {
  const images = (body as { images?: unknown } | null)?.images;
  if (!Array.isArray(images) || images.length < 1 || images.length > MAX_IMAGES) {
    throw new Failure(400, 'bad_request', `Send between 1 and ${MAX_IMAGES} photos.`);
  }
  return images.map(image => {
    const { mime_type, data } = (image ?? {}) as { mime_type?: unknown; data?: unknown };
    if (typeof mime_type !== 'string' || !IMAGE_TYPES.includes(mime_type) || typeof data !== 'string' || !data) {
      throw new Failure(400, 'bad_request', 'Each photo must be a JPEG, PNG or WebP image.');
    }
    if (data.length > MAX_IMAGE_CHARS) throw new Failure(413, 'too_large', 'A photo is too large. Try again with a smaller photo.');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Failure(400, 'bad_request', 'A photo could not be read.');
    return { mime_type, data };
  });
}

function namedKey(json: string | undefined) {
  try {
    const keys = JSON.parse(json ?? '{}') as Record<string, string>;
    return keys.default ?? Object.values(keys)[0];
  } catch {
    return undefined;
  }
}

const publishableKey = (env: Env) => namedKey(env.SUPABASE_PUBLISHABLE_KEYS);

interface Reservation {
  left: number;
  user: string;
  day: string;
  kind: ScanKind;
}

/** Uses one of today's scans with the caller's own session; this also proves household membership. */
async function useAllowance(request: Request, env: Env, fetcher: Fetch, kind: ScanKind) {
  const card = kind === 'recipe_card';
  const key = request.headers.get('apikey') || env.SUPABASE_ANON_KEY || publishableKey(env);
  if (!env.SUPABASE_URL || !key) throw new Failure(503, 'not_configured', card ? 'Card scanning isn’t set up yet.' : 'Receipt scanning isn’t set up yet.');
  const response = await fetcher(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/shopping_scan_reserve`, {
    method: 'POST',
    headers: { authorization: request.headers.get('authorization')!, apikey: key, 'content-type': 'application/json' },
    body: JSON.stringify({ p_kind: kind }),
  });
  const result = await response.json().catch(() => null) as
    { code?: string; message?: string; left?: unknown; user?: unknown; day?: unknown } | null;
  if (response.ok && result && typeof result.left === 'number' && typeof result.user === 'string' && typeof result.day === 'string') {
    return { left: result.left, user: result.user, day: result.day, kind } satisfies Reservation;
  }
  const problem = result && typeof result === 'object' ? result : {};
  if (problem.code === 'SL008') {
    throw new Failure(429, 'daily_limit', card ? 'Today’s 50 card scans are used up. Type the recipe instead, or scan again tomorrow.'
      : 'Today’s 20 receipt scans are used up. Type the prices instead, or scan again tomorrow.');
  }
  if (problem.code === 'SL010') {
    throw new Failure(429, 'app_daily_limit', card ? 'Home Hub has reached today’s card scan limit. Type the recipe instead, or scan again tomorrow.'
      : 'Home Hub has reached today’s receipt scan limit. Type the prices instead, or scan again tomorrow.');
  }
  if (problem.code === 'SL011') {
    throw new Failure(403, 'scans_off', card ? 'Card scanning is turned off for your household. Type the recipe instead.'
      : 'Receipt scanning is turned off for your household. Type the prices instead.');
  }
  if (problem.code === 'PGRST202' || problem.code === '42883') {
    throw new Failure(503, 'migration_missing', card ? 'Card scanning needs its database update (migration 016).'
      : 'Receipt scanning needs its database update (migration 016).');
  }
  if (response.status === 401 || problem.code === 'PGRST301' || problem.code === 'PGRST303') {
    throw new Failure(401, 'signed_out', card ? 'Sign in again to scan cards.' : 'Sign in again to scan receipts.');
  }
  if (problem.code === '42501' || response.status === 403) {
    throw new Failure(403, 'not_member', card ? 'Only approved household members can scan cards.' : 'Only approved household members can scan receipts.');
  }
  throw new Failure(502, 'backend_error', 'Couldn’t check your scan allowance. Try again.');
}

/** Reads the household's portions and the tag list with the caller's session. Falls back to 2 people and no tags. */
async function readCardContext(request: Request, env: Env, fetcher: Fetch): Promise<CardContext> {
  const key = request.headers.get('apikey') || env.SUPABASE_ANON_KEY || publishableKey(env);
  try {
    const response = await fetcher(`${env.SUPABASE_URL!.replace(/\/$/, '')}/rest/v1/rpc/meal_planner_card_context`, {
      method: 'POST',
      headers: { authorization: request.headers.get('authorization')!, apikey: key!, 'content-type': 'application/json' },
      body: '{}',
    });
    if (!response.ok) return DEFAULT_CARD_CONTEXT;
    const data = await response.json() as { portions?: unknown; tags?: unknown } | null;
    const portions = typeof data?.portions === 'number' && Number.isInteger(data.portions)
      ? Math.min(4, Math.max(2, data.portions)) : 2;
    const tags = (Array.isArray(data?.tags) ? data.tags : []).slice(0, 100).flatMap(entry => {
      const tag = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      return typeof tag.slug === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(tag.slug) && typeof tag.name === 'string'
        ? [{ slug: tag.slug, name: text(tag.name, 40), diet: typeof tag.diet === 'string' ? tag.diet : null }] : [];
    });
    return { portions, tags };
  } catch {
    return DEFAULT_CARD_CONTEXT;
  }
}

/** Gives back a scan Gemini couldn't read, using the server-only key, so the member can't refund scans themselves. */
async function refundScan(env: Env, fetcher: Fetch, reservation: Reservation) {
  const key = namedKey(env.SUPABASE_SECRET_KEYS) || env.SUPABASE_SERVICE_ROLE_KEY;
  if (!env.SUPABASE_URL || !key) {
    console.error('scan-receipt: no service key, so a failed scan was not refunded');
    return;
  }
  try {
    const response = await fetcher(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/shopping_scan_refund`, {
      method: 'POST',
      headers: { apikey: key, ...(key.startsWith('eyJ') ? { authorization: `Bearer ${key}` } : {}), 'content-type': 'application/json' },
      body: JSON.stringify({ p_user: reservation.user, p_day: reservation.day, p_kind: reservation.kind }),
    });
    if (!response.ok) console.error(`scan-receipt: refund returned ${response.status}`);
  } catch {
    console.error('scan-receipt: refund failed');
  }
}

async function askGemini(images: { mime_type: string; data: string }[], env: Env, fetcher: Fetch, kind: ScanKind = 'receipt',
  context: CardContext = DEFAULT_CARD_CONTEXT) {
  const card = kind === 'recipe_card';
  const what = card ? 'card' : 'receipt';
  const retry = card ? 'Try again, or type the recipe.' : 'Try again, or type the total.';
  const model = (env.GEMINI_MODEL || DEFAULT_MODEL).trim();
  const deadline = Date.now() + (card ? CARD_TIMEOUT_MS : TIMEOUT_MS);
  // Copying printed text needs little reasoning, so ask the default model to think less and answer sooner:
  // at its default level long receipts and cards often ran past the timeout.
  // Other models may not accept this setting, so it applies only to the default.
  const thinking = model === DEFAULT_MODEL ? { thinkingConfig: { thinkingLevel: 'LOW' } } : {};
  const request = JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: card ? cardPrompt(context) : PROMPT }, ...images.map(image => ({ inline_data: image }))] }],
    generationConfig: {
      temperature: 0, responseMimeType: 'application/json', responseJsonSchema: card ? cardSchema(context) : RECEIPT_SCHEMA, ...thinking,
    },
  });
  let parsed: unknown;
  for (let attempt = 1; ; attempt++) {
    // The free tier is often briefly overloaded; one quiet retry saves the shopper a manual one, time permitting.
    const canRetry = attempt === 1 && deadline - Date.now() > RETRY_MIN_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
    let response: Response;
    try {
      response = await fetcher(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'x-goog-api-key': env.GEMINI_API_KEY!, 'content-type': 'application/json' },
        body: request,
      });
    } catch {
      throw new Failure(504, 'scan_timeout', `Reading the ${what} took too long. ${retry}`, true);
    } finally {
      clearTimeout(timer);
    }
    if (response.status === 429) throw new Failure(429, 'provider_busy', `The ${what} reader is busy. Wait a minute and try again.`, true);
    if (!response.ok) {
      // Status only: the provider's error body could echo request content.
      console.error(`scan-receipt: Gemini returned ${response.status}`);
      if (response.status >= 500 && canRetry) continue;
      // Gemini's own faults don't count; a request it rejects (4xx) still does, so bad photos can't buy unlimited reads.
      throw new Failure(502, 'scan_failed', `Couldn’t read the ${what}. ${retry}`, response.status >= 500);
    }
    const body = await response.json().catch(() => null) as
      { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] } | null;
    const answer = body?.candidates?.[0]?.content?.parts?.filter(part => !part.thought).map(part => part.text ?? '').join('') ?? '';
    try {
      parsed = JSON.parse(answer);
      break;
    } catch {
      console.error('scan-receipt: Gemini answer was not JSON');
      if (canRetry) continue;
      throw new Failure(502, 'scan_failed', card ? 'Couldn’t read the card. Try a clearer photo, or type the recipe.'
        : 'Couldn’t read the receipt. Try a clearer photo, or type the total.', true);
    }
  }
  if (!card) return cleanReceipt(parsed);
  const recipe = cleanRecipeCard(parsed, context);
  if (!recipe.title && !recipe.ingredients.length && !recipe.steps.length) {
    throw new Failure(422, 'nothing_found', 'No recipe was found in the photos. Try a clearer photo of the card.');
  }
  return recipe;
}

export async function handleRequest(request: Request, env: Env, fetcher: Fetch = fetch): Promise<Response> {
  const headers = corsHeaders(request, env);
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), {
    status, headers: { ...headers, 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  try {
    if (request.method !== 'POST') throw new Failure(405, 'bad_request', 'Use POST.');
    if (!/^Bearer\s+\S+/i.test(request.headers.get('authorization') ?? '')) {
      throw new Failure(401, 'signed_out', 'Sign in again to scan receipts.');
    }
    if (!env.GEMINI_API_KEY) throw new Failure(503, 'not_configured', 'Receipt scanning isn’t set up yet.');
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_CHARS) {
      throw new Failure(413, 'too_large', 'The photos are too large. Try again with fewer or smaller photos.');
    }
    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS) throw new Failure(413, 'too_large', 'The photos are too large. Try again with fewer or smaller photos.');
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new Failure(400, 'bad_request', 'The request could not be read.');
    }
    const kind = readKind(body);
    const images = readImages(body);
    const reservation = await useAllowance(request, env, fetcher, kind);
    let result: Receipt | RecipeCard;
    try {
      const context = kind === 'recipe_card' ? await readCardContext(request, env, fetcher) : undefined;
      result = await askGemini(images, env, fetcher, kind, context);
    } catch (error) {
      if (error instanceof Failure && error.refund) await refundScan(env, fetcher, reservation);
      throw error;
    }
    const scansLeft = reservation.left;
    return reply(200, kind === 'recipe_card' ? { recipe: result, scans_left: scansLeft } : { receipt: result, scans_left: scansLeft });
  } catch (error) {
    if (error instanceof Failure) return reply(error.status, { error: error.code, message: error.message });
    console.error('scan-receipt: unexpected failure');
    return reply(500, { error: 'unexpected', message: 'Something went wrong. Try again, or type the total.' });
  }
}

// Starts the server only in the Supabase (Deno) runtime, so tests can import this file in Node.
const deno = (globalThis as unknown as {
  Deno?: { serve(handler: (request: Request) => Promise<Response>): void; env: { toObject(): Record<string, string> } };
}).Deno;
if (deno) deno.serve(request => handleRequest(request, deno.env.toObject() as Env));
