// Receipt matching and review maths. Pure functions with type-only imports, so they can be
// unit-tested directly in Node.
import type { Category, Item } from './model';
import type { Unit } from './spending';

export type AdjustmentKind = 'discount' | 'multibuy' | 'loyalty' | 'voucher' | 'fee';

/** What the scan-receipt Edge Function returns. */
export interface ScannedReceipt {
  store: string | null;
  date: string | null;
  total_pence: number | null;
  items: { label: string; quantity: number; unit: Unit; amount_pence: number; saving_pence: number; uncertain: boolean }[];
  adjustments: { label: string; kind: AdjustmentKind; amount_pence: number; already_in_item_prices: boolean }[];
}

export interface KnownProduct { id: string; name: string; variant: string; category: Category }
export interface LearnedAlias { receipt_key: string; product_id: string; name: string; variant: string; category: Category; confirmed: number }
export interface ReceiptContext { aliases: LearnedAlias[]; products: KnownProduct[] }

/** Something a receipt line can be assigned to: an item on this trip's list, or a past product. */
export interface Candidate { kind: 'item' | 'product'; id: string; name: string; variant: string; category: Category }

export type Confidence = 'high' | 'medium' | 'low';

export type Choice =
  | { type: 'item' | 'product'; id: string }
  | { type: 'extra'; name: string; category: Category }
  | { type: 'fee' }
  | { type: 'ignore' };

export interface ReviewRow {
  label: string;
  amount_pence: number;
  quantity: number;
  unit: Unit;
  saving_pence: number;
  /** The reader couldn't read the label, quantity or amount confidently. */
  uncertain: boolean;
  confidence: Confidence;
  /** Why this match was suggested, for the review screen. */
  reason: string;
  choice: Choice | null;
  suggestions: Candidate[];
}

export interface ReviewAdjustment { label: string; kind: AdjustmentKind; amount_pence: number; already_in_item_prices: boolean; include: boolean }

/** Mirrors shopping_receipt_key() in migration 013. */
export function receiptKey(label: string) {
  return label.trim().replace(/\s+/g, ' ').toUpperCase();
}

const identity = (name: string, variant: string) =>
  `${name.trim().replace(/\s+/g, ' ').toLowerCase()}|${variant.trim().replace(/\s+/g, ' ').toLowerCase()}`;

// Retailer prefixes and filler printed on UK receipts that never identify a product.
const noise = new Set(['js', 'sains', 'sainsburys', 'sainsbury', 'sbys', 'by', 'ms', 'm', 's', 'mands', 'marks', 'spencer', 'the', 'and', 'of', 'with', 'ttd', 'tsco', 'loose', 'lse']);
// Common receipt abbreviations. Anything else is matched by prefix or by letters in order.
const expansions: Record<string, string> = {
  org: 'organic', orgnc: 'organic', skmd: 'skimmed', skm: 'skimmed', ssk: 'semi skimmed', whl: 'whole',
  chkn: 'chicken', chk: 'chicken', brst: 'breast', bnls: 'boneless', fllts: 'fillets', fillts: 'fillets', flts: 'fillets',
  bnz: 'beans', bns: 'beans', toms: 'tomatoes', tom: 'tomato', pots: 'potatoes', pot: 'potato',
  grn: 'green', rd: 'red', wht: 'white', brwn: 'brown', mlk: 'milk', btr: 'butter', crm: 'cream', yog: 'yoghurt',
  ygrt: 'yoghurt', yghrt: 'yoghurt', yogurt: 'yoghurt', chs: 'cheese', chdr: 'cheddar', mtr: 'mature', frsh: 'fresh',
  frz: 'frozen', fz: 'frozen', bnna: 'banana', bnnas: 'bananas', ban: 'banana', strwb: 'strawberries',
  strawb: 'strawberries', blueb: 'blueberries', rasp: 'raspberries', avo: 'avocado', avos: 'avocados', veg: 'vegetables',
  sw: 'sweet', swt: 'sweet', grnd: 'ground', mnc: 'mince', bf: 'beef', prk: 'pork', saus: 'sausages', smkd: 'smoked',
  unsmkd: 'unsmoked', sld: 'salad', lttc: 'lettuce', cucmbr: 'cucumber', cuc: 'cucumber', onin: 'onion', mush: 'mushrooms',
  mshrm: 'mushrooms', brd: 'bread', wmeal: 'wholemeal', sdough: 'sourdough', ff: 'free from', rf: 'reduced fat',
  pt: 'pint', pts: 'pints',
};
const sizeUnits: Record<string, string> = {
  pt: 'pt', pts: 'pt', pint: 'pt', pints: 'pt', g: 'g', gm: 'g', grams: 'g', kg: 'kg', ml: 'ml', cl: 'cl', l: 'l', ltr: 'l',
  litre: 'l', litres: 'l', liter: 'l', pk: 'pk', pack: 'pk', packs: 'pk', x: 'pk',
};

