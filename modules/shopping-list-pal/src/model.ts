export const categories = {
  produce: { label: 'Produce & herbs', icon: 'leaf' },
  chilled: { label: 'Meat & fish', icon: 'fish' },
  snacks: { label: 'Snacks', icon: 'snack' },
  home_use: { label: 'Home Use', icon: 'home' },
  misc: { label: 'Misc.', icon: 'box' },
  other: { label: 'Other aisles', icon: 'box' },
} as const;

export type Category = keyof typeof categories;

export interface ItemDetails {
  name: string;
  quantity: string;
  variant: string;
  category: Category;
}

export interface Item extends ItemDetails {
  id: string;
  trip_id: string;
  checked: boolean;
  carry_count: number;
}

export interface Trip {
  id: string;
  completed_at: string;
  total: number;
  bought: number;
}

export interface Snapshot {
  member: boolean;
  householdId?: string | null;
  tripId: string | null;
  items: Item[];
  history: Trip[];
  suggestions?: ItemDetails[];
}

const produce = /\b(apples?|avocados?|bananas?|basil|berries|blueberries|broccoli|cabbage|carrots?|cauliflower|celery|chill?ies|chives|cilantro|coriander|cucumbers?|dill|eggplants?|garlic|ginger|grapes?|kale|lemons?|lettuce|limes?|mango(es)?|melons?|mint|mushrooms?|onions?|oranges?|parsley|peaches|pears?|peppers?|potato(es)?|raspberries|rosemary|sage|scallions?|spinach|strawberries|thyme|tomato(es)?|zucchinis?)\b/i;
const chilled = /\b(anchovies|bacon|beef|chicken|cod|duck|fish|ground meat|ham|lamb|mince|pork|prawns?|salmon|sausages?|shrimp|steaks?|tilapia|trout|tuna|turkey)\b/i;
const pantry = /\b(canned|tinned|frozen|dried|chips|jam|juice|sauce|soup|oil|tea|yogurt|pasta)\b/i;
const snacks = /\b(crisps|crackers?|biscuits?|cookies?|chocolates?|popcorn|pretzels?|flapjacks?|snack bars?|granola bars?|trail mix|nuts)\b/i;
const homeUse = /\b(toilet (paper|rolls?|tissue)|loo rolls?|kitchen (paper|rolls?|towels?)|paper towels?|tissues?|washing[- ]up liquid|laundry detergent|dishwasher tablets?|bin (bags?|liners?))\b/i;
const misc = /\b(foil|cling film|baking (paper|parchment)|greaseproof paper|freezer bags?|batteries|light ?bulbs?|matches)\b/i;

export function suggestCategory(name: string): Category {
  if (homeUse.test(name)) return 'home_use';
  if (misc.test(name)) return 'misc';
  if (snacks.test(name)) return 'snacks';
  if (pantry.test(name)) return 'other';
  if (chilled.test(name)) return 'chilled';
  return produce.test(name) ? 'produce' : 'other';
}

const normalise = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
export const itemKey = (item: Pick<ItemDetails, 'name' | 'variant'>) => JSON.stringify([normalise(item.name), normalise(item.variant)]);

export function matchingSuggestions(query: string, history: ItemDetails[], active: Item[]): ItemDetails[] {
  const prefix = normalise(query);
  if (!prefix) return [];
  const present = new Set(active.map(itemKey));
  return history.filter(item => normalise(item.name).startsWith(prefix) && !present.has(itemKey(item))).slice(0, 4);
}