interface Tokens { words: string[]; sizes: string[] }

// Weights in grams and volumes in millilitres, so 1kg and 1000g compare as the same size.
const baseUnits: Record<string, [string, number]> = { kg: ['g', 1000], l: ['ml', 1000], cl: ['ml', 10] };
function size(amount: string, unit: string) {
  const [base, factor] = baseUnits[unit] ?? [unit, 1];
  return `${Math.round(Number(amount) * factor * 1000) / 1000}${base}`;
}

function singular(word: string) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(oes|shes|ches|ses)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

export function tokens(text: string): Tokens {
  const raw = text.toLowerCase().replace(/[’']/g, '').replace(/&/g, ' and ').split(/[^a-z0-9.]+/).filter(Boolean);
  const words: string[] = [];
  const sizes: string[] = [];
  for (let index = 0; index < raw.length; index++) {
    const token = raw[index].replace(/^\.+|\.+$/g, '');
    if (!token) continue;
    const multipack = /^(\d+)x(\d+(?:\.\d+)?)([a-z]+)$/.exec(token);
    if (multipack && sizeUnits[multipack[3]]) {
      sizes.push(`${Number(multipack[1])}pk`, size(multipack[2], sizeUnits[multipack[3]]));
      continue;
    }
    const joined = /^(\d+(?:\.\d+)?)([a-z]+)$/.exec(token);
    if (joined && sizeUnits[joined[2]]) {
      sizes.push(size(joined[1], sizeUnits[joined[2]]));
      continue;
    }
    if (/^\d+(?:\.\d+)?$/.test(token)) {
      const unit = sizeUnits[raw[index + 1] ?? ''];
      if (unit) {
        sizes.push(size(token, unit));
        index++;
      }
      continue;
    }
    if (noise.has(token)) continue;
    for (const word of (expansions[token] ?? token).split(' ')) if (word.length > 1) words.push(singular(word));
  }
  return { words, sizes };
}

/** How well a printed (often abbreviated) word stands for a candidate's word, from 0 to 1. */
function wordMatch(printed: string, word: string) {
  if (printed === word) return 1;
  if (printed.length >= 3 && word.startsWith(printed)) return 0.9;
  if (word.length >= 3 && printed.startsWith(word)) return 0.85;
  if (printed.length >= 3 && printed[0] === word[0]) {
    let position = 0;
    for (const letter of word) if (letter === printed[position]) position++;
    if (position === printed.length) return 0.8;
  }
  return 0;
}

function coverage(wanted: string[], available: string[]) {
  if (!wanted.length) return 0;
  return wanted.reduce((sum, word) => sum + Math.max(0, ...available.map(other => wordMatch(other, word))), 0) / wanted.length;
}

/** Sizes in the same measure that disagree, e.g. 2pt on the receipt but 4pt on the product. */
function sizeConflict(printed: string[], expected: string[]) {
  const measure = (size: string) => size.replace(/^[\d.]+/, '');
  return printed.some(size => expected.some(other => measure(other) === measure(size) && other !== size));
}

interface Scored { candidate: Candidate; score: number; exact: boolean; conflict: boolean }

/** Average of how well each printed word is explained by one of the candidate's words. */
function explained(printed: string[], words: string[]) {
  if (!printed.length) return 0;
  return printed.reduce((sum, word) => sum + Math.max(0, ...words.map(other => wordMatch(word, other))), 0) / printed.length;
}

function score(printed: Tokens, candidate: Candidate): Scored {
  const name = tokens(candidate.name);
  const variant = tokens(candidate.variant);
  const words = [...name.words, ...variant.words];
  const nameScore = coverage(name.words, printed.words);
  const variantScore = variant.words.length ? coverage(variant.words, printed.words) : nameScore;
  const conflict = sizeConflict(printed.sizes, [...name.sizes, ...variant.sizes]);
  let value = nameScore ? 0.6 * nameScore + 0.25 * explained(printed.words, words) + 0.15 * variantScore : 0;
  if (conflict) value *= 0.5;
  const exact = !conflict && name.words.length > 0 && [...printed.words].sort().join(' ') === [...words].sort().join(' ');
  return { candidate, score: value, exact, conflict };
}

/** The trip's list items first, then past products that aren't already on the list. */
export function candidatesFor(items: Item[], products: KnownProduct[]): Candidate[] {
  const listed = new Set(items.map(item => identity(item.name, item.variant)));
  return [
    ...items.map(item => ({ kind: 'item' as const, id: item.id, name: item.name, variant: item.variant, category: item.category })),
    ...products.filter(product => !listed.has(identity(product.name, product.variant)))
      .map(product => ({ kind: 'product' as const, id: product.id, name: product.name, variant: product.variant, category: product.category })),
  ];
}

export function matchLine(label: string, candidates: Candidate[], aliases: LearnedAlias[]):
  Pick<ReviewRow, 'confidence' | 'reason' | 'choice' | 'suggestions'> {
  const alias = aliases.find(entry => entry.receipt_key === receiptKey(label));
  if (alias) {
    const target = identity(alias.name, alias.variant);
    const candidate = candidates.find(entry => entry.kind === 'item' && identity(entry.name, entry.variant) === target)
      ?? candidates.find(entry => entry.kind === 'product' && entry.id === alias.product_id)
      ?? candidates.find(entry => identity(entry.name, entry.variant) === target);
    if (candidate) {
      return { confidence: 'high', reason: 'You confirmed this receipt name before', choice: { type: candidate.kind, id: candidate.id }, suggestions: [candidate] };
    }
  }
  const printed = tokens(label);
  const ranked = candidates.map(candidate => score(printed, candidate)).filter(entry => entry.score > 0.3)
    .sort((a, b) => b.score - a.score || Number(b.candidate.kind === 'item') - Number(a.candidate.kind === 'item'));
  const best = ranked[0];
  const suggestions = ranked.slice(0, 3).map(entry => entry.candidate);
  if (best?.exact && !ranked.slice(1).some(entry => entry.exact)) {
    return { confidence: 'high', reason: 'Same name', choice: { type: best.candidate.kind, id: best.candidate.id }, suggestions };
  }
  if (best && best.score >= 0.45) {
    return { confidence: 'medium', reason: best.conflict ? 'Similar name, but the size differs' : 'Similar name', choice: null, suggestions };
  }
  return { confidence: 'low', reason: 'No match found', choice: null, suggestions };
}

/** Turns printed wording into a readable product name, e.g. 'JS TULIPS 10 STEM' → 'Tulips 10 stem'. */
export function readableName(label: string) {
  const words = label.trim().split(/\s+/).filter(word => !noise.has(word.toLowerCase().replace(/[’'&]/g, '')));
  const text = (words.length ? words : label.trim().split(/\s+/)).join(' ').toLowerCase();
  return (text.charAt(0).toUpperCase() + text.slice(1)).slice(0, 100);
}

const storeNames: [RegExp, string][] = [[/sainsbury/i, "Sainsbury's"], [/\bm\s*&\s*s\b|marks\s*(and|&)\s*spencer/i, 'M&S']];

/** Maps the printed retailer to a known store name, falling back to the editor's store. */
export function storeFor(printed: string | null, stores: string[], fallback: string) {
  if (!printed) return fallback;
  const known = storeNames.find(([pattern]) => pattern.test(printed))?.[1];
  const name = known ?? printed;
  return stores.find(store => store.toLowerCase() === name.toLowerCase()) ?? name;
}

export function buildReview(receipt: ScannedReceipt, candidates: Candidate[], aliases: LearnedAlias[]) {
  const rows: ReviewRow[] = receipt.items.map(item => ({ ...item, ...matchLine(item.label, candidates, aliases) }));
  // A list item matched with high confidence by two lines stays preselected on both: they're combined on save.
  const adjustments: ReviewAdjustment[] = receipt.adjustments.map(entry => ({ ...entry, include: !entry.already_in_item_prices }));
  return { rows, adjustments };
}

export const signed = (adjustment: Pick<ReviewAdjustment, 'kind' | 'amount_pence'>) =>
  adjustment.kind === 'fee' ? adjustment.amount_pence : -adjustment.amount_pence;

export function reviewTotals(rows: ReviewRow[], adjustments: ReviewAdjustment[], paid: number | null) {
  const counted = rows.filter(row => row.choice?.type !== 'ignore');
  const items = counted.filter(row => row.choice?.type !== 'fee').reduce((sum, row) => sum + row.amount_pence, 0);
  const fees = counted.filter(row => row.choice?.type === 'fee').reduce((sum, row) => sum + row.amount_pence, 0);
  const adjust = fees + adjustments.filter(entry => entry.include).reduce((sum, entry) => sum + signed(entry), 0);
  const calculated = items + adjust;
  return { items, adjust, calculated, difference: paid === null ? null : paid - calculated };
}

export interface ReceiptLine {
  item_id: string | null;
  label: string;
  variant: string;
  category: Category;
  amount_pence: number;
  quantity: number;
  unit: Unit;
  saving_pence: number;
  receipt_label: string;
}

/** Lines to save: one per product, combining lines assigned to the same list item and unit. */
export function receiptLines(rows: ReviewRow[], candidates: Candidate[]): ReceiptLine[] {
  const lines: ReceiptLine[] = [];
  for (const row of rows) {
    const choice = row.choice;
    if (!choice || choice.type === 'fee' || choice.type === 'ignore') continue;
    const base = { amount_pence: row.amount_pence, quantity: row.quantity, unit: row.unit, saving_pence: row.saving_pence, receipt_label: row.label };
    if (choice.type === 'extra') {
      lines.push({ item_id: null, label: choice.name.trim(), variant: '', category: choice.category, ...base });
      continue;
    }
    const candidate = candidates.find(entry => entry.kind === choice.type && entry.id === choice.id);
    if (!candidate) continue;
    const line = { item_id: candidate.kind === 'item' ? candidate.id : null, label: candidate.name, variant: candidate.variant, category: candidate.category, ...base };
    const same = lines.find(other => other.unit === line.unit && (line.item_id ? other.item_id === line.item_id
      : !other.item_id && identity(other.label, other.variant) === identity(line.label, line.variant)));
    if (same) {
      same.amount_pence += line.amount_pence;
      same.saving_pence += line.saving_pence;
      same.quantity = Math.round((same.quantity + line.quantity) * 1000) / 1000;
    } else lines.push(line);
  }
  return lines;
}

/** Rows the shopper still has to decide on before saving. */
export const unresolved = (rows: ReviewRow[]) => rows.filter(row => !row.choice || (row.choice.type === 'extra' && !row.choice.name.trim()));
